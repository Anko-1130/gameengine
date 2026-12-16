import { describe, expect, it } from 'vitest';
import { buildVegetationCompactionWGSL } from './WebGPUVegetationCompaction';

describe('WebGPU vegetation compaction shader', () => {
  it('performs frustum sphere rejection and atomically compacts visible ids', () => {
    const shader = buildVegetationCompactionWGSL();
    expect(shader).toContain('@compute @workgroup_size(128)');
    expect(shader).toContain('atomicAdd(&drawArgs.instanceCount, 1u)');
    expect(shader).toContain('visibleIndices[compactedIndex] = instanceIndex');
    expect(shader).toContain('drawArgs.instanceCount');
  });

  it('writes the native indexed-indirect argument ABI', () => {
    const shader = buildVegetationCompactionWGSL();
    expect(shader).toContain('indexCount: u32');
    expect(shader).toContain('instanceCount: atomic<u32>');
    expect(shader).toContain('firstIndex: u32');
    expect(shader).toContain('baseVertex: i32');
    expect(shader).toContain('firstInstance: u32');
  });
});
