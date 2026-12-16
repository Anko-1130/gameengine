import { describe, expect, it } from 'vitest';
import { AtmosphereLut } from './AtmosphereLut';

describe('AtmosphereLut', () => {
  it('builds finite transmittance and bounded multiple-scattering data', () => {
    const lut = new AtmosphereLut({ width: 32, height: 16, integrationSteps: 16 });
    try {
      const data = lut.texture.image.data as Float32Array;
      expect(data).toHaveLength(32 * 16 * 4);
      for (let index = 0; index < data.length; index += 4) {
        expect(Number.isFinite(data[index])).toBe(true);
        expect(Number.isFinite(data[index + 1])).toBe(true);
        expect(Number.isFinite(data[index + 2])).toBe(true);
        expect(data[index]).toBeGreaterThanOrEqual(0);
        expect(data[index]).toBeLessThanOrEqual(1);
        expect(data[index + 3]).toBeGreaterThanOrEqual(0);
        expect(data[index + 3]).toBeLessThanOrEqual(0.85);
      }
    } finally {
      lut.dispose();
    }
  });

  it('rejects invalid LUT dimensions and integration budgets', () => {
    expect(() => new AtmosphereLut({ width: 8 })).toThrow(RangeError);
    expect(() => new AtmosphereLut({ height: 256 })).toThrow(RangeError);
    expect(() => new AtmosphereLut({ integrationSteps: 4 })).toThrow(RangeError);
  });

  it('disposes its texture idempotently', () => {
    const lut = new AtmosphereLut({ width: 16, height: 8, integrationSteps: 8 });
    expect(() => { lut.dispose(); lut.dispose(); }).not.toThrow();
  });
});
