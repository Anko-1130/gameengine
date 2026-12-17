import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DEFERRED_LIGHTING_FRAGMENT_SHADER, reflectionProbeInfluenceAtPosition } from './DeferredLightingPass';

describe('reflectionProbeInfluenceAtPosition', () => {
  it('weights sphere probes smoothly by distance', () => {
    const center = new THREE.Vector3();
    expect(reflectionProbeInfluenceAtPosition(new THREE.Vector3(), center, 10)).toBeCloseTo(1);
    expect(reflectionProbeInfluenceAtPosition(new THREE.Vector3(10, 0, 0), center, 10)).toBe(0);
    expect(reflectionProbeInfluenceAtPosition(new THREE.Vector3(4, 0, 0), center, 10)).toBeGreaterThan(0);
  });

  it('uses box influence extents for indoor probe selection', () => {
    const center = new THREE.Vector3();
    const extents = new THREE.Vector3(4, 2, 3);
    expect(reflectionProbeInfluenceAtPosition(new THREE.Vector3(0, 0, 0), center, 20, extents))
      .toBeCloseTo(1);
    expect(reflectionProbeInfluenceAtPosition(new THREE.Vector3(4, 0, 0), center, 20, extents))
      .toBe(0);
    expect(() => reflectionProbeInfluenceAtPosition(center, center, 20, new THREE.Vector3(1, 0, 1)))
      .toThrow(RangeError);
  });

  it('preserves probe coverage after normalizing overlapping reflection weights', () => {
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('float reflectionCoverage = clamp(reflectionWeight, 0.0, 1.0)');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('(1.0 - roughness * 0.55) * reflectionCoverage');
  });

  it('samples GGX-prefiltered PMREM mip levels from perceptual roughness', () => {
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('uReflectionProbeMaxLod[2]');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('perceptualRoughness * (2.0 - perceptualRoughness)');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('textureCubeLodEXT(uReflectionProbe0');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('textureCubeLodEXT(uReflectionProbe1');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).not.toContain('float spread = roughness * roughness * 0.24');
  });

  it('rejects invalid radii and non-finite positions', () => {
    expect(() => reflectionProbeInfluenceAtPosition(new THREE.Vector3(), new THREE.Vector3(), 0))
      .toThrow(RangeError);
    expect(() => reflectionProbeInfluenceAtPosition(
      new THREE.Vector3(Number.NaN, 0, 0), new THREE.Vector3(), 1,
    )).toThrow(RangeError);
  });
});
