import { describe, expect, it } from 'vitest';
import { AtmosphereScatteringLut } from './AtmosphereScatteringLut';

describe('AtmosphereScatteringLut', () => {
  it('builds a packed 3D angular/altitude scattering atlas', () => {
    const lut = new AtmosphereScatteringLut({
      width: 16, height: 8, sunSlices: 4, viewSteps: 8, sunSteps: 8,
    });
    try {
      const data = lut.texture.image.data as Float32Array;
      expect(lut.texture.image.width).toBe(16);
      expect(lut.texture.image.height).toBe(32);
      expect(data).toHaveLength(16 * 8 * 4 * 4);
      for (let i = 0; i < data.length; i++) expect(Number.isFinite(data[i])).toBe(true);
      expect(data.some(value => value > 0)).toBe(true);
    } finally {
      lut.dispose();
    }
  });

  it('uses higher default angular and integration resolution', () => {
    const lut = new AtmosphereScatteringLut();
    try {
      expect(lut.width).toBe(96);
      expect(lut.height).toBe(32);
      expect(lut.sunSlices).toBe(16);
    } finally {
      lut.dispose();
    }
  });

  it('rejects invalid angular dimensions and integration budgets', () => {
    expect(() => new AtmosphereScatteringLut({ sunSlices: 2 })).toThrow(RangeError);
    expect(() => new AtmosphereScatteringLut({ viewSteps: 4 })).toThrow(RangeError);
  });

  it('disposes idempotently', () => {
    const lut = new AtmosphereScatteringLut({
      width: 16, height: 8, sunSlices: 4, viewSteps: 8, sunSteps: 8,
    });
    expect(() => { lut.dispose(); lut.dispose(); }).not.toThrow();
  });
});
