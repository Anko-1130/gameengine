import { describe, expect, it, vi } from 'vitest';
import {
  AETHER_GPU_BUFFER_USAGE,
  WebGPUComputeBackend,
  type AetherGPUAdapter,
  type AetherGPUCommandEncoder,
  type AetherGPUDevice,
  type AetherGPUProvider,
} from './WebGPUComputeBackend';

function createMockDevice() {
  let resolveLost!: (value: { reason?: string; message?: string }) => void;
  const lost = new Promise<{ reason?: string; message?: string }>(resolve => { resolveLost = resolve; });
  const pass = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    dispatchWorkgroups: vi.fn(),
    end: vi.fn(),
  };
  const encoder = {
    beginComputePass: vi.fn(() => pass),
    finish: vi.fn(() => ({ command: true })),
  };
  const buffer = { destroy: vi.fn() };
  const device = {
    queue: { submit: vi.fn(), writeBuffer: vi.fn() },
    limits: { maxComputeWorkgroupsPerDimension: 64 },
    lost,
    createShaderModule: vi.fn(() => ({ shader: true })),
    createComputePipeline: vi.fn(() => ({ pipeline: true })),
    createCommandEncoder: vi.fn(() => encoder),
    createBuffer: vi.fn(() => buffer),
    destroy: vi.fn(),
  } as unknown as AetherGPUDevice;
  return { device, pass, encoder, buffer, resolveLost };
}

describe('WebGPUComputeBackend', () => {
  it('returns null when WebGPU is unavailable or no adapter exists', async () => {
    expect(await WebGPUComputeBackend.create()).toBeNull();
    const provider: AetherGPUProvider = { requestAdapter: async () => null };
    expect(await WebGPUComputeBackend.create(provider)).toBeNull();
  });

  it('creates pipelines and submits validated compute dispatches', async () => {
    const mock = createMockDevice();
    const adapter: AetherGPUAdapter = { requestDevice: async () => mock.device };
    const backend = await WebGPUComputeBackend.create({ requestAdapter: async () => adapter });
    expect(backend).not.toBeNull();
    const pipeline = backend!.createComputePipeline('@compute @workgroup_size(8) fn main() {}');
    const bindGroup = {} as never;
    backend!.dispatch(pipeline, [bindGroup], [8, 4, 1]);
    expect(mock.pass.dispatchWorkgroups).toHaveBeenCalledWith(8, 4, 1);
    expect(mock.device.queue.submit).toHaveBeenCalledTimes(1);
    expect(() => backend!.dispatch(pipeline, [], [65, 1, 1])).toThrow(RangeError);
    expect(() => backend!.dispatch(pipeline, [], [0, 1, 1])).toThrow(RangeError);
    backend!.dispose();
  });

  it('creates aligned storage and indirect draw buffers with correct usage', async () => {
    const mock = createMockDevice();
    const adapter: AetherGPUAdapter = { requestDevice: async () => mock.device };
    const backend = await WebGPUComputeBackend.create({ requestAdapter: async () => adapter });
    backend!.createStorageBuffer(new Float32Array([1, 2, 3, 4]));
    expect(mock.device.createBuffer).toHaveBeenCalledWith(expect.objectContaining({
      size: 16,
      usage: AETHER_GPU_BUFFER_USAGE.STORAGE | AETHER_GPU_BUFFER_USAGE.COPY_DST | AETHER_GPU_BUFFER_USAGE.VERTEX,
    }));
    backend!.createIndirectDrawBuffer('drawIndexed', [36, 100, 0, -2, 0]);
    expect(mock.device.createBuffer).toHaveBeenLastCalledWith(expect.objectContaining({
      size: 20,
      usage: AETHER_GPU_BUFFER_USAGE.INDIRECT | AETHER_GPU_BUFFER_USAGE.STORAGE | AETHER_GPU_BUFFER_USAGE.COPY_DST,
    }));
    expect(() => backend!.createStorageBuffer(new Uint8Array([1, 2]))).toThrow(RangeError);
    expect(() => backend!.createIndirectDrawBuffer('draw', [1, -1, 0, 0])).toThrow(RangeError);
    backend!.dispose();
  });

  it('rejects use after disposal and marks a lost device', async () => {
    const mock = createMockDevice();
    const adapter: AetherGPUAdapter = { requestDevice: async () => mock.device };
    const backend = await WebGPUComputeBackend.create({ requestAdapter: async () => adapter });
    backend!.dispose();
    expect(backend!.isDisposed).toBe(true);
    expect(() => backend!.createComputePipeline('shader')).toThrow();
    const lostMock = createMockDevice();
    const lostAdapter: AetherGPUAdapter = { requestDevice: async () => lostMock.device };
    const lostBackend = await WebGPUComputeBackend.create({ requestAdapter: async () => lostAdapter });
    lostMock.resolveLost({ reason: 'unknown', message: 'test' });
    await Promise.resolve();
    expect(lostBackend!.isLost).toBe(true);
    expect(() => lostBackend!.createIndirectDrawBuffer('draw', [1, 1, 0, 0])).toThrow(/lost/);
    lostBackend!.dispose();
  });
});
