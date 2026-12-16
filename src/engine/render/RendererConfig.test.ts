import { describe, expect, it } from 'vitest';
import { getRenderProfile, RENDER_PROFILES } from './Renderer';

describe('render quality profiles', () => {
  it('provides independent profile values for every supported quality', () => {
    for (const quality of ['mobile', 'balanced', 'high'] as const) {
      const profile = getRenderProfile(quality);
      expect(profile).toEqual(RENDER_PROFILES[quality]);
      expect(profile).not.toBe(RENDER_PROFILES[quality]);
    }
  });

  it('rejects invalid quality values at runtime', () => {
    expect(() => getRenderProfile('ultra' as never)).toThrow(RangeError);
    expect(() => getRenderProfile(undefined as never)).toThrow(RangeError);
  });

  it('keeps the high profile as the highest-resolution quality tier', () => {
    expect(RENDER_PROFILES.high.shadowMapSize).toBeGreaterThan(RENDER_PROFILES.balanced.shadowMapSize);
    expect(RENDER_PROFILES.high.pixelRatioCap).toBeGreaterThanOrEqual(RENDER_PROFILES.balanced.pixelRatioCap);
  });
});
