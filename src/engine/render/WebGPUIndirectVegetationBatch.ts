import * as THREE from 'three/webgpu';
import { Fn, If, atomicAdd, bool, instanceIndex, storage, uniform, uint, vec4 } from 'three/tsl';

interface ComputeRenderer {
  compute(node: unknown): void;
}

const MAX_PLANES = 6;

/**
 * GPU-driven instanced vegetation batch for the native Three.js WebGPU renderer.
 *
 * Three.js consumes geometry.indirect as a native drawIndexedIndirect buffer.
 * A TSL compute node performs frustum sphere tests, atomically compacts the
 * instance matrices/colors into StorageInstancedBufferAttributes, and writes
 * the instance count in the same five-word indirect argument buffer.
 */
export class WebGPUIndirectVegetationBatch {
  readonly mesh: THREE.InstancedMesh;
  readonly computeNode: any;
  readonly capacity: number;
  readonly indirectArguments: THREE.IndirectStorageBufferAttribute;

  private readonly source: THREE.InstancedMesh;
  private readonly sourceMatrices: THREE.StorageInstancedBufferAttribute;
  private readonly compactedMatrices: THREE.StorageInstancedBufferAttribute;
  private readonly previousSourceMatrices: THREE.StorageInstancedBufferAttribute;
  private readonly previousCompactedMatrices: THREE.StorageInstancedBufferAttribute;
  private readonly copyPreviousSourceNode: any;
  private sourceMatricesChangedThisFrame = false;
  private readonly sourceColors: THREE.StorageInstancedBufferAttribute | null;
  private readonly compactedColors: THREE.StorageInstancedBufferAttribute | null;
  private readonly localBounds: THREE.StorageBufferAttribute;
  private readonly frustumPlanes: THREE.StorageBufferAttribute;
  private readonly worldMatrix = uniform(new THREE.Matrix4());
  private readonly worldScale = uniform(1);
  private readonly activeCount = uniform(uint(0));
  private readonly argumentsNode: any;
  private readonly planeValues = new Float32Array(MAX_PLANES * 4);
  private readonly planeBuffer: THREE.Frustum;
  private readonly viewProjection = new THREE.Matrix4();
  private readonly scratchMatrix = new THREE.Matrix4();
  private readonly scratchCenter = new THREE.Vector3();
  private readonly computeBounds: Float32Array;
  private lastMatrixVersion = -1;
  private lastColorVersion = -1;
  private lastActiveCount = -1;
  private disposed = false;

