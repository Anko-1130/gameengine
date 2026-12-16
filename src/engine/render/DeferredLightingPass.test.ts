import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DeferredLightingPass, DEFERRED_LIGHTING_FRAGMENT_SHADER, MAX_DEFERRED_LIGHTS } from './DeferredLightingPass';
import { DeferredGBuffer } from './DeferredGBuffer';

describe('DeferredLightingPass', () => {
  it('evaluates foliage back-light scattering in the deferred direct-light loop', () => {
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('tFoliageSSSProfile');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('foliageSSSWrap = clamp(emissiveAO.a, 0.0, 1.0)');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('backFaceNdotL = max(dot(-n, lightDirection), 0.0)');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('pow(backFaceNdotL, scatteringPower)');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('foliageSSSProfile.rgb * radiance * transmission');
  });

  it('collects direct lights, hemispheric lighting and diffuse probes', () => {
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 0.2));
    scene.add(new THREE.HemisphereLight(0xffffff, 0x333344, 0.8));

    const cascades = [0, 1, 2].map(index => {
      const light = new THREE.DirectionalLight(0xffffff, 1);
      light.userData.aetherCSMCascade = true;
      light.userData.aetherCascadeIndex = index;
      light.position.set(2, 4, 1);
      light.target.position.set(0, 0, 0);
      scene.add(light, light.target);
      return light;
    });

    const point = new THREE.PointLight(0xffaa77, 12, 20, 2);
    point.position.set(1, 2, 3);
    scene.add(point);

    const spot = new THREE.SpotLight(0xffffff, 8, 18, Math.PI / 5, 0.25, 2);
    spot.position.set(-2, 3, 1);
    scene.add(spot, spot.target);

    const probe = new THREE.LightProbe();
    probe.intensity = 0.75;
    scene.add(probe);

    const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 3000);
    camera.position.set(0, 2, 5);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);

    const gBuffer = new DeferredGBuffer({ supportsDeferredGBuffer: false });
    const pass = new DeferredLightingPass(gBuffer, scene, camera);
    pass.updateLightingState();

    expect(pass.lightCount).toBe(3); // one CSM cascade representative + point + spot
    expect(pass.probeCount).toBe(1);
    expect(pass.localProbeCount).toBe(0);
    expect(pass.shadowCascadeCount).toBe(0);
    expect(MAX_DEFERRED_LIGHTS).toBe(8);

    pass.dispose();
    gBuffer.dispose();
    expect(cascades).toHaveLength(3);
  });

  it('prioritizes high-contribution lights instead of scene traversal order', () => {
    const scene = new THREE.Scene();
    for (let index = 0; index < MAX_DEFERRED_LIGHTS + 1; index++) {
      const light = new THREE.PointLight(0xffffff, 0.1, 0, 2);
      light.position.set(index + 2, 0, 0);
      scene.add(light);
    }
    const strongest = new THREE.PointLight(0xffffff, 100, 0, 2);
    strongest.position.set(1, 0, 0);
    scene.add(strongest);

    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 0, 0);
    camera.updateMatrixWorld(true);
    const pass = new DeferredLightingPass(
      new DeferredGBuffer({ supportsDeferredGBuffer: false }),
      scene,
      camera,
    );
    pass.updateLightingState();

    const material = (pass as unknown as { material: THREE.ShaderMaterial }).material;
    const selected = material.uniforms.uLightPositionType.value as THREE.Vector4[];
    expect(pass.lightCount).toBe(MAX_DEFERRED_LIGHTS);
    expect(selected[0].x).toBeCloseTo(1);

    pass.dispose();
  });

  it('keeps spatial light probes separate from the global irradiance probe', () => {
    const scene = new THREE.Scene();
    const globalProbe = new THREE.LightProbe();
    globalProbe.userData.aetherGlobalIrradiance = true;
    scene.add(globalProbe);

    const localProbe = new THREE.LightProbe();
    localProbe.position.set(3, 0, 0);
    localProbe.userData.aetherProbeRadius = 12;
    scene.add(localProbe);

    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 0, 5);
    camera.updateMatrixWorld(true);
    const pass = new DeferredLightingPass(
      new DeferredGBuffer({ supportsDeferredGBuffer: false }),
      scene,
      camera,
    );

    pass.updateLightingState();
    expect(pass.probeCount).toBe(2);
    expect(pass.localProbeCount).toBe(1);
    pass.dispose();
  });

  it('caps the direct-light list to the shader capacity', () => {
    const scene = new THREE.Scene();
    for (let i = 0; i < MAX_DEFERRED_LIGHTS + 3; i++) {
      const light = new THREE.PointLight(0xffffff, 1);
      light.position.set(i, 1, 0);
      scene.add(light);
    }

    const camera = new THREE.PerspectiveCamera();
    const pass = new DeferredLightingPass(
      new DeferredGBuffer({ supportsDeferredGBuffer: false }),
      scene,
      camera,
    );
    pass.updateLightingState();
    expect(pass.lightCount).toBe(MAX_DEFERRED_LIGHTS);
    pass.dispose();
  });
});


describe('DeferredLightingPass GI volume support', () => {
  it('binds a spatial probe volume and releases the binding when cleared', async () => {
    const { GIProbeVolume } = await import('./GIProbeVolume');
    const volume = new GIProbeVolume({
      bounds: new THREE.Box3(new THREE.Vector3(-2, -1, -2), new THREE.Vector3(2, 2, 2)),
      spacing: 2,
    });
    const pass = new DeferredLightingPass(
      new DeferredGBuffer({ supportsDeferredGBuffer: false }),
      new THREE.Scene(),
      new THREE.PerspectiveCamera(),
    );
    pass.setGIProbeVolume(volume);
    pass.setGIProbeVolume(null);
    pass.dispose();
    volume.dispose();
  });
});
