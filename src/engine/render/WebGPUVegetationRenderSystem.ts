import * as THREE from 'three';
import { InstancedMeshComponent } from '../components/RenderComponents';
import { Transform } from '../components/Transform';
import { Entity } from '../core/Entity';
import { Scene } from '../core/Scene';
import type { GPUDeviceWithEncoder, GPUVegetationRenderPassLike } from './WebGPUVegetationRenderPath';
import { WebGPUVegetationRenderPath } from './WebGPUVegetationRenderPath';

interface ManagedVegetationBatch {
  component: InstancedMeshComponent;
  path: WebGPUVegetationRenderPath;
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
  private disposed = false;
  private readonly viewProjection = new THREE.Matrix4();
  private readonly projectionView = new THREE.Matrix4();
  private readonly frustum = new THREE.Frustum();
  private readonly frustumPlanes = new Float32Array(24);
  private readonly entityWorldMatrices = new Map<number, THREE.Matrix4>();
  private readonly entityWorldActive = new Map<number, boolean>();

  constructor(
    private readonly device: GPUDeviceWithEncoder,
    private readonly colorFormat: string,
    private readonly depthFormat = 'depth24plus',
  ) {
    if (!colorFormat.trim() || !depthFormat.trim()) {
      throw new RangeError('WebGPU vegetation color and depth formats must be non-empty.');
    }
  }

  /** Register new batches, update existing buffers, and release removed entities. */
  sync(scene: Scene): void {
    this.assertLive();
    const liveIds = new Set<number>();
    for (const entity of scene.entities.values()) {
      const component = entity.get(InstancedMeshComponent);
      if (!component || !component.mesh.userData.aetherVegetationBudget) continue;
      liveIds.add(entity.id);
      const current = this.batches.get(entity.id);
      if (current?.component === component) {
        component.commit();
        continue;
      }
      if (current) current.component.releaseWebGPUVegetationPath(current.path);
      const path = component.createWebGPUVegetationPath(
        this.device,
        this.colorFormat,
        this.depthFormat,
      );
      this.batches.set(entity.id, { component, path });
    }

    for (const [entityId, batch] of this.batches) {
      if (liveIds.has(entityId)) continue;
      batch.component.releaseWebGPUVegetationPath(batch.path);
      this.batches.delete(entityId);
    }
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
    this.sync(scene);
    camera.updateMatrixWorld(true);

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
    const drawList: Array<{ batch: ManagedVegetationBatch; world: THREE.Matrix4 }> = [];
    for (const entity of scene.entities.values()) {
      const batch = this.batches.get(entity.id);
      if (!batch || batch.component.mesh.count <= 0 || !this.isWorldActive(entity, scene)) continue;
      const world = this.resolveWorldMatrix(entity, scene).clone();
      const mesh = batch.component.mesh;
      if (mesh.matrixAutoUpdate) mesh.updateMatrix();
      world.multiply(mesh.matrix);
      drawList.push({ batch, world });
    }
    if (drawList.length === 0) return 0;

    const encoder = this.device.createCommandEncoder();
    for (const { batch, world } of drawList) {
      batch.path.encodeCompaction(
        encoder,
        this.frustumPlanes,
        this.viewProjection,
        world,
        batch.component.mesh.count,
        timeSeconds,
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
    this.device.queue.submit([encoder.finish()]);
    return drawList.length;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const { component, path } of this.batches.values()) component.releaseWebGPUVegetationPath(path);
    this.batches.clear();
    this.entityWorldMatrices.clear();
    this.entityWorldActive.clear();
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
