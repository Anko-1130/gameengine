import * as THREE from 'three';

interface GPUBufferLike { destroy(): void; }
interface GPUQueueLike { writeBuffer(buffer: GPUBufferLike, offset: number, data: ArrayBufferView): void; }
interface GPUDeviceLike {
  queue: GPUQueueLike;
  createBuffer(descriptor: { label?: string; size: number; usage: number }): GPUBufferLike;
  createShaderModule(descriptor: { label?: string; code: string }): unknown;
  createComputePipeline(descriptor: any): { getBindGroupLayout(index: number): unknown };
  createRenderPipeline(descriptor: any): unknown;
  createBindGroup(descriptor: any): unknown;
}
interface GPUComputePassLike {
  setPipeline(pipeline: unknown): void;
  setBindGroup(index: number, group: unknown): void;
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
  end(): void;
}
interface GPURenderPassLike {
  setPipeline(pipeline: unknown): void;
  setBindGroup(index: number, group: unknown): void;
  setVertexBuffer(slot: number, buffer: GPUBufferLike): void;
  setIndexBuffer(buffer: GPUBufferLike, format: 'uint16' | 'uint32'): void;
  drawIndexedIndirect(buffer: GPUBufferLike, offset: number): void;
  end(): void;
}
export interface GPUCommandEncoderLike {
  beginComputePass(): GPUComputePassLike;
  beginRenderPass(descriptor: any): GPURenderPassLike;
  finish(): unknown;
}
export interface GPUDeviceWithEncoder extends GPUDeviceLike {
  createCommandEncoder(): GPUCommandEncoderLike;
  queue: GPUQueueLike & { submit(commands: unknown[]): void };
}

const BUFFER = { MAP_WRITE: 2, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256 } as const;
const WORKGROUP_SIZE = 128;
const INSTANCE_FLOATS = 20;

/** A packed GPU representation shared by compute culling and vertex fetch. */
export interface WebGPUVegetationBatchData {
  vertices: Float32Array;
  indices: Uint16Array | Uint32Array;
  instances: Float32Array;
  bounds: Float32Array;
  indexFormat: 'uint16' | 'uint32';
  instanceCount: number;
}

/**
 * Converts the engine's existing InstancedMesh vegetation batch without changing
 * its CPU-side ownership. Instance order is preserved so compacted IDs address
 * the original transform/color records.
 */
export function packVegetationInstancedMesh(mesh: THREE.InstancedMesh): WebGPUVegetationBatchData {
  mesh.updateWorldMatrix(true, false);
  const position = mesh.geometry.getAttribute('position');
  if (!position || position.itemSize < 3) throw new Error('Vegetation geometry requires a vec3 position attribute.');
  if (!mesh.geometry.getAttribute('normal')) mesh.geometry.computeVertexNormals();
  const normal = mesh.geometry.getAttribute('normal');
  if (!normal || normal.itemSize < 3) throw new Error('Vegetation geometry requires a vec3 normal attribute.');

  const vertices = new Float32Array(position.count * 6);
  for (let i = 0; i < position.count; i++) {
    const o = i * 6;
    vertices[o] = position.getX(i);
    vertices[o + 1] = position.getY(i);
    vertices[o + 2] = position.getZ(i);
    vertices[o + 3] = normal.getX(i);
    vertices[o + 4] = normal.getY(i);
    vertices[o + 5] = normal.getZ(i);
  }

  const sourceIndex = mesh.geometry.index;
  const indices = sourceIndex
    ? (sourceIndex.array instanceof Uint32Array
      ? new Uint32Array(sourceIndex.array)
      : new Uint16Array(sourceIndex.array as ArrayLike<number>))
    : new Uint16Array(Array.from({ length: position.count }, (_, i) => i));
  if (!sourceIndex && position.count > 65535) {
    throw new RangeError('Non-indexed vegetation geometry above 65535 vertices must be indexed before GPU upload.');
  }

  const instanceCount = mesh.count;
  const instances = new Float32Array(instanceCount * INSTANCE_FLOATS);
  const bounds = new Float32Array(instanceCount * 4);
  const localSphere = mesh.geometry.boundingSphere ?? (mesh.geometry.computeBoundingSphere(), mesh.geometry.boundingSphere);
  if (!localSphere) throw new Error('Vegetation geometry has no finite bounding sphere.');
  const center = localSphere.center;
  const matrix = new THREE.Matrix4();
  const worldCenter = new THREE.Vector3();
  const color = new THREE.Color();
  for (let i = 0; i < instanceCount; i++) {
    const matrixOffset = i * 16;
    for (let j = 0; j < 16; j++) instances[i * INSTANCE_FLOATS + j] = mesh.instanceMatrix.array[matrixOffset + j];
    if (mesh.instanceColor) {
      color.fromArray(mesh.instanceColor.array, i * 3);
    } else {
      color.setRGB(1, 1, 1);
    }
    const colorOffset = i * INSTANCE_FLOATS + 16;
    instances[colorOffset] = color.r;
    instances[colorOffset + 1] = color.g;
    instances[colorOffset + 2] = color.b;
    instances[colorOffset + 3] = 1;

    matrix.fromArray(mesh.instanceMatrix.array, matrixOffset);
    matrix.premultiply(mesh.matrixWorld);
    for (let j = 0; j < 16; j++) instances[i * INSTANCE_FLOATS + j] = matrix.elements[j];
    worldCenter.copy(center).applyMatrix4(matrix);
    const scale = matrix.getMaxScaleOnAxis();
    const radius = localSphere.radius * scale;
    const boundOffset = i * 4;
    bounds[boundOffset] = worldCenter.x;
    bounds[boundOffset + 1] = worldCenter.y;
    bounds[boundOffset + 2] = worldCenter.z;
    bounds[boundOffset + 3] = radius;
  }
  for (const value of instances) if (!Number.isFinite(value)) throw new RangeError('Vegetation instance data must be finite.');
  for (const value of bounds) if (!Number.isFinite(value)) throw new RangeError('Vegetation bounds must be finite.');
  return {
    vertices,
    indices,
    instances,
    bounds,
    indexFormat: indices instanceof Uint32Array ? 'uint32' : 'uint16',
    instanceCount,
  };
}

