/**
 * WebGPU vegetation visibility compaction.
 *
 * The compute pass writes a dense visible-instance index list and a native
 * drawIndexedIndirect argument block. The caller binds visibleInstanceIndices
 * as a read-only storage buffer in its vegetation vertex shader, then submits
 * drawIndexedIndirect(indirectArguments, 0). No CPU readback is required.
 *
 * This is intentionally a device-injected backend: the renderer can own device
 * creation/loss policy while this class owns buffers and compaction dispatch.
 */
export interface AetherGPUBuffer {
  destroy(): void;
}
export interface AetherGPUComputePass {
  setPipeline(pipeline: unknown): void;
  setBindGroup(index: number, bindGroup: unknown): void;
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
  end(): void;
}
export interface AetherGPUCommandEncoder {
  beginComputePass(): AetherGPUComputePass;
}
export interface AetherGPUIndexedRenderPass {
  drawIndexedIndirect(buffer: AetherGPUBuffer, offset: number): void;
}
export interface AetherGPUDevice {
  createBuffer(descriptor: { label?: string; size: number; usage: number }): AetherGPUBuffer;
  createShaderModule(descriptor: { label?: string; code: string }): unknown;
  createComputePipeline(descriptor: {
    label?: string;
    layout: 'auto';
    compute: { module: unknown; entryPoint: string };
  }): { getBindGroupLayout(index: number): unknown };
  createBindGroup(descriptor: {
    label?: string;
    layout: unknown;
    entries: Array<{ binding: number; resource: { buffer: AetherGPUBuffer } }>;
  }): unknown;
  queue: { writeBuffer(buffer: AetherGPUBuffer, bufferOffset: number, data: ArrayBufferView): void };
}

const BUFFER_USAGE = {
  COPY_DST: 8,
  STORAGE: 128,
  INDIRECT: 256,
  UNIFORM: 64,
} as const;
const WORKGROUP_SIZE = 128;

export function buildVegetationCompactionWGSL(): string {
  return `
struct Frustum {
  planes: array<vec4<f32>, 6>,
};
struct DrawIndexedIndirectArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};
@group(0) @binding(0) var<storage, read> instanceSpheres: array<vec4<f32>>;
@group(0) @binding(1) var<uniform> frustum: Frustum;
@group(0) @binding(2) var<storage, read_write> visibleIndices: array<u32>;
@group(0) @binding(3) var<storage, read_write> drawArgs: DrawIndexedIndirectArgs;
@group(0) @binding(4) var<uniform> parameters: vec4<u32>;

@compute @workgroup_size(${WORKGROUP_SIZE})
fn main(@builtin(global_invocation_id) globalId: vec3<u32>) {
  let instanceIndex = globalId.x;
  if (instanceIndex >= parameters.x) { return; }
  let sphere = instanceSpheres[instanceIndex];
  var visible = true;
  for (var planeIndex = 0u; planeIndex < 6u; planeIndex += 1u) {
    let plane = frustum.planes[planeIndex];
    if (dot(plane.xyz, sphere.xyz) + plane.w < -sphere.w) {
      visible = false;
      break;
    }
  }
  if (visible) {
    // Reserve a slot only while capacity remains. atomicAdd() followed by a
    // bounds check is unsafe: the indirect instanceCount can exceed the
    // visible-index buffer and make the vertex shader read out of bounds.
    var compactedIndex = atomicLoad(&drawArgs.instanceCount);
    loop {
      if (compactedIndex >= parameters.y) { break; }
      let reservation = atomicCompareExchangeWeak(
        &drawArgs.instanceCount, compactedIndex, compactedIndex + 1u
      );
      if (reservation.exchanged) {
        visibleIndices[compactedIndex] = instanceIndex;
        break;
      }
      compactedIndex = reservation.old_value;
    }
  }
}
`;
}

export class WebGPUVegetationCompaction {
  readonly visibleInstanceIndices: AetherGPUBuffer;
  readonly indirectArguments: AetherGPUBuffer;
  private readonly instanceSpheres: AetherGPUBuffer;
  private readonly frustumPlanes: AetherGPUBuffer;
  private readonly parameters: AetherGPUBuffer;
  private readonly pipeline: { getBindGroupLayout(index: number): unknown };
  private readonly bindGroup: unknown;
  private disposed = false;

