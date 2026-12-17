import * as THREE from 'three';
import { InstancedMeshComponent, LODComponent } from '../components/RenderComponents';
import { Transform } from '../components/Transform';
import { Entity } from '../core/Entity';
import { Scene } from '../core/Scene';
import type { GPUCommandEncoderLike, GPUDeviceWithEncoder, WebGPUVegetationFrameSettings, GPUVegetationRenderPassLike } from './WebGPUVegetationRenderPath';
import { packVegetationInstancedMesh, WebGPUVegetationRenderPath } from './WebGPUVegetationRenderPath';

interface ManagedVegetationBatch {
  component?: InstancedMeshComponent;
  mesh: THREE.InstancedMesh;
  path: WebGPUVegetationRenderPath;
  lastMatrixVersion: number;
  lastColorVersion: number;
  lastActiveCount: number;
}

interface DrawVegetationBatch {
  batch: ManagedVegetationBatch;
  world: THREE.Matrix4;
}

export interface WebGPUVegetationLightingOptions {
  direction?: THREE.Vector3;
  color?: THREE.ColorRepresentation;
  intensity?: number;
  ambientColor?: THREE.ColorRepresentation;
}

const WEBGPU_CLIP_ADJUSTMENT = new THREE.Matrix4().set(
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 0.5, 0.5,
  0, 0, 0, 1,
);

/**
 * Scene bridge for native GPU vegetation rendering.
 *
 * The host WebGPU renderer owns the canvas/context and color/depth targets.
 * This system owns per-entity vegetation paths, resolves ECS hierarchy transforms,
 * encodes all culling dispatches, and submits all vegetation batches in ONE render
 * pass. It should be scheduled after opaque depth and before transparency/postFX.
 */
export class WebGPUVegetationRenderSystem {
  private readonly batches = new Map<number, ManagedVegetationBatch>();
  private readonly lodBatches = new Map<string, ManagedVegetationBatch>();
  readonly unsupportedReasons = new Map<string, string>();
  private readonly unsupportedDirectSources = new Map<number, InstancedMeshComponent>();
  private readonly unsupportedLodSources = new Map<string, THREE.InstancedMesh>();
  private disposed = false;
  private readonly viewProjection = new THREE.Matrix4();
  private readonly projectionView = new THREE.Matrix4();
  private readonly frustum = new THREE.Frustum();
  private readonly frustumPlanes = new Float32Array(24);
  private readonly entityWorldMatrices = new Map<number, THREE.Matrix4>();
  private readonly entityWorldActive = new Map<number, boolean>();
  private readonly cameraPosition = new THREE.Vector3();
  private readonly lightDirection = new THREE.Vector3(-0.4, 0.8, 0.3).normalize();
  private readonly lightColor = new THREE.Color(1, 0.97, 0.9);
  private readonly ambientColor = new THREE.Color(0.16, 0.18, 0.2);
  private lightIntensity = 1;

  constructor(
    private readonly device: GPUDeviceWithEncoder,
    private readonly colorFormat: string,
    private readonly depthFormat = 'depth24plus',
  ) {
    if (!colorFormat.trim() || !depthFormat.trim()) {
      throw new RangeError('WebGPU vegetation color and depth formats must be non-empty.');
    }
  }

  /** Supplies the scene's key light and ambient fill used by the native foliage PBR shader. */
  setLighting(options: WebGPUVegetationLightingOptions): void {
    this.assertLive();
    if (options.direction) {
      if (!Number.isFinite(options.direction.x + options.direction.y + options.direction.z) ||
          options.direction.lengthSq() < 1e-10) {
        throw new RangeError('Vegetation directional light must be finite and non-zero.');
      }
      this.lightDirection.copy(options.direction).normalize();
    }
    if (options.color !== undefined) {
      const color = new THREE.Color(options.color);
      if (!Number.isFinite(color.r + color.g + color.b)) throw new RangeError('Vegetation light color must be finite.');
      this.lightColor.copy(color);
    }
    if (options.ambientColor !== undefined) {
      const ambient = new THREE.Color(options.ambientColor);
      if (!Number.isFinite(ambient.r + ambient.g + ambient.b)) throw new RangeError('Vegetation ambient color must be finite.');
      this.ambientColor.copy(ambient);
    }
    if (options.intensity !== undefined) {
      if (!Number.isFinite(options.intensity) || options.intensity < 0 || options.intensity > 100_000) {
        throw new RangeError('Vegetation light intensity must be finite and non-negative.');
      }
      this.lightIntensity = options.intensity;
    }
  }