function createComputeWGSL(): string {
  return `
struct Frustum { planes: array<vec4<f32>, 6>, };
struct DrawArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};
@group(0) @binding(0) var<storage, read> bounds: array<vec4<f32>>;
@group(0) @binding(1) var<uniform> frustum: Frustum;
@group(0) @binding(2) var<storage, read_write> visible: array<u32>;
@group(0) @binding(3) var<storage, read_write> args: DrawArgs;
@group(0) @binding(4) var<uniform> params: vec4<u32>;
@compute @workgroup_size(${WORKGROUP_SIZE})
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let id = gid.x;
  if (id >= params.x) { return; }
  let sphere = bounds[id];
  for (var p = 0u; p < 6u; p += 1u) {
    let plane = frustum.planes[p];
    if (dot(plane.xyz, sphere.xyz) + plane.w < -sphere.w) { return; }
  }
  var slot = atomicLoad(&args.instanceCount);
  loop {
    if (slot >= params.y) { return; }
    let result = atomicCompareExchangeWeak(&args.instanceCount, slot, slot + 1u);
    if (result.exchanged) {
      visible[slot] = id;
      return;
    }
    slot = result.old_value;
  }
}`;
}

function createRenderWGSL(): string {
  return `
struct InstanceData { model: mat4x4<f32>, color: vec4<f32>, };
@group(0) @binding(0) var<storage, read> instances: array<InstanceData>;
@group(0) @binding(1) var<storage, read> visible: array<u32>;
@group(0) @binding(2) var<uniform> viewProjection: mat4x4<f32>;
struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
};
struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) color: vec4<f32>,
};
@vertex
fn vsMain(input: VertexInput, @builtin(instance_index) compactedId: u32) -> VertexOutput {
  let sourceId = visible[compactedId];
  let instance = instances[sourceId];
  var output: VertexOutput;
  let worldPosition = instance.model * vec4<f32>(input.position, 1.0);
  output.position = viewProjection * worldPosition;
  output.normal = normalize((instance.model * vec4<f32>(input.normal, 0.0)).xyz);
  output.color = instance.color;
  return output;
}
@fragment
fn fsMain(input: VertexOutput) -> @location(0) vec4<f32> {
  let n = normalize(input.normal);
  let light = 0.28 + 0.72 * max(dot(n, normalize(vec3<f32>(-0.4, 0.8, 0.3))), 0.0);
  return vec4<f32>(input.color.rgb * light, input.color.a);
}`;
}

/**
 * Native WebGPU vegetation draw path. Compute culling, visible-index compaction,
 * vertex-stage indirection and drawIndexedIndirect are encoded into one command
 * buffer; no visible-index or counter readback occurs on the CPU.
 *
 * The WebGL renderer remains the compatibility fallback. This pass is explicitly
 * attached to a native WebGPU command encoder/device by the renderer backend.
 */
