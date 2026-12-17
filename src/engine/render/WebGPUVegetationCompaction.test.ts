import { describe, expect, it } from 'vitest';
import {
  buildVegetationCompactionWGSL,
  WebGPUVegetationCompaction,
  type AetherGPUBuffer,
  type AetherGPUDevice,
} from './WebGPUVegetationCompaction';

describe('WebGPU vegetation compaction shader', () => {
  it('performs frustum sphere rejection and atomically compacts visible ids', () => {
    const shader = buildVegetationCompactionWGSL();
    expect(shader).toContain('@compute @workgroup_size(128)');
    expect(shader).toContain('atomicCompareExchangeWeak');
    expect(shader).toContain('compactedIndex >= parameters.y');
    expect(shader).toContain('visibleIndices[compactedIndex] = instanceIndex');
  });

  it('writes the native indexed-indirect argument ABI', () => {
    const shader = buildVegetationCompactionWGSL();
    expect(shader).toContain('indexCount: u32');
    expect(shader).toContain('instanceCount: atomic<u32>');
    expect(shader).toContain('firstIndex: u32');
    expect(shader).toContain('baseVertex: i32');
    expect(shader).toContain('firstInstance: u32');
  });

  it('uploads bounds, resets the indirect counter and dispatches enough workgroups', () => {
    const writes: Array<{ buffer: AetherGPUBuffer; data: ArrayBufferView }> = [];
    let dispatchCount = 0;
    const buffers: AetherGPUBuffer[] = [];
    const device: AetherGPUDevice = {
      createBuffer: () => {
        const buffer = { destroy: () => undefined };
        buffers.push(buffer);
        return buffer;
      },
      createShaderModule: () => ({}),
      createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: (buffer, _offset, data) => writes.push({ buffer, data }) },
    };
    const compaction = new WebGPUVegetationCompaction(device, 300);
    const encoder = {
      beginComputePass: () => ({
        setPipeline: () => undefined,
        setBindGroup: () => undefined,
        dispatchWorkgroups: (count: number) => { dispatchCount = count; },
        end: () => undefined,
      }),
    };
    const bounds = new Float32Array(300 * 4);
    const planes = new Float32Array(24);
    expect(compaction.encode(encoder, bounds, planes, 36)).toBe(3);
    expect(dispatchCount).toBe(3);
    expect(writes).toHaveLength(4);
    expect(Array.from(writes[2].data as Uint32Array)).toEqual([36, 0, 0, 0, 0]);
    compaction.dispose();
    expect(buffers).toHaveLength(5);
  });

  it('rejects invalid bounds and is idempotently disposable', () => {
    const device: AetherGPUDevice = {
      createBuffer: () => ({ destroy: () => undefined }),
      createShaderModule: () => ({}),
      createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => undefined },
    };
    const compaction = new WebGPUVegetationCompaction(device, 8);
    const encoder = { beginComputePass: () => { throw new Error('must not dispatch'); } };
    expect(() => compaction.encode(encoder, new Float32Array(3), new Float32Array(24), 3)).toThrow(RangeError);
    const invalidBounds = new Float32Array([0, 0, 0, -1]);
    expect(() => compaction.encode(encoder, invalidBounds, new Float32Array(24), 3)).toThrow(RangeError);
    const nonFiniteBounds = new Float32Array([0, 0, Number.NaN, 1]);
    expect(() => compaction.encode(encoder, nonFiniteBounds, new Float32Array(24), 3)).toThrow(RangeError);
    expect(() => compaction.encode(encoder, new Float32Array(4), new Float32Array(24), 0x1_0000_0000)).toThrow(RangeError);
    compaction.dispose();
    compaction.dispose();
    expect(() => compaction.encode(encoder, new Float32Array(0), new Float32Array(24), 3)).toThrow();
  });
});
