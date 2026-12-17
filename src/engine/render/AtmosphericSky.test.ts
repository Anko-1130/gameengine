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
    const instance = new AtmosphericSky();
    sky = instance;
    const shader = instance.mesh.material.fragmentShader;
    expect(shader).toContain('rayleighPhase');
    expect(shader).toContain('miePhase');
    expect(shader).toContain('sunDisk');
    expect(shader).toContain('sampleAtmosphereLut');
    expect(shader).toContain('sampleAtmosphereScattering');
    expect(shader).toContain('precomputedScattering');
    expect(shader).toContain('sampleCloudDensity');
    expect(shader).toContain('cloudTransmittance');
    expect(instance.mesh.material.uniforms.uAtmosphereScatteringLut.value).toBeDefined();
    expect(instance.mesh.material.uniforms.uCloudDensityAtlas.value).toBeDefined();
    expect(instance.mesh.material.uniforms.uAtmosphereLut.value).toBeDefined();
    expect(shader).toContain('#include <tonemapping_fragment>');
    expect(shader).toContain('#include <colorspace_fragment>');
    expect(instance.mesh.frustumCulled).toBe(false);
    expect(instance.mesh.material.depthWrite).toBe(false);
  });

  it('tracks the camera and derives day/night ambient lighting from sun elevation', () => {
    const instance = new AtmosphericSky();
    sky = instance;
    const camera = new THREE.Vector3(12, 4, -7);
    const day = instance.update(camera, new THREE.Vector3(0.1, 1, 0.1));
    expect(instance.mesh.position.toArray()).toEqual(camera.toArray());
    expect(day.daylight).toBe(1);
    const dayIntensity = day.hemisphereIntensity;

    const night = instance.update(camera, new THREE.Vector3(0, -1, 0));
    expect(night.daylight).toBe(0);
    expect(night.hemisphereIntensity).toBeLessThan(dayIntensity);
    expect(instance.mesh.material.uniforms.uSunDirection.value.y).toBeCloseTo(-1);
  });

  it('rejects invalid camera and sun vectors', () => {
    const instance = new AtmosphericSky();
    sky = instance;
    expect(() => instance.update(new THREE.Vector3(), new THREE.Vector3())).toThrow(RangeError);
    expect(() => instance.update(new THREE.Vector3(Number.NaN, 0, 0), new THREE.Vector3(0, 1, 0)))
      .toThrow(RangeError);
  });

  it('rejects an invalid sky radius', () => {
    expect(() => new AtmosphericSky(20)).toThrow(RangeError);
  });
});
