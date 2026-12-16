import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  DEFAULT_VOLUMETRIC_FOG_SETTINGS,
  validateVolumetricFogSettings,
} from './VolumetricFogPass';

describe('volumetric fog settings', () => {
  it('provides normalized independent defaults', () => {
    const settings = validateVolumetricFogSettings(DEFAULT_VOLUMETRIC_FOG_SETTINGS);
    expect(settings.lightDirection.length()).toBeCloseTo(1);
    expect(settings.lightDirection).not.toBe(DEFAULT_VOLUMETRIC_FOG_SETTINGS.lightDirection);
  });

  it('clones and normalizes a custom light direction', () => {
    const direction = new THREE.Vector3(0, 5, 0);
    const settings = validateVolumetricFogSettings({
      ...DEFAULT_VOLUMETRIC_FOG_SETTINGS,
      lightDirection: direction,
    });
    expect(settings.lightDirection.toArray()).toEqual([0, 1, 0]);
    expect(direction.toArray()).toEqual([0, 5, 0]);
  });

  it('rejects invalid density, distance, anisotropy, and sample counts', () => {
    expect(() => validateVolumetricFogSettings({
      ...DEFAULT_VOLUMETRIC_FOG_SETTINGS, density: -1,
    })).toThrow(RangeError);
    expect(() => validateVolumetricFogSettings({
      ...DEFAULT_VOLUMETRIC_FOG_SETTINGS, maxDistance: 0,
    })).toThrow(RangeError);
    expect(() => validateVolumetricFogSettings({
      ...DEFAULT_VOLUMETRIC_FOG_SETTINGS, anisotropy: 1,
    })).toThrow(RangeError);
    expect(() => validateVolumetricFogSettings({
      ...DEFAULT_VOLUMETRIC_FOG_SETTINGS, samples: 7,
    })).toThrow(RangeError);
  });
});
