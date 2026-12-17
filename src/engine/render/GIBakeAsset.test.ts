import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { GIProbeVolume } from './GIProbeVolume';
import { applyGIBakeAsset, createGIBakeAsset } from './GIBakeAsset';

const bounds = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(2, 2, 2));

function completeVolume(): GIProbeVolume {
  const volume = new GIProbeVolume({ bounds, spacing: 2 });
  for (let index = 0; index < volume.probeCount; index++) {
    const probe = new THREE.LightProbe();
    probe.sh.coefficients[0].set(index + 0.25, 0.5, 0.75);
    volume.setProbe(index, probe, {
      visibility: 0.8,
      bentNormal: new THREE.Vector3(0, 1, 0),
      bentNormalStrength: 0.5,
    });
  }
  return volume;
}

describe('GIBakeAsset', () => {
  it('round-trips a complete probe volume without losing SH or occlusion', () => {
    const source = completeVolume();
    const target = new GIProbeVolume({ bounds, spacing: 2 });
    const asset = createGIBakeAsset(source);
    applyGIBakeAsset(target, asset);
    expect(target.isComplete).toBe(true);
    expect(Array.from(target.shTexture.image.data as Float32Array))
      .toEqual(Array.from(source.shTexture.image.data as Float32Array));
    expect(Array.from(target.occlusionTexture.image.data as Float32Array))
      .toEqual(Array.from(source.occlusionTexture.image.data as Float32Array));
    source.dispose();
    target.dispose();
  });

  it('requires a recapture after any captured probe is invalidated', () => {
    const volume = completeVolume();
    expect(volume.isComplete).toBe(true);
    expect(createGIBakeAsset(volume).version).toBe(1);
    expect(volume.clearProbe(0)).toBe(true);
    expect(volume.isComplete).toBe(false);
    expect(() => createGIBakeAsset(volume)).toThrow(/every probe/);
    const restored = new GIProbeVolume({ bounds, spacing: 2 });
    for (let index = 0; index < restored.probeCount; index++) {
      const probe = new THREE.LightProbe();
      restored.setProbe(index, probe);
    }
    expect(restored.clearProbe(restored.probeCount - 1)).toBe(true);
    restored.dispose();
    volume.dispose();
  });

  it('rejects incomplete, incompatible, and corrupted bake assets', () => {
    const incomplete = new GIProbeVolume({ bounds, spacing: 2 });
    expect(() => createGIBakeAsset(incomplete)).toThrow();
    const source = completeVolume();
    const asset = createGIBakeAsset(source);
    const wrongGrid = new GIProbeVolume({ bounds, spacing: 1 });
    expect(() => applyGIBakeAsset(wrongGrid, asset)).toThrow(RangeError);
    const corrupted = { ...asset, sh: [...asset.sh] };
    corrupted.sh[0] += 1;
    const target = new GIProbeVolume({ bounds, spacing: 2 });
    expect(() => applyGIBakeAsset(target, corrupted)).toThrow(/checksum/);
    incomplete.dispose();
    source.dispose();
    wrongGrid.dispose();
    target.dispose();
  });

  it('rejects unsupported versions and invalid values before restoring', () => {
    const source = completeVolume();
    const asset = createGIBakeAsset(source);
    const target = new GIProbeVolume({ bounds, spacing: 2 });
    const unsupportedVersion = { ...asset, version: 99 } as unknown as typeof asset;
    expect(() => applyGIBakeAsset(target, unsupportedVersion)).toThrow(TypeError);
    const invalid = { ...asset, occlusion: [...asset.occlusion] };
    invalid.occlusion[3] = 4;
    expect(() => applyGIBakeAsset(target, invalid)).toThrow(RangeError);
    expect(target.readyProbeCount).toBe(0);
    source.dispose();
    target.dispose();
  });
});
