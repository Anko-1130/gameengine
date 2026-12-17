import * as THREE from 'three';
import { MeshComponent, InstancedMeshComponent, LODComponent, Object3DComponent } from '../components/RenderComponents';
import { TerrainComponent } from '../components/TerrainComponent';
import { Transform } from '../components/Transform';
import { Entity } from '../core/Entity';
import { Scene } from '../core/Scene';
import {
  WebGPUVegetationCanvasRenderer,
  type WebGPUVegetationCanvasOptions,
} from './WebGPUVegetationCanvasRenderer';

interface RenderableSlot {
  source: object;
  entity: Entity;
  component: InstancedMeshComponent | LODComponent;
}

/**
 * Native WebGPU scene bridge.
 *
 * Mirrors the engine ECS hierarchy into a backend-owned scene and converts
 * supported opaque Mesh, InstancedMesh, Object3D, LOD and terrain geometry into
 * native WebGPU batches. It never mutates or takes ownership of source geometry
 * or materials. Unsupported material features are reported by the native batch
 * path instead of silently changing the source scene.
 *
 * This is an incremental native renderer: advanced shadows, GI, reflections and
 * post-processing are exposed as explicit unsupported capabilities until their
 * WebGPU implementations are connected. The WebGL renderer remains untouched.
 */
export class WebGPUSceneCanvasRenderer {
  private readonly host: WebGPUVegetationCanvasRenderer;
  private readonly proxyScene = new Scene('AETHER WebGPU Scene');
  private readonly proxyEntities = new Map<number, Entity>();
  private readonly slots = new Map<string, RenderableSlot>();
  private readonly bridgeUnsupportedReasons = new Map<string, string>();
  private disposed = false;

  private constructor(host: WebGPUVegetationCanvasRenderer) {
    this.host = host;
  }

  static async create(
    canvas: HTMLCanvasElement,
    options: WebGPUVegetationCanvasOptions = {},
  ): Promise<WebGPUSceneCanvasRenderer> {
    return new WebGPUSceneCanvasRenderer(await WebGPUVegetationCanvasRenderer.create(canvas, options));
  }

  get device(): WebGPUVegetationCanvasRenderer['device'] {
    this.assertLive();
    return this.host.device;
  }

  get unsupportedReasons(): ReadonlyMap<string, string> {
    return new Map([...this.host.system.unsupportedReasons, ...this.bridgeUnsupportedReasons]);
  }

  get capabilities(): Readonly<{
    opaqueMeshes: true;
    instancedMeshes: true;
    terrainLod: true;
    foliageWind: true;
    directionalShadows: false;
    localShadows: false;
    screenSpaceGI: false;
    probeGI: false;
    reflectionProbes: false;
    volumetrics: false;
    postProcessing: false;
    transparency: false;
  }> {
    return {
      opaqueMeshes: true,
      instancedMeshes: true,
      terrainLod: true,
      foliageWind: true,
      directionalShadows: false,
      localShadows: false,
      screenSpaceGI: false,
      probeGI: false,
      reflectionProbes: false,
      volumetrics: false,
      postProcessing: false,
      transparency: false,
    };
  }

  setLighting(options: Parameters<WebGPUVegetationCanvasRenderer['setLighting']>[0]): void {
    this.assertLive();
    this.host.setLighting(options);
  }

  render(scene: Scene, camera: THREE.Camera, timeSeconds = performance.now() * 0.001): number {
    this.assertLive();
    this.syncScene(scene, camera);
    return this.host.render(this.proxyScene, camera, timeSeconds);
  }

  resize(width: number, height: number): void {
    this.assertLive();
    this.host.resize(width, height);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.host.dispose();
    this.proxyScene.dispose();
    this.proxyEntities.clear();
    this.slots.clear();
    this.bridgeUnsupportedReasons.clear();
  }

