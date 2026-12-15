import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DeferredLightingPass, MAX_DEFERRED_LIGHTS } from './DeferredLightingPass';
import { DeferredGBuffer } from './DeferredGBuffer';

describe('DeferredLightingPass', () => {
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
    expect(MAX_DEFERRED_LIGHTS).toBe(8);

    pass.dispose();
    gBuffer.dispose();
    expect(cascades).toHaveLength(3);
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
