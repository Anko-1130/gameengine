import * as THREE from 'three';

export class MeshComponent {
  constructor(
    public geometry: THREE.BufferGeometry,
    public material: THREE.Material | THREE.Material[],
  ) {}

  createObject(): THREE.Mesh {
    return new THREE.Mesh(this.geometry, this.material);
  }
}

/**
 * Owns a fixed-capacity GPU instance batch. Update instances through the
 * methods below so buffer uploads and bounds recalculation remain batched.
 */
export class InstancedMeshComponent {
  readonly mesh: THREE.InstancedMesh;
  private readonly scratchMatrix = new THREE.Matrix4();
  private matrixDirty = false;
  private colorDirty = false;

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
  }

  createObject(): THREE.InstancedMesh {
    this.commit();
    return this.mesh;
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

  /** Uploads dirty instance attributes once and refreshes culling bounds. */
  commit(): void {
    if (this.matrixDirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.computeBoundingBox();
      this.mesh.computeBoundingSphere();
      this.matrixDirty = false;
    }
    if (this.colorDirty && this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
      this.colorDirty = false;
    }
  }

  private assertIndex(index: number): void {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.capacity) {
      throw new RangeError(`Instance index must be between 0 and ${this.capacity - 1}.`);
    }
  }
}

/** Distance-based LOD container backed by THREE.LOD. */
export class LODComponent {
  readonly lod: THREE.LOD;

  constructor(lod = new THREE.LOD()) {
    this.lod = lod;
    this.lod.autoUpdate = true;
  }

  addLevel(object: THREE.Object3D, distance: number, hysteresis = 0): this {
    if (!Number.isFinite(distance) || distance < 0) {
      throw new RangeError('LOD distance must be a finite non-negative number.');
    }
    if (!Number.isFinite(hysteresis) || hysteresis < 0) {
      throw new RangeError('LOD hysteresis must be a finite non-negative number.');
    }
    this.lod.addLevel(object, distance, hysteresis);
    return this;
  }

  createObject(): THREE.LOD {
    return this.lod;
  }
}

export class Object3DComponent {
  constructor(public object: THREE.Object3D) {}
}
