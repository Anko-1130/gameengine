import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AtmosphericSky } from './AtmosphericSky';

describe('AtmosphericSky', () => {
  let sky: AtmosphericSky | undefined;

  afterEach(() => {
    sky?.dispose();
    sky = undefined;
  });

  it('builds a procedural Rayleigh-Mie sky with a finite sun disk', () => {
    sky = new AtmosphericSky();
    const shader = sky.mesh.material.fragmentShader;
    expect(shader).toContain('rayleighPhase');
    expect(shader).toContain('miePhase');
    expect(shader).toContain('sunDisk');
    expect(shader).toContain('#include <tonemapping_fragment>');
    expect(shader).toContain('#include <colorspace_fragment>');
    expect(sky.mesh.frustumCulled).toBe(false);
    expect(sky.mesh.material.depthWrite).toBe(false);
  });

  it('tracks the camera and derives day/night ambient lighting from sun elevation', () => {
    sky = new AtmosphericSky();
    const camera = new THREE.Vector3(12, 4, -7);
    const day = sky.update(camera, new THREE.Vector3(0.1, 1, 0.1));
    expect(sky.mesh.position.toArray()).toEqual(camera.toArray());
    expect(day.daylight).toBe(1);
    const dayIntensity = day.hemisphereIntensity;

    const night = sky.update(camera, new THREE.Vector3(0, -1, 0));
    expect(night.daylight).toBe(0);
    expect(night.hemisphereIntensity).toBeLessThan(dayIntensity);
    expect(sky.mesh.material.uniforms.uSunDirection.value.y).toBeCloseTo(-1);
  });

  it('rejects invalid camera and sun vectors', () => {
    sky = new AtmosphericSky();
    expect(() => sky.update(new THREE.Vector3(), new THREE.Vector3())).toThrow(RangeError);
    expect(() => sky.update(new THREE.Vector3(Number.NaN, 0, 0), new THREE.Vector3(0, 1, 0)))
      .toThrow(RangeError);
  });

  it('rejects an invalid sky radius', () => {
    expect(() => new AtmosphericSky(20)).toThrow(RangeError);
  });
});
