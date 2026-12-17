import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DeferredSSGIPass } from './DeferredSSGIPass';
import { DeferredGBuffer } from './DeferredGBuffer';

describe('DeferredSSGIPass', () => {
  it('starts at balanced settings and exposes quality controls', () => {
    const pass = new DeferredSSGIPass(
      new DeferredGBuffer({ supportsDeferredGBuffer: false }),
      new THREE.PerspectiveCamera(),
    );
    expect(pass.rayCount).toBe(4);
    expect(pass.stepCount).toBe(8);
    expect(pass.currentIntensity).toBe(0.16);
    expect(pass.currentBounceCount).toBe(2);
    expect(pass.currentBounceEnergy).toBe(0.35);
    expect(pass.currentHistoryWeight).toBe(0.88);
    expect(pass.hasValidHistory).toBe(false);

    pass.setQuality('high');
    expect(pass.rayCount).toBe(8);
    expect(pass.stepCount).toBe(16);
    expect(pass.currentIntensity).toBe(0.22);
    expect(pass.currentBounceCount).toBe(2);
    expect(pass.currentBounceEnergy).toBe(0.55);
    expect(pass.currentHistoryWeight).toBe(0.93);

    pass.setQuality('mobile');
    expect(pass.rayCount).toBe(2);
    expect(pass.stepCount).toBe(5);
    expect(pass.currentBounceCount).toBe(1);
    expect(pass.currentBounceEnergy).toBe(0);
    expect(pass.currentHistoryWeight).toBe(0.76);
    pass.dispose();
  });

  it('applies adaptive sample counts without a fixed quality-profile reset', () => {
    const pass = new DeferredSSGIPass(
      new DeferredGBuffer({ supportsDeferredGBuffer: false }),
      new THREE.PerspectiveCamera(),
    );
    pass.setBudgetQuality(6, 12, 0.81);
    expect(pass.rayCount).toBe(6);
    expect(pass.stepCount).toBe(12);
    expect(pass.currentHistoryWeight).toBe(0.81);
    expect(() => pass.setBudgetQuality(1, 12, 0.8)).toThrow(RangeError);
    expect(() => pass.setBudgetQuality(4, 17, 0.8)).toThrow(RangeError);
    expect(() => pass.setBudgetQuality(4, 8, 1)).toThrow(RangeError);
    pass.dispose();
  });

  it('clamps intensity and temporal history weight', () => {
    const pass = new DeferredSSGIPass(
      new DeferredGBuffer({ supportsDeferredGBuffer: false }),
      new THREE.PerspectiveCamera(),
    );
    pass.setIntensity(5);
    expect(pass.currentIntensity).toBe(0.5);
    pass.setIntensity(-1);
    expect(pass.currentIntensity).toBe(0);
    pass.setHistoryWeight(2);
    expect(pass.currentHistoryWeight).toBe(0.97);
    pass.setHistoryWeight(-1);
    expect(pass.currentHistoryWeight).toBe(0);
    expect(() => pass.setBounceSettings(0, 0.5)).toThrow(RangeError);
    expect(() => pass.setBounceSettings(3, 0.5)).toThrow(RangeError);
    expect(() => pass.setBounceSettings(2, Number.NaN)).toThrow(RangeError);
    expect(() => pass.setBounceSettings(2, 0.8)).toThrow(RangeError);
    pass.setBounceSettings(1, 0.7);
    expect(pass.currentBounceCount).toBe(1);
    expect(pass.currentBounceEnergy).toBe(0);
    expect(() => pass.setIntensity(Number.NaN)).toThrow(RangeError);
    expect(() => pass.setHistoryWeight(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => pass.setQuality('ultra' as never)).toThrow(RangeError);
    expect(() => pass.setSize(Number.NaN, 1080)).toThrow(RangeError);
    expect(() => pass.setSize(1920, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => pass.setSize(-1, 1080)).toThrow(RangeError);
    expect(() => pass.setSize(0, 0)).not.toThrow();
    pass.invalidateHistory();
    expect(pass.hasValidHistory).toBe(false);
    pass.dispose();
    pass.dispose();
  });
});
