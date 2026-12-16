/** Minimal structural WebGPU types keep this backend independent of DOM WebGPU typings. */
export interface AetherGPUBuffer {
  destroy(): void;
}
export interface AetherGPUComputePipeline {
  getBindGroupLayout(index: number): unknown;
}
export interface AetherGPUBindGroup {}
export interface AetherGPUCommandEncoder {
  beginComputePass(): {
    setPipeline(pipeline: AetherGPUComputePipeline): void;
    setBindGroup(index: number, bindGroup: AetherGPUBindGroup): void;
    dispatchWorkgroups(x: number, y?: number, z?: number): void;
    end(): void;
  };
  finish(): unknown;
}
export interface AetherGPUDevice {
  queue: {
    submit(commands: unknown[]): void;
    writeBuffer(buffer: AetherGPUBuffer, offset: number, data: ArrayBuffer | ArrayBufferView): void;
  };
  limits?: { maxComputeWorkgroupsPerDimension?: number };
  lost: Promise<{ reason?: string; message?: string }>;
  createShaderModule(descriptor: { code: string; label?: string }): unknown;
  createComputePipeline(descriptor: {
    layout: 'auto';
    compute: { module: unknown; entryPoint: string };
    label?: string;
  }): AetherGPUComputePipeline;
  createCommandEncoder(descriptor?: { label?: string }): AetherGPUCommandEncoder;
  createBindGroup(descriptor: {
    layout: unknown;
    entries: Array<{ binding: number; resource: { buffer: AetherGPUBuffer } }>;
    label?: string;
  }): AetherGPUBindGroup;
  createBuffer(descriptor: {
    size: number;
    usage: number;
    mappedAtCreation?: boolean;
    label?: string;
  }): AetherGPUBuffer;
  destroy(): void;
}
export interface AetherGPUAdapter {
  requestDevice(): Promise<AetherGPUDevice>;
}
export interface AetherGPUProvider {
  requestAdapter(): Promise<AetherGPUAdapter | null>;
}

export const AETHER_GPU_BUFFER_USAGE = {
  COPY_DST: 8,
  UNIFORM: 64,
  VERTEX: 32,
  INDEX: 16,
  STORAGE: 128,
  INDIRECT: 256,
} as const;

export type IndirectDrawKind = 'draw' | 'drawIndexed';

/**
 * Optional WebGPU compute/indirect-draw device.
 * It deliberately does not replace EngineRenderer's WebGL2 path: applications
 * opt in and can keep WebGL2 as a compatibility fallback.
 */
export class WebGPUComputeBackend {
  readonly device: AetherGPUDevice;
  private disposed = false;
  private lost = false;

  private constructor(device: AetherGPUDevice) {
    this.device = device;
    void device.lost.then(() => { this.lost = true; }).catch(() => { this.lost = true; });
  }

  static async create(provider?: AetherGPUProvider): Promise<WebGPUComputeBackend | null> {
    let gpu = provider;
    if (!gpu && typeof navigator !== 'undefined') {
      gpu = (navigator as Navigator & { gpu?: AetherGPUProvider }).gpu;
    }
    if (!gpu || typeof gpu.requestAdapter !== 'function') return null;
    const adapter = await gpu.requestAdapter();
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    return new WebGPUComputeBackend(device);
  }

