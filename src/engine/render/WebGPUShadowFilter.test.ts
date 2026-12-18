import { describe, expect, it } from 'vitest';
import {
  computePCSSPenumbraRadius,
  PCSS_BLOCKER_OFFSETS,
  PCSS_FILTER_OFFSETS,
  PCSS_MAX_PENUMBRA_RADIUS,
  PCSS_MIN_PENUMBRA_RADIUS,
} from './WebGPUShadowFilter';

describe('WebGPU PCSS shadow filter', () => {
  it('uses blocker distance to derive a contact-hardening penumbra', () => {
    expect(computePCSSPenumbraRadius(0.8, 0.4, 1)).toBeCloseTo(2.5);
    expect(computePCSSPenumbraRadius(0.9, 0.1, 4)).toBe(PCSS_MAX_PENUMBRA_RADIUS);
  });

  it('keeps the filter stable when there is no valid blocker', () => {
    expect(computePCSSPenumbraRadius(0.4, 0.5, 1)).toBe(PCSS_MIN_PENUMBRA_RADIUS);
    expect(computePCSSPenumbraRadius(0.8, 0, 1)).toBe(PCSS_MIN_PENUMBRA_RADIUS);
    expect(computePCSSPenumbraRadius(Number.NaN, 0.2, 1)).toBe(PCSS_MIN_PENUMBRA_RADIUS);
  });

  it('uses finite, bounded blocker-search and filter kernels', () => {
    expect(PCSS_BLOCKER_OFFSETS).toHaveLength(8);
    expect(PCSS_FILTER_OFFSETS).toHaveLength(12);
    for (const [x, y] of [...PCSS_BLOCKER_OFFSETS, ...PCSS_FILTER_OFFSETS]) {
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      expect(Math.hypot(x, y)).toBeLessThanOrEqual(1.05);
    }
  });
});