  constructor(
    source: THREE.InstancedMesh,
    material: THREE.Material,
    displaySource: THREE.InstancedMesh = source,
    private readonly shadowCasterMargin = 180,
  ) {
    if (!source.isInstancedMesh || source.instanceMatrix.count < 1) {
      throw new RangeError('GPU indirect vegetation requires a non-empty InstancedMesh capacity.');
    }
    if (Array.isArray(material)) throw new TypeError('GPU indirect vegetation requires one converted material.');
    if (!Number.isFinite(shadowCasterMargin) || shadowCasterMargin < 0 || shadowCasterMargin > 1000) {
      throw new RangeError('GPU indirect vegetation shadow-caster margin must be finite and within 0..1000.');
    }
    this.source = source;
    this.capacity = source.instanceMatrix.count;

    const sourceGeometry = displaySource.geometry;
    if (!sourceGeometry.boundingSphere) sourceGeometry.computeBoundingSphere();
    const sphere = sourceGeometry.boundingSphere;
    if (!sphere || !Number.isFinite(sphere.radius) || sphere.radius < 0) {
      throw new Error('GPU indirect vegetation geometry must have a finite bounding sphere.');
    }
    if (!sourceGeometry.index) {
      const vertexCount = sourceGeometry.getAttribute('position')?.count ?? 0;
      if (vertexCount < 3) {
        throw new Error('GPU indirect vegetation geometry must contain at least one triangle.');
      }
      const indices = vertexCount > 65535
        ? new Uint32Array(vertexCount)
        : new Uint16Array(vertexCount);
      for (let index = 0; index < vertexCount; index++) indices[index] = index;
      sourceGeometry.setIndex(new THREE.BufferAttribute(indices, 1));
    }
    // One material is rendered as one indirect draw. Merge the geometry's
    // existing groups into a single full-index draw instead of issuing the
    // same compacted indirect arguments once per legacy material group.
    sourceGeometry.clearGroups();
    sourceGeometry.setDrawRange(0, sourceGeometry.index?.count ?? 0);
    const indexCount = sourceGeometry.index?.count ?? 0;
    if (!Number.isSafeInteger(indexCount) || indexCount < 1) {
      throw new Error('GPU indirect vegetation requires a valid indexed draw range.');
    }

    this.sourceMatrices = new THREE.StorageInstancedBufferAttribute(new Float32Array(this.capacity * 16), 16);
    this.compactedMatrices = new THREE.StorageInstancedBufferAttribute(new Float32Array(this.capacity * 16), 16);
    this.previousSourceMatrices = new THREE.StorageInstancedBufferAttribute(new Float32Array(this.capacity * 16), 16);
    this.previousCompactedMatrices = new THREE.StorageInstancedBufferAttribute(new Float32Array(this.capacity * 16), 16);
    this.sourceMatrices.array.set(source.instanceMatrix.array);
    this.sourceMatrices.needsUpdate = true;
    this.previousSourceMatrices.array.set(source.instanceMatrix.array);
    this.previousSourceMatrices.needsUpdate = true;
    // Three.js r187 copies instanceMatrix.array into the previous-frame attribute
    // on each object update. GPU compaction owns this buffer, so the copy is
    // replaced with a GPU copy from the matching source instance instead.
    this.previousCompactedMatrices.array.set = () => undefined;

    this.sourceColors = source.instanceColor
      ? new THREE.StorageInstancedBufferAttribute(new Float32Array(this.capacity * 3), 3)
      : null;
    this.compactedColors = source.instanceColor
      ? new THREE.StorageInstancedBufferAttribute(new Float32Array(this.capacity * 3), 3)
      : null;
    if (this.sourceColors && source.instanceColor) {
      this.sourceColors.array.set(source.instanceColor.array);
      this.sourceColors.needsUpdate = true;
    }

    this.localBounds = new THREE.StorageBufferAttribute(new Float32Array(this.capacity * 4), 4);
    this.frustumPlanes = new THREE.StorageBufferAttribute(new Float32Array(MAX_PLANES * 4), 4);
    this.computeBounds = new Float32Array(this.capacity * 4);
    this.indirectArguments = new THREE.IndirectStorageBufferAttribute(new Uint32Array(5), 5);
    this.indirectArguments.array.set([indexCount, 0, 0, 0, 0]);
    this.indirectArguments.needsUpdate = true;

    const matricesNode = storage(this.sourceMatrices, 'mat4', this.capacity);
    const previousMatricesNode = storage(this.previousSourceMatrices, 'mat4', this.capacity);
    const outputMatricesNode = storage(this.compactedMatrices, 'mat4', this.capacity);
    const previousOutputMatricesNode = storage(this.previousCompactedMatrices, 'mat4', this.capacity);
    const boundsNode = storage(this.localBounds, 'vec4', this.capacity);
    const planesNode = storage(this.frustumPlanes, 'vec4', MAX_PLANES);
    this.argumentsNode = storage(this.indirectArguments, 'uint', 5).toAtomic();
    const colorsNode = this.sourceColors ? storage(this.sourceColors, 'vec3', this.capacity) : null;
    const outputColorsNode = this.compactedColors ? storage(this.compactedColors, 'vec3', this.capacity) : null;

    this.computeNode = Fn(() => {
      const sourceIndex = instanceIndex;
      If(sourceIndex.lessThan(this.activeCount), () => {
        const bound = boundsNode.element(sourceIndex);
        const center = this.worldMatrix.mul(vec4(bound.xyz, 1)).xyz;
        const radius = bound.w.mul(this.worldScale);
        const visible = bool(true).toVar();
        for (let planeIndex = 0; planeIndex < MAX_PLANES; planeIndex++) {
          const plane = planesNode.element(planeIndex);
          visible.assign(visible.and(center.dot(plane.xyz).add(plane.w).greaterThan(radius.negate())));
        }
        If(visible, () => {
          const outputIndex = atomicAdd(this.argumentsNode.element(1), uint(1));
          outputMatricesNode.element(outputIndex).assign(matricesNode.element(sourceIndex));
          previousOutputMatricesNode.element(outputIndex).assign(previousMatricesNode.element(sourceIndex));
          if (colorsNode && outputColorsNode) {
            outputColorsNode.element(outputIndex).assign(colorsNode.element(sourceIndex));
          }
        });
      });
    })().compute(this.capacity);

    this.copyPreviousSourceNode = Fn(() => {
      const sourceIndex = instanceIndex;
      previousMatricesNode.element(sourceIndex).assign(matricesNode.element(sourceIndex));
    })().compute(this.capacity);

    this.mesh = displaySource.clone();
    this.mesh.geometry = sourceGeometry;
    this.mesh.material = material;
    this.mesh.instanceMatrix = this.compactedMatrices as unknown as THREE.InstancedMesh['instanceMatrix'];
    (this.compactedMatrices as any).clone = () => this.previousCompactedMatrices;
    this.mesh.instanceColor = this.compactedColors as unknown as THREE.InstancedMesh['instanceColor'];
    this.mesh.count = this.capacity;
    this.mesh.geometry.setIndirect(this.indirectArguments);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = source.castShadow;
    this.mesh.receiveShadow = source.receiveShadow;

    this.planeBuffer = new THREE.Frustum();
    this.updateSourceData();
  }