  constructor(
    private readonly device: AetherGPUDevice,
    readonly capacity: number,
  ) {
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 1_000_000) {
      throw new RangeError('WebGPU vegetation capacity must be from 1 to 1000000.');
    }
    this.instanceSpheres = device.createBuffer({
      label: 'AETHER vegetation instance bounds',
      size: capacity * 16,
      usage: BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_DST,
    });
    this.frustumPlanes = device.createBuffer({
      label: 'AETHER vegetation frustum planes',
      size: 6 * 16,
      usage: BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST,
    });
    this.visibleInstanceIndices = device.createBuffer({
      label: 'AETHER compacted visible vegetation indices',
      size: capacity * 4,
      usage: BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_DST,
    });
    // WebGPU indexed-indirect ABI: indexCount, instanceCount, firstIndex,
    // baseVertex, firstInstance. instanceCount is atomically written by compute.
    this.indirectArguments = device.createBuffer({
      label: 'AETHER vegetation drawIndexedIndirect arguments',
      size: 5 * 4,
      usage: BUFFER_USAGE.STORAGE | BUFFER_USAGE.INDIRECT | BUFFER_USAGE.COPY_DST,
    });
    this.parameters = device.createBuffer({
      label: 'AETHER vegetation compaction parameters',
      size: 16,
      usage: BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST,
    });
    const module = device.createShaderModule({
      label: 'AETHER vegetation visibility compaction',
      code: buildVegetationCompactionWGSL(),
    });
    this.pipeline = device.createComputePipeline({
      label: 'AETHER vegetation visibility compaction pipeline',
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });
    this.bindGroup = device.createBindGroup({
      label: 'AETHER vegetation visibility compaction bindings',
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.instanceSpheres } },
        { binding: 1, resource: { buffer: this.frustumPlanes } },
        { binding: 2, resource: { buffer: this.visibleInstanceIndices } },
        { binding: 3, resource: { buffer: this.indirectArguments } },
        { binding: 4, resource: { buffer: this.parameters } },
      ],
    });
  }

  encode(
    encoder: AetherGPUCommandEncoder,
    instanceSpheres: Float32Array,
    frustumPlanes: Float32Array,
    indexCount: number,
  ): number {
    if (this.disposed) throw new Error('WebGPU vegetation compaction has been disposed.');
    if (instanceSpheres.length % 4 !== 0) {
      throw new RangeError('Instance sphere data must contain packed vec4 values.');
    }
    const instanceCount = instanceSpheres.length / 4;
    if (instanceCount > this.capacity) {
      throw new RangeError('Instance sphere data exceeds the allocated GPU capacity.');
    }
    for (let valueIndex = 0; valueIndex < instanceSpheres.length; valueIndex++) {
      const value = instanceSpheres[valueIndex];
      if (!Number.isFinite(value) || (valueIndex % 4 === 3 && value < 0)) {
        throw new RangeError('Instance bounds must be finite and sphere radii non-negative.');
      }
    }
    if (frustumPlanes.length !== 24) {
      throw new RangeError('Six finite frustum planes are required.');
    }
    for (let planeValue = 0; planeValue < frustumPlanes.length; planeValue++) {
      if (!Number.isFinite(frustumPlanes[planeValue])) {
        throw new RangeError('Six finite frustum planes are required.');
      }
    }
    if (!Number.isSafeInteger(indexCount) || indexCount < 0 || indexCount > 0xffffffff) {
      throw new RangeError('Indirect index count must fit the unsigned 32-bit indirect-draw field.');
    }
    if (instanceCount === 0) {
      this.device.queue.writeBuffer(this.indirectArguments, 0,
        new Uint32Array([indexCount, 0, 0, 0, 0]));
      return 0;
    }
    this.device.queue.writeBuffer(this.instanceSpheres, 0, instanceSpheres);
    this.device.queue.writeBuffer(this.frustumPlanes, 0, frustumPlanes);
    // Reset the atomic counter and all fixed indirect fields before dispatch.
    this.device.queue.writeBuffer(this.indirectArguments, 0,
      new Uint32Array([indexCount, 0, 0, 0, 0]));
    this.device.queue.writeBuffer(this.parameters, 0,
      new Uint32Array([instanceCount, this.capacity, 0, 0]));
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(Math.ceil(instanceCount / WORKGROUP_SIZE));
    pass.end();
    return Math.ceil(instanceCount / WORKGROUP_SIZE);
  }

  /** Submit the compacted visible instances without a CPU readback. */
  drawIndexedIndirect(renderPass: AetherGPUIndexedRenderPass): void {
    if (this.disposed) throw new Error('WebGPU vegetation compaction has been disposed.');
    renderPass.drawIndexedIndirect(this.indirectArguments, 0);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.instanceSpheres.destroy();
    this.frustumPlanes.destroy();
    this.visibleInstanceIndices.destroy();
    this.indirectArguments.destroy();
    this.parameters.destroy();
  }
}