  private syncScene(source: Scene, camera: THREE.Camera): void {
    const liveEntityIds = new Set<number>();
    const liveSlotKeys = new Set<string>();

    for (const sourceEntity of source.entities.values()) {
      liveEntityIds.add(sourceEntity.id);
      let proxy = this.proxyEntities.get(sourceEntity.id);
      if (!proxy) {
        proxy = this.proxyScene.createEntity(sourceEntity.name);
        proxy.add(new Transform());
        this.proxyEntities.set(sourceEntity.id, proxy);
      }

      proxy.name = sourceEntity.name;
      proxy.active = sourceEntity.active && !sourceEntity.isDisposed;
      const sourceTransform = sourceEntity.get(Transform);
      const targetTransform = proxy.get(Transform)!;
      if (sourceTransform) {
        targetTransform.position.copy(sourceTransform.position);
        targetTransform.rotation.copy(sourceTransform.rotation);
        targetTransform.scale.copy(sourceTransform.scale);
      } else {
        targetTransform.position.set(0, 0, 0);
        targetTransform.rotation.set(0, 0, 0);
        targetTransform.scale.set(1, 1, 1);
      }

      const mesh = sourceEntity.get(MeshComponent);
      if (mesh) {
        const key = sourceEntity.id + ':mesh';
        liveSlotKeys.add(key);
        this.syncMeshSlot(key, proxy, mesh, mesh.geometry, mesh.material, null);
      }

      const instances = sourceEntity.get(InstancedMeshComponent);
      if (instances && !instances.isDisposed) {
        const key = sourceEntity.id + ':instances';
        liveSlotKeys.add(key);
        this.syncMeshSlot(key, proxy, instances, instances.mesh.geometry, instances.mesh.material, instances.mesh);
      }

      const terrain = sourceEntity.get(TerrainComponent);
      if (terrain) {
        const key = sourceEntity.id + ':terrain';
        liveSlotKeys.add(key);
        this.syncLodSlot(key, proxy, terrain, terrain.lod);
      }

      const lod = sourceEntity.get(LODComponent);
      if (lod) {
        const key = sourceEntity.id + ':lod';
        liveSlotKeys.add(key);
        this.syncLodSlot(key, proxy, lod, lod.lod);
      }

      const object3d = sourceEntity.get(Object3DComponent);
      if (object3d) {
        const key = sourceEntity.id + ':object3d';
        liveSlotKeys.add(key);
        this.syncObjectSlot(key, proxy, object3d);
      }
    }

    // Resolve hierarchy only after every source entity has a proxy, so child
    // entities created before their parents retain the same world transform.
    for (const sourceEntity of source.entities.values()) {
      const proxy = this.proxyEntities.get(sourceEntity.id);
      if (!proxy) continue;
      const proxyParent = sourceEntity.parentId === null
        ? null
        : this.proxyEntities.get(sourceEntity.parentId)?.id ?? null;
      if (proxy.parentId !== proxyParent) this.proxyScene.setParent(proxy.id, proxyParent);
    }

    for (const [sourceId, proxy] of this.proxyEntities) {
      if (!liveEntityIds.has(sourceId)) {
        this.removeSlotsForEntity(sourceId);
        this.proxyScene.destroyEntity(proxy.id);
        this.proxyEntities.delete(sourceId);
      }
    }
    for (const [key, slot] of this.slots) {
      if (!liveSlotKeys.has(key)) {
        this.proxyScene.destroyEntity(slot.entity.id);
        this.slots.delete(key);
      }
    }
    camera.updateMatrixWorld(true);
  }

  private syncMeshSlot(
    key: string,
    owner: Entity,
    source: object,
    geometry: THREE.BufferGeometry,
    material: THREE.Material | THREE.Material[],
    sourceInstances: THREE.InstancedMesh | null,
  ): void {
    let slot = this.slots.get(key);
    const requiredCapacity = sourceInstances?.instanceMatrix.count ?? 1;
    if (slot && (slot.source !== source ||
        !(slot.component instanceof InstancedMeshComponent) ||
        slot.component.capacity !== requiredCapacity ||
        slot.component.mesh.geometry !== geometry ||
        slot.component.mesh.material !== material)) {
      this.proxyScene.destroyEntity(slot.entity.id);
      this.slots.delete(key);
      slot = undefined;
    }
    if (!slot) {
      const entity = this.proxyScene.createEntity(key);
      entity.add(new Transform());
      this.proxyScene.setParent(entity.id, owner.id);
      const component = new InstancedMeshComponent(geometry, material, requiredCapacity, sourceInstances?.count ?? 1);
      component.mesh.userData.aetherVegetationBudget = { baseCount: requiredCapacity, appliedScale: 1 };
      entity.add(component);
      slot = { source, entity, component };
      this.slots.set(key, slot);
    }

    const target = (slot.component as InstancedMeshComponent).mesh;
    if (sourceInstances) {
      if (sourceInstances.matrixAutoUpdate) sourceInstances.updateMatrix();
      target.count = sourceInstances.count;
      if (!this.sameArray(target.instanceMatrix.array, sourceInstances.instanceMatrix.array)) {
        target.instanceMatrix.array.set(sourceInstances.instanceMatrix.array);
        target.instanceMatrix.needsUpdate = true;
      }
      if (sourceInstances.instanceColor) {
        if (!target.instanceColor) target.setColorAt(0, new THREE.Color(1, 1, 1));
        if (target.instanceColor && !this.sameArray(target.instanceColor.array, sourceInstances.instanceColor.array)) {
          target.instanceColor.array.set(sourceInstances.instanceColor.array);
          target.instanceColor.needsUpdate = true;
        }
      } else {
        target.instanceColor = null;
      }
      target.matrix.copy(sourceInstances.matrix);
      target.matrixAutoUpdate = false;
      target.visible = sourceInstances.visible;
      target.userData.aetherNativeVegetation = sourceInstances.userData.aetherNativeVegetation;
      target.userData.aetherVegetationBudget = sourceInstances.userData.aetherVegetationBudget ??
        { baseCount: requiredCapacity, appliedScale: 1 };
    } else {
      target.count = 1;
      target.setMatrixAt(0, new THREE.Matrix4());
      target.instanceMatrix.needsUpdate = true;
    }
  }

