import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { configureWebGPUSpotLightShadow, PCSSShadowFilter } from './WebGPUShadowFilters';

describe('WebGPUShadowFilters', () => {
  it('configures cast-shadow spotlights with bounded PCSS parameters', () => {
    const light = new THREE.SpotLight(0xffffff, 5, 24, Math.PI / 5);
    light.castShadow = true;
    expect(configureWebGPUSpotLightShadow(light)).toBe(true);
    expect(light.shadow.mapSize.toArray()).toEqual([1024, 1024]);
    expect(light.shadow.camera.near).toBe(0.05);
    expect(light.shadow.camera.far).toBe(24);
    expect(light.shadow.bias).toBeLessThan(0);
    expect((light.shadow as THREE.SpotLight['shadow'] & { filterNode?: unknown }).filterNode)
      .toBe(PCSSShadowFilter);
  });

  it('does not allocate or alter shadows for non-shadow-casting spotlights', () => {
    const light = new THREE.SpotLight();
    light.castShadow = false;
    const mapSize = light.shadow.mapSize.clone();
    expect(configureWebGPUSpotLightShadow(light)).toBe(false);
    expect(light.shadow.mapSize.toArray()).toEqual(mapSize.toArray());
  });

  it('uses a finite fallback distance for unbounded spotlights', () => {
    const light = new THREE.SpotLight();
    light.castShadow = true;
    light.distance = 0;
    configureWebGPUSpotLightShadow(light);
    expect(light.shadow.camera.far).toBe(100);
  });
});
