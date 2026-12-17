import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DeferredLightingPass, DEFERRED_LIGHTING_FRAGMENT_SHADER } from './DeferredLightingPass';

describe('deferred spot light shadows', () => {
  it('binds available spot shadow maps to the matching local light slot', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const spot = new THREE.SpotLight(0xffffff, 4, 30, Math.PI / 5, 0.2, 2);
    spot.castShadow = true;
    spot.shadow.mapSize.set(64, 64);
    spot.shadow.map = new THREE.WebGLRenderTarget(64, 64, {
      depthTexture: new THREE.DepthTexture(64, 64),
    });
    spot.shadow.map.depthTexture!.compareFunction = THREE.LessEqualCompare;
    scene.add(spot);
    scene.add(spot.target);
    scene.updateMatrixWorld(true);

    const pass = new DeferredLightingPass({} as never, scene, camera);
    pass.updateLightingState();
    expect(pass.lightCount).toBe(1);
    expect(pass.spotShadowCount).toBe(1);
    pass.dispose();
    spot.shadow.map.dispose();
  });

  it('keeps unshadowed spot lights valid and includes distance-scaled penumbra sampling', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const spot = new THREE.SpotLight();
    scene.add(spot);
    scene.add(spot.target);
    const pass = new DeferredLightingPass({} as never, scene, camera);
    pass.updateLightingState();
    expect(pass.lightCount).toBe(1);
    expect(pass.spotShadowCount).toBe(0);
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('sampleSpotShadow');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('filterRadius');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('findSpotBlockerDepth');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('averageBlockerDepth');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('iteration < 8');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('uCloudShadowMap');
    expect(DEFERRED_LIGHTING_FRAGMENT_SHADER).toContain('cloudShadowUv');
    pass.dispose();
  });
});
