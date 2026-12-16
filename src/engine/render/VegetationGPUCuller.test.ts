import { describe, expect, it, vi } from 'vitest';
import { VegetationGPUCuller } from './VegetationGPUCuller';
import { WebGPUComputeBackend, type AetherGPUAdapter, type AetherGPUDevice } from './WebGPUComputeBackend';

function createBackend() {
  const lost = new Promise<{ reason?: string; message?: string }>(() => {});
  const buffers: Array<{ destroy: ReturnType<typeof vi.fn> }> = [];
  const pipeline = { getBindGroupLayout: vi.fn(() => ({ layout: true })) };
  const pass = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    dispatchWorkgroups: vi.fn(),
    end: vi.fn(),
  };
  const encoder = { beginComputePass: vi.fn(() => pass), finish: vi.fn(() => ({})) };
  const device = {
    queue: { submit: vi.fn(), writeBuffer: vi.fn() },
    limits: { maxComputeWorkgroupsPerDimension: 64 },
    lost,
    createShaderModule: vi.fn(() => ({})),
    createComputePipeline: vi.fn(() => pipeline),
    createCommandEncoder: vi.fn(() => encoder),
    createBindGroup: vi.fn(() => ({})),
    createBuffer: vi.fn(() => {
      const buffer = { destroy: vi.fn() };
      buffers.push(buffer);
      return buffer;
    }),
    destroy: vi.fn(),
  } as unknown as AetherGPUDevice;
  const adapter: AetherGPUAdapter = { requestDevice: async () => device };
  const provider = { requestAdapter: async () => adapter };
  return { backendPromise: WebGPUComputeBackend.create(provider), device, pass, buffers };
}

const planes = new Float32Array([
  1, 0, 0, 10, -1, 0, 0, 10,
  0, 1, 0, 10, 0, -1, 0, 10,
  0, 0, 1, 10, 0, 0, -1, 10,
]);

describe('VegetationGPUCuller', () => {
  it('creates storage, uniform and indirect buffers then dispatches compute culling', async () => {
    const mock = createBackend();
    const backend = await mock.backendPromise;
    const culler = VegetationGPUCuller.create(backend!, {
      spheres: new Float32Array([0, 0, 0, 1, 4, 0, 0, 1]),
      frustumPlanes: planes,
      indexCount: 36,
    });
    culler.cull();
    expect(mock.pass.dispatchWorkgroups).toHaveBeenCalledWith(1, 1, 1);
    expect(mock.device.queue.submit).toHaveBeenCalledTimes(1);
    culler.updateFrustumPlanes(planes);
    expect(mock.device.queue.writeBuffer).toHaveBeenCalled();
    culler.dispose();
    expect(mock.buffers.every(buffer => buffer.destroy.mock.calls.length === 1)).toBe(true);
    backend!.dispose();
  });

  it('rejects invalid bounds, frustum planes, and index counts', async () => {
    const mock = createBackend();
    const backend = await mock.backendPromise;
    expect(() => VegetationGPUCuller.create(backend!, {
      spheres: new Float32Array([0, 0, 0, 0]),
      frustumPlanes: planes,
      indexCount: 36,
    })).toThrow(RangeError);
    expect(() => VegetationGPUCuller.create(backend!, {
      spheres: new Float32Array([0, 0, 0, 1]),
      frustumPlanes: new Float32Array(24),
      indexCount: 36,
    })).toThrow(RangeError);
    expect(() => VegetationGPUCuller.create(backend!, {
      spheres: new Float32Array([0, 0, 0, 1]),
      frustumPlanes: planes,
      indexCount: 0,
    })).toThrow(RangeError);
    backend!.dispose();
  });

  it('rejects culling after disposal', async () => {
    const mock = createBackend();
    const backend = await mock.backendPromise;
    const culler = VegetationGPUCuller.create(backend!, {
      spheres: new Float32Array([0, 0, 0, 1]),
      frustumPlanes: planes,
      indexCount: 6,
    });
    culler.dispose();
    expect(() => culler.cull()).toThrow(/disposed/);
    backend!.dispose();
  });
});
