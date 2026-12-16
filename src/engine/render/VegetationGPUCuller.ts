import {
  WebGPUComputeBackend,
  type AetherGPUBuffer,
  type AetherGPUComputePipeline,
  type AetherGPUBindGroup,
} from './WebGPUComputeBackend';

export const VEGETATION_CULLING_WGSL = `
struct CullParams {
  planes: array<vec4<f32>, 6>,
  instanceCount: u32,
  _padding: vec3<u32>,
};

struct DrawArguments {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};

@group(0) @binding(0) var<storage, read> instanceSpheres: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read_write> visibleIndices: array<u32>;
@group(0) @binding(2) var<storage, read_write> drawArguments: DrawArguments;
@group(0) @binding(3) var<uniform> params: CullParams;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let instanceIndex = invocation.x;
  if (instanceIndex >= params.instanceCount) {
    return;
  }

  let sphere = instanceSpheres[instanceIndex];
  var visible = true;
  for (var planeIndex = 0u; planeIndex < 6u; planeIndex++) {
    let plane = params.planes[planeIndex];
    if (dot(plane.xyz, sphere.xyz) + plane.w < -sphere.w) {
      visible = false;
      break;
    }
  }

  if (visible) {
    let outputIndex = atomicAdd(&drawArguments.instanceCount, 1u);
    visibleIndices[outputIndex] = instanceIndex;
  }
}
`;

export interface VegetationGPUCullerOptions {
  spheres: Float32Array;
  frustumPlanes: Float32Array;
  indexCount: number;
}

/**
 * GPU frustum culling for vegetation bounding spheres.
 * The compute pass writes a compact visible-index list and the instanceCount
 * field of a drawIndexedIndirect argument buffer. A matching vertex shader
 * must use visibleIndices[instance_index] to fetch the original instance.
 */
export class VegetationGPUCuller {
  readonly visibleIndices: AetherGPUBuffer;
  readonly indirectArguments: AetherGPUBuffer;
  private readonly sphereBuffer: AetherGPUBuffer;
  private readonly paramsBuffer: AetherGPUBuffer;
  private readonly pipeline: AetherGPUComputePipeline;
  private readonly bindGroup: AetherGPUBindGroup;
  private readonly instanceCount: number;
  private disposed = false;

  private constructor(
    private readonly backend: WebGPUComputeBackend,
    options: VegetationGPUCullerOptions,
  ) {
    this.instanceCount = options.spheres.length / 4;
    this.sphereBuffer = backend.createStorageBuffer(options.spheres, 'Aether vegetation bounds');
    this.visibleIndices = backend.createStorageBuffer(
      new Uint32Array(this.instanceCount),
      'Aether visible vegetation indices',
    );
    this.indirectArguments = backend.createIndirectDrawBuffer(
      'drawIndexed',
      [options.indexCount, 0, 0, 0, 0],
    );
    const params = new Float32Array(32);
    params.set(options.frustumPlanes, 0);
    params[24] = this.instanceCount;
    this.paramsBuffer = backend.createUniformBuffer(params, 'Aether vegetation culling parameters');
    this.pipeline = backend.createComputePipeline(VEGETATION_CULLING_WGSL, 'main', 'Aether vegetation culling');
    this.bindGroup = backend.createBindGroup(
      this.pipeline,
      [this.sphereBuffer, this.visibleIndices, this.indirectArguments, this.paramsBuffer],
      'Aether vegetation culling bindings',
    );
  }

  static create(
    backend: WebGPUComputeBackend,
    options: VegetationGPUCullerOptions,
  ): VegetationGPUCuller {
    if (!options || !(options.spheres instanceof Float32Array) ||
        options.spheres.length === 0 || options.spheres.length % 4 !== 0) {
      throw new RangeError('Vegetation spheres must be a non-empty Float32Array of center.xyz and radius tuples.');
    }
    if (options.spheres.some(value => !Number.isFinite(value)) ||
        Array.from({ length: options.spheres.length / 4 }, (_, index) => options.spheres[index * 4 + 3])
          .some(radius => radius <= 0)) {
      throw new RangeError('Vegetation sphere values must be finite and radii must be positive.');
    }
    if (!(options.frustumPlanes instanceof Float32Array) || options.frustumPlanes.length !== 24 ||
        options.frustumPlanes.some(value => !Number.isFinite(value))) {
      throw new RangeError('Frustum planes must contain six finite vec4 values.');
    }
    for (let plane = 0; plane < 6; plane++) {
      const offset = plane * 4;
      const length = Math.hypot(
        options.frustumPlanes[offset],
        options.frustumPlanes[offset + 1],
        options.frustumPlanes[offset + 2],
      );
      if (Math.abs(length - 1) > 1e-3) {
        throw new RangeError('Frustum plane normals must be normalized.');
      }
    }
    if (!Number.isSafeInteger(options.indexCount) || options.indexCount <= 0 ||
        options.indexCount > 0xffffffff) {
      throw new RangeError('Vegetation indexCount must be a positive unsigned 32-bit integer.');
    }
    return new VegetationGPUCuller(backend, options);
  }

  updateFrustumPlanes(planes: Float32Array): void {
    this.assertActive();
    if (!(planes instanceof Float32Array) || planes.length !== 24 ||
        planes.some(value => !Number.isFinite(value))) {
      throw new RangeError('Frustum planes must contain six finite vec4 values.');
    }
    for (let plane = 0; plane < 6; plane++) {
      const offset = plane * 4;
      if (Math.abs(Math.hypot(planes[offset], planes[offset + 1], planes[offset + 2]) - 1) > 1e-3) {
        throw new RangeError('Frustum plane normals must be normalized.');
      }
    }
    const params = new Float32Array(32);
    params.set(planes);
    params[24] = this.instanceCount;
    this.backend.writeBuffer(this.paramsBuffer, 0, params);
  }

  cull(): void {
    this.assertActive();
    this.backend.writeBuffer(this.indirectArguments, 4, new Uint32Array([0]));
    this.backend.dispatch(
      this.pipeline,
      [this.bindGroup],
      [Math.ceil(this.instanceCount / 64), 1, 1],
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sphereBuffer.destroy();
    this.visibleIndices.destroy();
    this.indirectArguments.destroy();
    this.paramsBuffer.destroy();
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('Vegetation GPU culler has been disposed.');
  }
}