  /** Uploads only changed source instance data; compaction itself remains GPU-only. */
  update(camera: THREE.Camera, renderer: ComputeRenderer): void {
    this.assertLive();
    if (!camera || !renderer || typeof renderer.compute !== 'function') {
      throw new TypeError('GPU indirect vegetation requires a camera and initialized WebGPU renderer.');
    }

    this.updateSourceData();
    this.mesh.updateWorldMatrix(true, false);
    this.worldMatrix.value.copy(this.mesh.matrixWorld);
    const matrixElements = this.mesh.matrixWorld.elements;
    const scaleX = Math.hypot(matrixElements[0], matrixElements[1], matrixElements[2]);
    const scaleY = Math.hypot(matrixElements[4], matrixElements[5], matrixElements[6]);
    const scaleZ = Math.hypot(matrixElements[8], matrixElements[9], matrixElements[10]);
    this.worldScale.value = Math.max(scaleX, scaleY, scaleZ, 1e-6);

    camera.updateMatrixWorld(true);
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.planeBuffer.setFromProjectionMatrix(this.viewProjection, THREE.WebGPUCoordinateSystem);
    for (let index = 0; index < MAX_PLANES; index++) {
      const plane = this.planeBuffer.planes[index];
      const offset = index * 4;
      this.planeValues[offset] = plane.normal.x;
      this.planeValues[offset + 1] = plane.normal.y;
      this.planeValues[offset + 2] = plane.normal.z;
      // Include off-camera casters that can project into the camera frustum.
      // The cascade maxFar is 180, so this conservative margin keeps their
      // instances available to the same indirect list during shadow passes.
      this.planeValues[offset + 3] = plane.constant + this.shadowCasterMargin;
    }
    this.frustumPlanes.array.set(this.planeValues);
    this.frustumPlanes.needsUpdate = true;

    this.activeCount.value = Math.max(0, Math.min(this.source.count, this.capacity));
    this.indirectArguments.array.set([
      this.indirectArguments.array[0],
      0, 0, 0, 0,
    ]);
    this.indirectArguments.needsUpdate = true;
    renderer.compute(this.computeNode);
  }

  /** Commits current per-instance transforms for next frame's velocity reprojection. */
  finishFrame(renderer: ComputeRenderer): void {
    this.assertLive();
    if (!this.sourceMatricesChangedThisFrame) return;
    renderer.compute(this.copyPreviousSourceNode);
    this.sourceMatricesChangedThisFrame = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mesh.dispatchEvent({ type: 'dispose' });
    this.computeNode.dispose?.();
    this.copyPreviousSourceNode.dispose?.();
    this.sourceMatrices.dispose();
    this.compactedMatrices.dispose();
    this.previousSourceMatrices.dispose();
    this.previousCompactedMatrices.dispose();
    this.sourceColors?.dispose();
    this.compactedColors?.dispose();
    this.localBounds.dispose();
    this.frustumPlanes.dispose();
    this.indirectArguments.dispose();
  }

  private updateSourceData(): void {
    if (this.source.instanceMatrix.version !== this.lastMatrixVersion ||
        this.source.count !== this.lastActiveCount) {
      this.sourceMatrices.array.set(this.source.instanceMatrix.array);
      this.sourceMatrices.needsUpdate = true;
      this.sourceMatricesChangedThisFrame = true;
      this.updateBounds();
      this.lastMatrixVersion = this.source.instanceMatrix.version;
      this.lastActiveCount = this.source.count;
    }
    const colorVersion = this.source.instanceColor?.version ?? -1;
    if (this.sourceColors && this.source.instanceColor && colorVersion !== this.lastColorVersion) {
      this.sourceColors.array.set(this.source.instanceColor.array);
      this.sourceColors.needsUpdate = true;
      this.lastColorVersion = colorVersion;
    }
  }

  private updateBounds(): void {
    const geometry = this.source.geometry;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    const sphere = geometry.boundingSphere;
    if (!sphere) throw new Error('GPU indirect vegetation source bounds are unavailable.');
    const wind = this.source.userData.aetherNativeVegetation?.wind as
      | { amplitude?: number; gust?: number }
      | undefined;
    const windExpansion = Math.max(0, Math.abs(wind?.amplitude ?? 0) * (1 + Math.max(0, wind?.gust ?? 0)) * 1.5);
    const baseRadius = sphere.radius + windExpansion;
    for (let index = 0; index < this.capacity; index++) {
      const offset = index * 16;
      this.scratchMatrix.fromArray(this.source.instanceMatrix.array, offset);
      this.scratchCenter.copy(sphere.center).applyMatrix4(this.scratchMatrix);
      const elements = this.scratchMatrix.elements;
      const scaleX = Math.hypot(elements[0], elements[1], elements[2]);
      const scaleY = Math.hypot(elements[4], elements[5], elements[6]);
      const scaleZ = Math.hypot(elements[8], elements[9], elements[10]);
      const radius = baseRadius * Math.max(scaleX, scaleY, scaleZ);
      const output = index * 4;
      this.computeBounds[output] = this.scratchCenter.x;
      this.computeBounds[output + 1] = this.scratchCenter.y;
      this.computeBounds[output + 2] = this.scratchCenter.z;
      this.computeBounds[output + 3] = radius;
    }
    this.localBounds.array.set(this.computeBounds);
    this.localBounds.needsUpdate = true;
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('GPU indirect vegetation batch has been disposed.');
  }
}