  get isLost(): boolean {
    return this.lost;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  createComputePipeline(code: string, entryPoint = 'main', label = 'Aether compute pipeline'): AetherGPUComputePipeline {
    this.assertReady();
    if (!code.trim()) throw new TypeError('Compute shader source cannot be empty.');
    if (!entryPoint.trim()) throw new TypeError('Compute entry point cannot be empty.');
    const module = this.device.createShaderModule({ code, label: label + ' shader' });
    return this.device.createComputePipeline({
      layout: 'auto',
      compute: { module, entryPoint },
      label,
    });
  }

  dispatch(
    pipeline: AetherGPUComputePipeline,
    bindGroups: readonly AetherGPUBindGroup[],
    workgroups: readonly [number, number, number] = [1, 1, 1],
  ): void {
    this.assertReady();
    if (workgroups.some(value => !Number.isInteger(value) || value < 1)) {
      throw new RangeError('Compute workgroup dimensions must be positive integers.');
    }
    const limit = this.device.limits?.maxComputeWorkgroupsPerDimension;
    if (limit && workgroups.some(value => value > limit)) {
      throw new RangeError(`Compute workgroup dimensions cannot exceed the device limit of ${limit}.`);
    }
    const encoder = this.device.createCommandEncoder({ label: 'Aether compute dispatch' });
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    bindGroups.forEach((group, index) => pass.setBindGroup(index, group));
    pass.dispatchWorkgroups(workgroups[0], workgroups[1], workgroups[2]);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  createStorageBuffer(data: ArrayBufferView, label = 'Aether storage buffer'): AetherGPUBuffer {
    this.assertReady();
    const byteLength = data.byteLength;
    if (byteLength === 0 || byteLength % 4 !== 0) {
      throw new RangeError('Storage buffer data must be non-empty and four-byte aligned.');
    }
    const buffer = this.device.createBuffer({
      size: byteLength,
      usage: AETHER_GPU_BUFFER_USAGE.STORAGE |
        AETHER_GPU_BUFFER_USAGE.COPY_DST |
        AETHER_GPU_BUFFER_USAGE.VERTEX,
      label,
    });
    this.device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  }

  createUniformBuffer(data: ArrayBufferView, label = 'Aether uniform buffer'): AetherGPUBuffer {
    this.assertReady();
    if (data.byteLength === 0 || data.byteLength % 4 !== 0) {
      throw new RangeError('Uniform buffer data must be non-empty and four-byte aligned.');
    }
    const buffer = this.device.createBuffer({
      size: data.byteLength,
      usage: AETHER_GPU_BUFFER_USAGE.UNIFORM | AETHER_GPU_BUFFER_USAGE.COPY_DST,
      label,
    });
    this.device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  }

  createBindGroup(
    pipeline: AetherGPUComputePipeline,
    buffers: readonly AetherGPUBuffer[],
    label = 'Aether compute bind group',
  ): AetherGPUBindGroup {
    this.assertReady();
    if (buffers.length === 0) throw new RangeError('A compute bind group requires at least one buffer.');
    return this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
      label,
    });
  }

  writeBuffer(buffer: AetherGPUBuffer, offset: number, data: ArrayBufferView): void {
    this.assertReady();
    if (!Number.isInteger(offset) || offset < 0 || offset % 4 !== 0 ||
        data.byteLength === 0 || data.byteLength % 4 !== 0) {
      throw new RangeError('GPU buffer writes require non-empty four-byte aligned data and offset.');
    }
    this.device.queue.writeBuffer(buffer, offset, data);
  }

  createIndirectDrawBuffer(kind: IndirectDrawKind, argumentsData: readonly number[]): AetherGPUBuffer {
    this.assertReady();
    const expected = kind === 'draw' ? 4 : kind === 'drawIndexed' ? 5 : 0;
    const validArguments = kind === 'drawIndexed'
      ? argumentsData.every((value, index) => Number.isSafeInteger(value) &&
          (index === 3 ? value >= -0x80000000 && value <= 0x7fffffff : value >= 0 && value <= 0xffffffff))
      : argumentsData.every(value => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff);
    if (!expected || argumentsData.length !== expected || !validArguments) {
      throw new RangeError(`Indirect ${kind} arguments must contain ${expected || 'valid'} unsigned 32-bit integers.`);
    }
    const data = new Uint32Array(argumentsData);
    const buffer = this.device.createBuffer({
      size: data.byteLength,
      usage: AETHER_GPU_BUFFER_USAGE.INDIRECT |
        AETHER_GPU_BUFFER_USAGE.STORAGE |
        AETHER_GPU_BUFFER_USAGE.COPY_DST,
      label: `Aether ${kind} indirect draw arguments`,
    });
    this.device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.device.destroy();
  }

  private assertReady(): void {
    if (this.disposed) throw new Error('WebGPU backend has been disposed.');
    if (this.lost) throw new Error('WebGPU device is lost.');
  }
}