  /** Register or update direct batches and every vegetation mesh inside LOD hierarchies. */
  sync(scene: Scene, camera?: THREE.Camera): void {
    this.assertLive();
    camera?.updateMatrixWorld(true);
    const liveDirectIds = new Set<number>();
    const liveLodIds = new Set<string>();

    for (const entity of scene.entities.values()) {
      const component = entity.get(InstancedMeshComponent);
      if (component && !component.isDisposed && component.mesh.userData.aetherVegetationBudget) {
        liveDirectIds.add(entity.id);
        const current = this.batches.get(entity.id);
        if (current?.component === component) {
          try {
            component.commit();
          } catch (error) {
            component.releaseWebGPUVegetationPath(current.path);
            this.batches.delete(entity.id);
            this.unsupportedReasons.set(String(entity.id), error instanceof Error ? error.message : String(error));
            this.unsupportedDirectSources.set(entity.id, component);
          }
        } else if (!current && this.unsupportedDirectSources.get(entity.id) === component) {
          // Keep the incompatible batch on the WebGL compatibility path until the source changes or is retried.
        } else {
          if (current?.component) current.component.releaseWebGPUVegetationPath(current.path);
          try {
            const path = component.createWebGPUVegetationPath(this.device, this.colorFormat, this.depthFormat);
            this.batches.set(entity.id, {
              component,
              mesh: component.mesh,
              path,
              lastMatrixVersion: component.mesh.instanceMatrix.version,
              lastColorVersion: component.mesh.instanceColor?.version ?? -1,
              lastActiveCount: component.mesh.count,
            });
            this.unsupportedReasons.delete(String(entity.id));
            this.unsupportedDirectSources.delete(entity.id);
          } catch (error) {
            this.unsupportedReasons.set(String(entity.id), error instanceof Error ? error.message : String(error));
            this.unsupportedDirectSources.set(entity.id, component);
            this.batches.delete(entity.id);
          }
        }
      }

      const lodComponent = entity.get(LODComponent);
      if (!lodComponent) continue;
      if (camera) {
        lodComponent.lod.updateWorldMatrix(true, true);
        lodComponent.lod.update(camera);
      }
      lodComponent.lod.traverse(object => {
        const mesh = object as THREE.InstancedMesh;
        if (!mesh.isInstancedMesh || !mesh.userData.aetherVegetationBudget) return;
        const key = entity.id + ':' + mesh.uuid;
        liveLodIds.add(key);
        const current = this.lodBatches.get(key);
        if (!current) {
          if (this.unsupportedLodSources.get(key) === mesh) return;
          try {
            const path = new WebGPUVegetationRenderPath(
              this.device,
              packVegetationInstancedMesh(mesh),
              this.colorFormat,
              this.depthFormat,
            );
            this.lodBatches.set(key, {
              mesh,
              path,
              lastMatrixVersion: mesh.instanceMatrix.version,
              lastColorVersion: mesh.instanceColor?.version ?? -1,
              lastActiveCount: mesh.count,
            });
            this.unsupportedReasons.delete(key);
            this.unsupportedLodSources.delete(key);
          } catch (error) {
            this.unsupportedReasons.set(key, error instanceof Error ? error.message : String(error));
            this.unsupportedLodSources.set(key, mesh);
          }
          return;
        }
        if (current.mesh !== mesh) {
          current.path.dispose();
          this.lodBatches.delete(key);
          return;
        }
        const matrixVersion = mesh.instanceMatrix.version;
        const colorVersion = mesh.instanceColor?.version ?? -1;
        try {
          if (matrixVersion !== current.lastMatrixVersion || colorVersion !== current.lastColorVersion) {
            const packed = packVegetationInstancedMesh(mesh);
            current.path.updateInstances(packed.instances, packed.bounds, packed.instanceCount);
            current.lastMatrixVersion = matrixVersion;
            current.lastColorVersion = colorVersion;
            current.lastActiveCount = mesh.count;
          } else if (mesh.count !== current.lastActiveCount) {
            current.path.setActiveInstanceCount(mesh.count);
            current.lastActiveCount = mesh.count;
          }
        } catch (error) {
          current.path.dispose();
          this.lodBatches.delete(key);
          this.unsupportedReasons.set(key, error instanceof Error ? error.message : String(error));
          this.unsupportedLodSources.set(key, mesh);
        }
      });
    }

    for (const [entityId, batch] of this.batches) {
      if (liveDirectIds.has(entityId)) continue;
      batch.component?.releaseWebGPUVegetationPath(batch.path);
      this.batches.delete(entityId);
    }
    for (const [key, batch] of this.lodBatches) {
      if (liveLodIds.has(key)) continue;
      batch.path.dispose();
      this.lodBatches.delete(key);
    }
    for (const key of this.unsupportedReasons.keys()) {
      const entityId = Number(key);
      if (Number.isSafeInteger(entityId) ? !liveDirectIds.has(entityId) : !liveLodIds.has(key)) {
        this.unsupportedReasons.delete(key);
        this.unsupportedDirectSources.delete(entityId);
        this.unsupportedLodSources.delete(key);
      }
    }
  }

