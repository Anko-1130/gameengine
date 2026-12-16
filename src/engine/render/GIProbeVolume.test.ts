import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { GIProbeVolume } from './GIProbeVolume';

describe('GIProbeVolume', () => {
  const bounds = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(4, 2, 4));

  it('automatically places a regular probe grid and computes trilinear weights', () => {
    const volume = new GIProbeVolume({ bounds, spacing: 2 });
    expect(volume.resolution.toArray()).toEqual([3, 2, 3]);
    expect(volume.probeCount).toBe(18);
    expect(volume.getProbePosition(0).toArray()).toEqual([0, 0, 0]);
    expect(volume.getProbePosition(17).toArray()).toEqual([4, 2, 4]);
    const weights = volume.getInterpolationWeights(new THREE.Vector3(1, 1, 1));
    expect(weights).toHaveLength(8);
    expect(weights.reduce((sum, item) => sum + item.weight, 0)).toBeCloseTo(1);
    expect(volume.getInterpolationWeights(new THREE.Vector3(8, 1, 1))).toHaveLength(0);
    volume.dispose();
  });

  it('stores SH and per-probe occlusion information', () => {
    const volume = new GIProbeVolume({ bounds, spacing: 4 });
    const probe = new THREE.LightProbe();
    probe.intensity = 1.5;
    probe.sh.coefficients[0].set(0.2, 0.3, 0.4);
    volume.setProbe(0, probe, {
      visibility: 0.65,
      bentNormal: new THREE.Vector3(0, 1, 0),
    });
    expect(volume.readyProbeCount).toBe(1);
    expect(volume.hasProbe(0)).toBe(true);
    const sh = volume.shTexture.image.data as Float32Array;
    expect(sh[0]).toBeCloseTo(0.3);
    const occlusion = volume.occlusionTexture.image.data as Float32Array;
    expect(occlusion[3]).toBeCloseTo(0.65);
    expect(occlusion[7]).toBe(1);
    expect(occlusion[15]).toBe(0);
    expect(() => volume.setProbeOcclusion(0, { visibility: 2 })).toThrow(RangeError);
    volume.dispose();
    expect(volume.isDisposed).toBe(true);
    expect(() => volume.getInterpolationWeights(new THREE.Vector3(1, 1, 1))).toThrow();
  });

  it('rejects volumes which exceed the explicit allocation budget', () => {
    expect(() => new GIProbeVolume({
      bounds: new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 100, 100)),
      spacing: 1,
      maxProbes: 64,
    })).toThrow(RangeError);
  });
});
