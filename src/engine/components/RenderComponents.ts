import * as THREE from 'three';
import { packVegetationInstancedMesh, WebGPUVegetationRenderPath, type GPUDeviceWithEncoder } from '../render/WebGPUVegetationRenderPath';

export class MeshComponent {
  private disposed = false;

  constructor(
    public geometry: THREE.BufferGeometry,
    public material: THREE.Material | THREE.Material[],
    readonly ownsResources = false,
  ) {}

  createObject(): THREE.Mesh {
    return new THREE.Mesh(this.geometry, this.material);
  }

  dispose(): void {
    if (this.disposed || !this.ownsResources) return;
    this.disposed = true;
    this.geometry.dispose();
    const materials = Array.isArray(this.material) ? this.material : [this.material];
    for (const material of new Set(materials)) material.dispose();
  }
}

/**
 * Owns a fixed-capacity GPU instance batch. Attribute uploads and bounds
 * recalculation are batched by commit().
 */
export class InstancedMeshComponent {
  readonly mesh: THREE.InstancedMesh;
  private readonly scratchMatrix = new THREE.Matrix4();
  private matrixDirty = false;
  private colorDirty = false;
  private disposed = false;
  private readonly ownedGeometries = new Set<THREE.BufferGeometry>();
  private readonly ownedMaterials = new Set<THREE.Material>();
  private readonly webgpuVegetationPaths = new Set<WebGPUVegetationRenderPath>();
  private lastGpuSyncedActiveCount = -1;
  private lastCommittedMatrixVersion: number;
  private lastCommittedColorVersion = -1;

  constructor(
    geometry: THREE.BufferGeometry,
    material: THREE.Material | THREE.Material[],
    readonly capacity: number,
    initialCount = 0,
  ) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new RangeError('Instance capacity must be a positive safe integer.');
    }
    if (!Number.isSafeInteger(initialCount) || initialCount < 0 || initialCount > capacity) {
      throw new RangeError('Initial instance count must be within capacity.');
    }
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.count = initialCount;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = true;
    this.lastCommittedMatrixVersion = this.mesh.instanceMatrix.version;
    this.lastCommittedColorVersion = this.mesh.instanceColor?.version ?? -1;
  }

  createObject(): THREE.InstancedMesh {
    this.commit();
    return this.mesh;
  }

  /** Creates a native WebGPU draw path from this exact instance batch. */
  createWebGPUVegetationPath(
    device: GPUDeviceWithEncoder,
    colorFormat: string,
    depthFormat = 'depth24plus',
  ): WebGPUVegetationRenderPath {
    this.commit();
    const path = new WebGPUVegetationRenderPath(
      device,
      packVegetationInstancedMesh(this.mesh),
      colorFormat,
      depthFormat,
    );
    this.webgpuVegetationPaths.add(path);
    this.lastGpuSyncedActiveCount = this.mesh.count;
    return path;
  }

  releaseWebGPUVegetationPath(path: WebGPUVegetationRenderPath): void {
    if (!this.webgpuVegetationPaths.delete(path)) return;
    path.dispose();
  }

  ownGeometry(geometry: THREE.BufferGeometry): this {
    this.ownedGeometries.add(geometry);
    return this;
  }

  ownMaterial(material: THREE.Material): this {
    this.ownedMaterials.add(material);
    return this;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const path of this.webgpuVegetationPaths) path.dispose();
    this.webgpuVegetationPaths.clear();
    for (const geometry of this.ownedGeometries) geometry.dispose();
    for (const material of this.ownedMaterials) material.dispose();
    this.ownedGeometries.clear();
    this.ownedMaterials.clear();
  }

  setMatrixAt(index: number, matrix: THREE.Matrix4): void {
    this.assertIndex(index);
    this.mesh.setMatrixAt(index, matrix);
    this.mesh.count = Math.max(this.mesh.count, index + 1);
    this.matrixDirty = true;
  }

  setTransformAt(
    index: number,
    position: THREE.Vector3,
    rotation: THREE.Quaternion,
    scale: THREE.Vector3,
    color?: THREE.ColorRepresentation,
  ): void {
    this.scratchMatrix.compose(position, rotation, scale);
    this.setMatrixAt(index, this.scratchMatrix);
    if (color !== undefined) this.setColorAt(index, color);
  }

  setColorAt(index: number, color: THREE.ColorRepresentation): void {
    this.assertIndex(index);
    this.mesh.setColorAt(index, new THREE.Color(color));
    this.mesh.count = Math.max(this.mesh.count, index + 1);
    this.colorDirty = true;
  }

  setCount(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0 || count > this.capacity) {
      throw new RangeError('Instance count must be within capacity.');
    }
    this.mesh.count = count;
    this.matrixDirty = true;
  }

  commit(): void {
    const matrixVersionChanged = this.mesh.instanceMatrix.version !== this.lastCommittedMatrixVersion;
    const colorVersion = this.mesh.instanceColor?.version ?? -1;
    const colorVersionChanged = colorVersion !== this.lastCommittedColorVersion;
    const hasInstanceChanges = this.matrixDirty || this.colorDirty || matrixVersionChanged || colorVersionChanged;
    const activeCountChanged = this.mesh.count !== this.lastGpuSyncedActiveCount;
    if (this.matrixDirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.computeBoundingBox();
      this.mesh.computeBoundingSphere();
    }
    if (this.colorDirty && this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
    if (this.webgpuVegetationPaths.size > 0) {
      if (hasInstanceChanges || (activeCountChanged && this.mesh.count > this.lastGpuSyncedActiveCount)) {
        const packed = packVegetationInstancedMesh(this.mesh);
        for (const path of this.webgpuVegetationPaths) {
          path.updateInstances(packed.instances, packed.bounds, packed.instanceCount);
        }
      } else if (activeCountChanged) {
        for (const path of this.webgpuVegetationPaths) path.setActiveInstanceCount(this.mesh.count);
      }
      this.lastGpuSyncedActiveCount = this.mesh.count;
    }
    this.lastCommittedMatrixVersion = this.mesh.instanceMatrix.version;
    this.lastCommittedColorVersion = this.mesh.instanceColor?.version ?? -1;
    this.matrixDirty = false;
    this.colorDirty = false;
  }

  private assertIndex(index: number): void {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.capacity) {
      throw new RangeError(`Instance index must be between 0 and ${this.capacity - 1}.`);
    }
  }
}

