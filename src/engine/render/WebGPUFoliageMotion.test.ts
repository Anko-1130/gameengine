import { describe, expect, it } from 'vitest';
import { deformFoliageVertexPosition, writePreviousFoliagePositions } from './WebGPUFoliageMotion';

const wind = {
  amplitude: 0.08,
  frequency: 0.14,
  speed: 0.9,
  gust: 0.22,
  baseY: 0,
  topY: 1.5,
};

describe('WebGPUFoliageMotion', () => {
  it('keeps the base anchored and displaces upper vertices deterministically', () => {
    expect(deformFoliageVertexPosition(1, 0, 2, 3, wind)).toEqual([1, 0, 2]);
    const a = deformFoliageVertexPosition(1, 1.5, 2, 3, wind);
    const b = deformFoliageVertexPosition(1, 1.5, 2, 3, wind);
    expect(a).toEqual(b);
    expect(a.some((value, index) => value !== [1, 1.5, 2][index])).toBe(true);
  });

  it('writes one previous-frame vec3 for each source vertex', () => {
    const target = new Float32Array(6);
    writePreviousFoliagePositions(new Float32Array([0, 0, 0, 1, 1, 0]), 3, 2, wind, target);
    expect(target.slice(0, 3)).toEqual(new Float32Array([0, 0, 0]));
    expect(target.slice(3, 6)[1]).toBe(1);
    expect(Number.isFinite(target[3] + target[4] + target[5])).toBe(true);
    expect(() => writePreviousFoliagePositions([0, 1], 3, 0, wind, target)).toThrow(RangeError);
  });

  it('rejects invalid wind parameters', () => {
    expect(() => deformFoliageVertexPosition(0, 1, 0, 0, { ...wind, topY: 0 })).toThrow(RangeError);
    expect(() => deformFoliageVertexPosition(0, 1, 0, Number.NaN, wind)).toThrow(RangeError);
  });
});