export class WebGPUVegetationRenderPath {
  readonly capacity: number;
  private readonly boundsBuffer: GPUBufferLike;
  private readonly frustumBuffer: GPUBufferLike;
  private readonly visibleBuffer: GPUBufferLike;
  private readonly indirectBuffer: GPUBufferLike;
  private readonly paramsBuffer: GPUBufferLike;
  private readonly instanceBuffer: GPUBufferLike;
  private readonly cameraBuffer: GPUBufferLike;
  private readonly vertexBuffer: GPUBufferLike;
  private readonly indexBuffer: GPUBufferLike;
  private readonly computePipeline: { getBindGroupLayout(index: number): unknown };
  private readonly computeGroup: unknown;
  private readonly renderPipeline: unknown;
  private readonly renderGroup: unknown;
  private readonly indexFormat: 'uint16' | 'uint32';
  private readonly indexCount: number;
  private disposed = false;

  constructor(
    private readonly device: GPUDeviceWithEncoder,
    data: WebGPUVegetationBatchData,
    colorFormat: string,
    depthFormat = 'depth24plus',
  ) {
    this.capacity = Math.max(data.instanceCount, 1);
    if (!Number.isSafeInteger(this.capacity) || this.capacity < data.instanceCount || this.capacity < 1) {
      throw new RangeError('Vegetation GPU instance capacity is invalid.');
    }
    if (data.bounds.length !== data.instanceCount * 4 || data.instances.length !== data.instanceCount * INSTANCE_FLOATS) {
      throw new RangeError('Vegetation instance and bounds buffers have inconsistent lengths.');
    }
    if (data.indices.length < 1 || data.vertices.length < 6 || data.vertices.length % 6 !== 0) {
      throw new RangeError('Vegetation mesh data is empty or malformed.');
    }
    this.indexFormat = data.indexFormat;
    this.indexCount = data.indices.length;

    this.boundsBuffer = device.createBuffer({ label: 'AETHER vegetation bounds', size: this.capacity * 16, usage: BUFFER.STORAGE | BUFFER.COPY_DST });
    this.frustumBuffer = device.createBuffer({ label: 'AETHER vegetation frustum', size: 96, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.visibleBuffer = device.createBuffer({ label: 'AETHER compacted visible IDs', size: this.capacity * 4, usage: BUFFER.STORAGE });
    this.indirectBuffer = device.createBuffer({ label: 'AETHER indexed indirect args', size: 20, usage: BUFFER.STORAGE | BUFFER.INDIRECT | BUFFER.COPY_DST });
    this.paramsBuffer = device.createBuffer({ label: 'AETHER culling parameters', size: 16, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.instanceBuffer = device.createBuffer({ label: 'AETHER vegetation transforms and colors', size: this.capacity * INSTANCE_FLOATS * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST });
    this.cameraBuffer = device.createBuffer({ label: 'AETHER vegetation view projection', size: 64, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.vertexBuffer = device.createBuffer({ label: 'AETHER vegetation vertices', size: data.vertices.byteLength, usage: BUFFER.VERTEX | BUFFER.COPY_DST });
    this.indexBuffer = device.createBuffer({ label: 'AETHER vegetation indices', size: data.indices.byteLength, usage: BUFFER.INDEX | BUFFER.COPY_DST });

    if (data.instanceCount > 0) {
      device.queue.writeBuffer(this.boundsBuffer, 0, data.bounds);
      device.queue.writeBuffer(this.instanceBuffer, 0, data.instances);
    }
    device.queue.writeBuffer(this.vertexBuffer, 0, data.vertices);
    device.queue.writeBuffer(this.indexBuffer, 0, data.indices);

    const computeModule = device.createShaderModule({ label: 'AETHER vegetation compaction WGSL', code: createComputeWGSL() });
    this.computePipeline = device.createComputePipeline({
      label: 'AETHER vegetation compaction pipeline',
      layout: 'auto',
      compute: { module: computeModule, entryPoint: 'main' },
    });
    this.computeGroup = device.createBindGroup({
      label: 'AETHER vegetation compute bindings',
      layout: this.computePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.boundsBuffer } },
        { binding: 1, resource: { buffer: this.frustumBuffer } },
        { binding: 2, resource: { buffer: this.visibleBuffer } },
        { binding: 3, resource: { buffer: this.indirectBuffer } },
        { binding: 4, resource: { buffer: this.paramsBuffer } },
      ],
    });

    const renderModule = device.createShaderModule({ label: 'AETHER vegetation indirect render WGSL', code: createRenderWGSL() });
    this.renderPipeline = device.createRenderPipeline({
      label: 'AETHER GPU-compacted vegetation render pipeline',
      layout: 'auto',
      vertex: {
        module: renderModule,
        entryPoint: 'vsMain',
        buffers: [{
          arrayStride: 24,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
          ],
        }],
      },
      fragment: { module: renderModule, entryPoint: 'fsMain', targets: [{ format: colorFormat }] },
      primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'back' },
      depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'less' },
    });
    this.renderGroup = device.createBindGroup({
      label: 'AETHER vegetation vertex storage bindings',
      layout: (this.renderPipeline as { getBindGroupLayout(index: number): unknown }).getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.instanceBuffer } },
        { binding: 1, resource: { buffer: this.visibleBuffer } },
        { binding: 2, resource: { buffer: this.cameraBuffer } },
      ],
    });
  }

  updateInstances(instances: Float32Array, bounds: Float32Array): void {
    this.assertLive();
    if (instances.length !== this.capacity * INSTANCE_FLOATS || bounds.length !== this.capacity * 4) {
      throw new RangeError('Updated vegetation data must match the allocated instance capacity.');
    }
    for (const value of instances) if (!Number.isFinite(value)) throw new RangeError('Instance data must be finite.');
    for (let i = 0; i < bounds.length; i++) {
      const value = bounds[i];
      if (!Number.isFinite(value) || (i % 4 === 3 && value < 0)) throw new RangeError('Instance bounds must be finite with non-negative radii.');
    }
    this.device.queue.writeBuffer(this.instanceBuffer, 0, instances);
    this.device.queue.writeBuffer(this.boundsBuffer, 0, bounds);
  }

  encode(
    encoder: GPUCommandEncoderLike,
    frustumPlanes: Float32Array,
    instanceCount: number,
    colorView: unknown,
    depthView: unknown,
    viewProjection: Float32Array,
  ): void {
    this.assertLive();
    if (frustumPlanes.length !== 24 || !Array.from(frustumPlanes).every(Number.isFinite)) {
      throw new RangeError('Exactly six finite frustum planes are required.');
    }
    if (!Number.isSafeInteger(instanceCount) || instanceCount < 0 || instanceCount > this.capacity) {
      throw new RangeError('Visible source instance count exceeds GPU capacity.');
    }
    if (viewProjection.length !== 16 || !Array.from(viewProjection).every(Number.isFinite)) {
      throw new RangeError('A finite 4x4 view-projection matrix is required.');
    }
    this.device.queue.writeBuffer(this.cameraBuffer, 0, viewProjection);
    this.device.queue.writeBuffer(this.frustumBuffer, 0, frustumPlanes);
    this.device.queue.writeBuffer(this.paramsBuffer, 0, new Uint32Array([instanceCount, this.capacity, 0, 0]));
    this.device.queue.writeBuffer(this.indirectBuffer, 0, new Uint32Array([this.indexCount, 0, 0, 0, 0]));

    const compute = encoder.beginComputePass();
    compute.setPipeline(this.computePipeline);
    compute.setBindGroup(0, this.computeGroup);
    if (instanceCount > 0) compute.dispatchWorkgroups(Math.ceil(instanceCount / WORKGROUP_SIZE));
    compute.end();

    const render = encoder.beginRenderPass({
      colorAttachments: [{
        view: colorView,
        loadOp: 'load',
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: depthView,
        depthLoadOp: 'load',
        depthStoreOp: 'store',
      },
    });
    render.setPipeline(this.renderPipeline);
    render.setBindGroup(0, this.renderGroup);
    render.setVertexBuffer(0, this.vertexBuffer);
    render.setIndexBuffer(this.indexBuffer, this.indexFormat);
    render.drawIndexedIndirect(this.indirectBuffer, 0);
    render.end();
  }

  submit(encoder: GPUCommandEncoderLike): void {
    this.assertLive();
    this.device.queue.submit([encoder.finish()]);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const buffer of [
      this.boundsBuffer, this.frustumBuffer, this.visibleBuffer, this.indirectBuffer,
      this.paramsBuffer, this.instanceBuffer, this.cameraBuffer, this.vertexBuffer, this.indexBuffer,
    ]) buffer.destroy();
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('WebGPU vegetation render path has been disposed.');
  }
}