  private syncLodSlot(key: string, owner: Entity, source: object, sourceLod: THREE.LOD): void {
    let slot = this.slots.get(key);
    if (slot && (slot.source !== source || !(slot.component instanceof LODComponent))) {
      this.proxyScene.destroyEntity(slot.entity.id);
      this.slots.delete(key);
      slot = undefined;
    }
    if (!slot) {
      try {
        const entity = this.proxyScene.createEntity(key);
        entity.add(new Transform());
        this.proxyScene.setParent(entity.id, owner.id);
        const component = this.cloneLod(sourceLod);
        entity.add(component);
        slot = { source, entity, component };
        this.slots.set(key, slot);
        this.bridgeUnsupportedReasons.delete(key);
      } catch (error) {
        this.bridgeUnsupportedReasons.set(key, error instanceof Error ? error.message : String(error));
      }
    }
  }

  private syncObjectSlot(key: string, owner: Entity, source: Object3DComponent): void {
    let slot = this.slots.get(key);
    if (slot && (slot.source !== source || !(slot.component instanceof LODComponent))) {
      this.proxyScene.destroyEntity(slot.entity.id);
      this.slots.delete(key);
      slot = undefined;
    }
    if (!slot) {
      try {
      source.object.updateWorldMatrix(true, true);
      const lod = new THREE.LOD();
      const group = new THREE.Group();
      group.position.copy(source.object.position);
      group.quaternion.copy(source.object.quaternion);
      group.scale.copy(source.object.scale);
      group.matrixAutoUpdate = source.object.matrixAutoUpdate;
      if (!group.matrixAutoUpdate) group.matrix.copy(source.object.matrix);
      source.object.traverse(object => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry || !mesh.material) return;
        const proxyMesh = this.makeSingleInstanceMesh(mesh);
        const relative = new THREE.Matrix4().copy(source.object.matrixWorld).invert().multiply(mesh.matrixWorld);
        proxyMesh.matrix.copy(relative);
        proxyMesh.matrixAutoUpdate = false;
        group.add(proxyMesh);
      });
      lod.addLevel(group, 0);
      const entity = this.proxyScene.createEntity(key);
      entity.add(new Transform());
      this.proxyScene.setParent(entity.id, owner.id);
      const component = new LODComponent(lod);
      entity.add(component);
      slot = { source, entity, component };
      this.slots.set(key, slot);
      this.bridgeUnsupportedReasons.delete(key);
      } catch (error) {
        this.bridgeUnsupportedReasons.set(key, error instanceof Error ? error.message : String(error));
      }
    }
  }

  private cloneLod(source: THREE.LOD): LODComponent {
    source.updateWorldMatrix(true, true);
    const result = new THREE.LOD();
    result.position.copy(source.position);
    result.quaternion.copy(source.quaternion);
    result.scale.copy(source.scale);
    result.matrixAutoUpdate = source.matrixAutoUpdate;
    if (!result.matrixAutoUpdate) result.matrix.copy(source.matrix);
    for (const level of source.levels) {
      const group = new THREE.Group();
      group.position.copy(level.object.position);
      group.quaternion.copy(level.object.quaternion);
      group.scale.copy(level.object.scale);
      level.object.updateWorldMatrix(true, true);
      level.object.traverse(object => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry || !mesh.material) return;
        const proxyMesh = this.makeSingleInstanceMesh(mesh);
        const relative = new THREE.Matrix4().copy(level.object.matrixWorld).invert().multiply(mesh.matrixWorld);
        proxyMesh.matrix.copy(relative);
        proxyMesh.matrixAutoUpdate = false;
        group.add(proxyMesh);
      });
      result.addLevel(group, level.distance, level.hysteresis);
    }
    return new LODComponent(result);
  }

  private makeSingleInstanceMesh(source: THREE.Mesh): THREE.InstancedMesh {
    if ((source as THREE.SkinnedMesh).isSkinnedMesh) {
      throw new Error('Skinned meshes require a native WebGPU skinning pipeline and are not flattened into static geometry.');
    }
    if (source.geometry.morphAttributes && Object.values(source.geometry.morphAttributes).some(attributes => attributes.length > 0)) {
      throw new Error('Morph-target meshes require native WebGPU morph evaluation and cannot be flattened into static geometry.');
    }
    const mesh = new THREE.InstancedMesh(source.geometry, source.material, 1);
    mesh.count = 1;
    mesh.setMatrixAt(0, new THREE.Matrix4());
    mesh.instanceMatrix.needsUpdate = true;
    mesh.userData.aetherVegetationBudget = { baseCount: 1, appliedScale: 1 };
    mesh.userData.aetherNativeVegetation = source.userData.aetherNativeVegetation;
    mesh.castShadow = source.castShadow;
    mesh.receiveShadow = source.receiveShadow;
    mesh.visible = source.visible;
    return mesh;
  }

  private sameArray(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
    return true;
  }

  private removeSlotsForEntity(sourceId: number): void {
    for (const [key, slot] of this.slots) {
      if (!key.startsWith(sourceId + ':')) continue;
      this.proxyScene.destroyEntity(slot.entity.id);
      this.slots.delete(key);
      this.bridgeUnsupportedReasons.delete(key);
    }
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('WebGPU scene canvas renderer has been disposed.');
  }
}