export class LODComponent {
  readonly lod: THREE.LOD;
  private readonly ownedResources = new Set<{ dispose(): void }>();
  private disposed = false;

  constructor(lod = new THREE.LOD()) {
    this.lod = lod;
    this.lod.autoUpdate = true;
  }

  addLevel(object: THREE.Object3D, distance: number, hysteresis = 0): this {
    if (this.disposed) throw new Error('Cannot add LOD levels after disposal.');
    if (!Number.isFinite(distance) || distance < 0) throw new RangeError('LOD distance must be non-negative.');
    if (!Number.isFinite(hysteresis) || hysteresis < 0) throw new RangeError('LOD hysteresis must be non-negative.');
    this.lod.addLevel(object, distance, hysteresis);
    return this;
  }

  own<T extends { dispose(): void }>(resource: T): T {
    if (this.disposed) throw new Error('Cannot own resources on a disposed LOD component.');
    this.ownedResources.add(resource);
    return resource;
  }

  createObject(): THREE.LOD {
    return this.lod;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const resource of this.ownedResources) resource.dispose();
    this.ownedResources.clear();
    this.lod.clear();
  }
}

export class Object3DComponent {
  private disposed = false;

  constructor(public object: THREE.Object3D, readonly ownsResources = false) {}

  dispose(): void {
    if (this.disposed || !this.ownsResources) return;
    this.disposed = true;
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();

    this.object.traverse(child => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      geometries.add(mesh.geometry);
      const source = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of source) {
        materials.add(material);
        for (const value of Object.values(material)) {
          if (value && typeof value === 'object' && (value as THREE.Texture).isTexture) {
            textures.add(value as THREE.Texture);
          }
        }
      }
    });

    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    for (const texture of textures) texture.dispose();
  }
}