  /** Retry batches that were rejected after their material or geometry is changed. */
  retryUnsupportedBatches(): void {
    this.assertLive();
    this.unsupportedReasons.clear();
    this.unsupportedDirectSources.clear();
    this.unsupportedLodSources.clear();
  }

  /**
   * Encode all active vegetation into a single render pass and submit once.
   * loadOp='load' composites vegetation over an existing opaque color/depth target.
   * Use loadOp='clear' only when vegetation is the only scene content.
   *
   * Returns the number of submitted vegetation batches (not visible instances).
   */
  render(
    scene: Scene,
    camera: THREE.Camera,
    colorView: unknown,
    depthView: unknown,
    loadOp: 'load' | 'clear' = 'load',
    timeSeconds = performance.now() * 0.001,
  ): number {
    this.assertLive();
    const encoder = this.device.createCommandEncoder();
    const draws = this.encode(scene, camera, encoder, colorView, depthView, loadOp, timeSeconds);
    this.device.queue.submit([encoder.finish()]);
    return draws;
  }

  /**
   * Encodes vegetation into a caller-owned command encoder without submitting.
   * This is the integration point for the engine-wide WebGPU frame graph.
   */
  encode(
    scene: Scene,
    camera: THREE.Camera,
    encoder: GPUCommandEncoderLike,
    colorView: unknown,
    depthView: unknown,
    loadOp: 'load' | 'clear' = 'load',
    timeSeconds = performance.now() * 0.001,
  ): number {
    this.assertLive();
    camera.updateMatrixWorld(true);
    this.sync(scene, camera);
    camera.getWorldPosition(this.cameraPosition);
    const frameSettings: WebGPUVegetationFrameSettings = {
      cameraPosition: this.cameraPosition,
      lightDirection: this.lightDirection,
      lightColor: this.lightColor,
      lightIntensity: this.lightIntensity,
      ambientColor: this.ambientColor,
    };

    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.viewProjection.premultiply(WEBGPU_CLIP_ADJUSTMENT);
    this.projectionView.copy(this.viewProjection);
    this.frustum.setFromProjectionMatrix(this.projectionView, THREE.WebGPUCoordinateSystem);

    for (let i = 0; i < 6; i++) {
      const plane = this.frustum.planes[i];
      const offset = i * 4;
      this.frustumPlanes[offset] = plane.normal.x;
      this.frustumPlanes[offset + 1] = plane.normal.y;
      this.frustumPlanes[offset + 2] = plane.normal.z;
      this.frustumPlanes[offset + 3] = plane.constant;
    }

    this.entityWorldMatrices.clear();
    this.entityWorldActive.clear();
    const drawList: DrawVegetationBatch[] = [];
    const entityWorldFor = (entity: Entity): THREE.Matrix4 => this.resolveWorldMatrix(entity, scene).clone();
    for (const entity of scene.entities.values()) {
      const direct = this.batches.get(entity.id);
      if (direct && direct.mesh.visible && direct.mesh.count > 0 && this.isWorldActive(entity, scene)) {
        if (direct.mesh.matrixAutoUpdate) direct.mesh.updateMatrix();
        drawList.push({ batch: direct, world: entityWorldFor(entity).multiply(direct.mesh.matrix) });
      }

      const lodComponent = entity.get(LODComponent);
      if (!lodComponent || !this.isWorldActive(entity, scene)) continue;
      const entityWorld = entityWorldFor(entity);
      lodComponent.lod.updateWorldMatrix(true, true);
      lodComponent.lod.traverse(object => {
        const mesh = object as THREE.InstancedMesh;
        if (!mesh.isInstancedMesh || mesh.count <= 0 || !mesh.userData.aetherVegetationBudget) return;
        let visible = true;
        let parent: THREE.Object3D | null = mesh;
        while (parent && parent !== lodComponent.lod) {
          if (!parent.visible) { visible = false; break; }
          parent = parent.parent;
        }
        if (!visible) return;
        const key = entity.id + ':' + mesh.uuid;
        const batch = this.lodBatches.get(key);
        if (!batch) return;
        const relative = this.getMatrixRelativeTo(mesh, lodComponent.lod);
        drawList.push({ batch, world: entityWorld.multiply(relative) });
      });
    }
    for (const { batch, world } of drawList) {
      batch.path.encodeCompaction(
        encoder,
        this.frustumPlanes,
        this.viewProjection,
        world,
        batch.mesh.count,
        timeSeconds,
        frameSettings,
      );
    }

    const renderPass: GPUVegetationRenderPassLike = encoder.beginRenderPass({
      colorAttachments: [{
        view: colorView,
        loadOp,
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 1,
        depthLoadOp: loadOp,
        depthStoreOp: 'store',
      },
    });
    for (const { batch } of drawList) batch.path.draw(renderPass);
    renderPass.end();
    return drawList.length;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const { component, path } of this.batches.values()) component?.releaseWebGPUVegetationPath(path);
    this.batches.clear();
    for (const { path } of this.lodBatches.values()) path.dispose();
    this.lodBatches.clear();
    this.unsupportedReasons.clear();
    this.unsupportedDirectSources.clear();
    this.unsupportedLodSources.clear();
    this.entityWorldMatrices.clear();
    this.entityWorldActive.clear();
  }

