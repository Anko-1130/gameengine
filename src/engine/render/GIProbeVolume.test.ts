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

  it('invalidates only probes whose capture regions overlap dynamic bounds', () => {
    const volume = new GIProbeVolume({ bounds, spacing: 2, captureRadius: 1.25 });
    for (let index = 0; index < volume.probeCount; index++) {
      const probe = new THREE.LightProbe();
      probe.sh.coefficients[0].set(1, 0.5, 0.25);
      volume.setProbe(index, probe, { visibility: 0.4, bentNormal: new THREE.Vector3(1, 0, 0) });
    }
    expect(volume.isComplete).toBe(true);
    const initialRevision = volume.getProbeRevision(0);
    const cleared = volume.clearProbes(new THREE.Box3(
      new THREE.Vector3(-0.1, -0.1, -0.1),
      new THREE.Vector3(0.1, 0.1, 0.1),
    ));
    expect(cleared).toBeGreaterThan(0);
    expect(volume.getProbeRevision(0)).toBeGreaterThan(initialRevision);
    expect(volume.readyProbeCount).toBe(volume.probeCount - cleared);
    const firstProbe = volume.probePositions.findIndex(position => position.toArray().every(value => value === 0));
    expect(volume.hasProbe(firstProbe)).toBe(false);
    const sh = volume.shTexture.image.data as Float32Array;
    expect(Array.from(sh.slice(firstProbe * 36, (firstProbe + 1) * 36)).every(value => value === 0)).toBe(true);
    const occlusion = volume.occlusionTexture.image.data as Float32Array;
    expect(occlusion[firstProbe * 8 + 7]).toBe(0);
    expect(occlusion[firstProbe * 8 + 3]).toBe(1);
    expect(volume.clearProbe(firstProbe)).toBe(false);
    expect(() => volume.clearProbes(new THREE.Box3())).toThrow(RangeError);
    volume.dispose();
  });

  it('clears the full volume in one logical operation and remains safe when repeated', () => {
    const volume = new GIProbeVolume({ bounds, spacing: 2 });
    for (let index = 0; index < volume.probeCount; index++) {
      volume.setProbe(index, new THREE.LightProbe(), { visibility: 0.35 });
    }
    expect(volume.clearAllProbes()).toBe(volume.probeCount);
    expect(volume.readyProbeCount).toBe(0);
    expect(volume.clearAllProbes()).toBe(0);
    const visibility = volume.occlusionTexture.image.data as Float32Array;
    for (let index = 0; index < volume.probeCount; index++) {
      expect(visibility[index * 8 + 3]).toBe(1);
      expect(visibility[index * 8 + 7]).toBe(0);
    }
    volume.dispose();
  });

  it('estimates visibility and bent normals from surrounding geometry', () => {
    const volume = new GIProbeVolume({ bounds, spacing: 4, captureRadius: 3 });
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 6, 6),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
    );
    wall.position.set(0.6, 1, 0);
    wall.updateMatrixWorld(true);

    const occlusion = volume.estimateOcclusion(
      new THREE.Vector3(0, 1, 0),
      [wall],
    );
    expect(occlusion.visibility).toBeLessThan(1);
    expect(occlusion.visibility).toBeGreaterThan(0);
    expect(occlusion.bentNormal?.x).toBeLessThan(0);
    expect(occlusion.bentNormalStrength).toBeGreaterThan(0);

    const open = volume.estimateOcclusion(new THREE.Vector3(0, 1, 0), []);
    expect(open.visibility).toBe(1);
    expect(open.bentNormal?.toArray()).toEqual([0, 1, 0]);
    expect(open.bentNormalStrength).toBe(0);
    expect(() => volume.estimateOcclusion(new THREE.Vector3(), [wall], 0)).toThrow(RangeError);
    wall.geometry.dispose();
    (wall.material as THREE.Material).dispose();
    volume.dispose();
  });

  it('treats a nearby wall as blocked rather than fractionally visible', () => {
    const volume = new GIProbeVolume({ bounds, spacing: 4, captureRadius: 3, occlusionSamples: 64 });
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 200, 200),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
    );
    wall.position.set(0.5, 0, 0);
    wall.updateMatrixWorld(true);

    const occlusion = volume.estimateOcclusion(new THREE.Vector3(0, 0, 0), [wall], 3);
    expect(occlusion.visibility).toBeLessThan(0.7);
    expect(occlusion.bentNormal?.x).toBeLessThan(-0.6);

    wall.geometry.dispose();
    (wall.material as THREE.Material).dispose();
    volume.dispose();
  });

  it('detects back-face wall occlusion and restores material sidedness', () => {
    const volume = new GIProbeVolume({ bounds, spacing: 4, captureRadius: 3, occlusionSamples: 64 });
    const wallMaterial = new THREE.MeshBasicMaterial({ side: THREE.FrontSide });
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), wallMaterial);
    wall.rotation.y = Math.PI / 2;
    wall.position.x = 0.5;
    wall.updateMatrixWorld(true);

    const occlusion = volume.estimateOcclusion(new THREE.Vector3(), [wall], 3);
    expect(occlusion.visibility).toBeLessThan(0.7);
    expect(occlusion.bentNormal?.x).toBeLessThan(-0.6);
    expect(wallMaterial.side).toBe(THREE.FrontSide);

    wall.geometry.dispose();
    wallMaterial.dispose();
    volume.dispose();
  });

  it('rejects non-finite probe data without marking a probe ready', () => {
    const volume = new GIProbeVolume({ bounds, spacing: 4 });
    const probe = new THREE.LightProbe();
    probe.sh.coefficients[3].x = Number.NaN;
    expect(() => volume.setProbe(0, probe)).toThrow(RangeError);
    expect(volume.readyProbeCount).toBe(0);

    probe.sh.coefficients[3].x = 0;
    probe.intensity = Number.POSITIVE_INFINITY;
    expect(() => volume.setProbe(0, probe)).toThrow(RangeError);
    expect(volume.readyProbeCount).toBe(0);

    probe.intensity = 1;
    expect(() => volume.setProbe(0, probe, { visibility: 2 })).toThrow(RangeError);
    expect(volume.readyProbeCount).toBe(0);
    volume.dispose();
  });

  it('uses configurable uniform-sphere visibility sampling for probe quality', () => {
    const standard = new GIProbeVolume({ bounds, spacing: 4 });
    const fast = new GIProbeVolume({ bounds, spacing: 4, occlusionSamples: 14 });
    const ultra = new GIProbeVolume({ bounds, spacing: 4, occlusionSamples: 64 });
    expect(standard.occlusionSampleCount).toBe(42);
    expect(fast.occlusionSampleCount).toBe(14);
    expect(ultra.occlusionSampleCount).toBe(64);
    expect(() => new GIProbeVolume({
      bounds, spacing: 4, occlusionSamples: 20 as never,
    })).toThrow(RangeError);
    standard.dispose();
    fast.dispose();
    ultra.dispose();
  });

  it('rejects volumes which exceed the explicit allocation budget', () => {
    expect(() => new GIProbeVolume({
      bounds: new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 100, 100)),
      spacing: 1,
      maxProbes: 64,
    })).toThrow(RangeError);
  });
});