  private getMatrixRelativeTo(object: THREE.Object3D, root: THREE.Object3D): THREE.Matrix4 {
    const result = new THREE.Matrix4();
    let current: THREE.Object3D | null = object;
    const chain: THREE.Object3D[] = [];
    while (current && current !== root) {
      chain.push(current);
      current = current.parent;
    }
    if (current !== root) {
      throw new Error('LOD vegetation mesh is not a descendant of its owning LOD component.');
    }
    for (const node of chain) {
      if (node.matrixAutoUpdate) node.updateMatrix();
      result.premultiply(node.matrix);
    }
    if (root.matrixAutoUpdate) root.updateMatrix();
    result.premultiply(root.matrix);
    return result;
  }

  private resolveWorldMatrix(entity: Entity, scene: Scene): THREE.Matrix4 {
    const cached = this.entityWorldMatrices.get(entity.id);
    if (cached) return cached;

    const local = new THREE.Matrix4();
    const transform = entity.get(Transform);
    if (transform) {
      local.compose(
        transform.position,
        new THREE.Quaternion().setFromEuler(transform.rotation),
        transform.scale,
      );
    }

    const parent = entity.parentId === null ? undefined : scene.entities.get(entity.parentId);
    if (parent) local.premultiply(this.resolveWorldMatrix(parent, scene));
    this.entityWorldMatrices.set(entity.id, local);
    return local;
  }

  private isWorldActive(entity: Entity, scene: Scene): boolean {
    const cached = this.entityWorldActive.get(entity.id);
    if (cached !== undefined) return cached;
    let current: Entity | undefined = entity;
    while (current) {
      if (!current.active || current.isDisposed) {
        this.entityWorldActive.set(entity.id, false);
        return false;
      }
      current = current.parentId === null ? undefined : scene.entities.get(current.parentId);
    }
    this.entityWorldActive.set(entity.id, true);
    return true;
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('WebGPU vegetation render system has been disposed.');
  }
}
