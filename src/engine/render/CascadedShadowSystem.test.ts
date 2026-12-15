import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { CascadedShadowSystem } from './CascadedShadowSystem';

describe('CascadedShadowSystem', () => {
  it('creates practical cascades and restores existing material callbacks', () => {
    const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 500);
    const scene = new THREE.Scene();
    const system = new CascadedShadowSystem(camera, scene, {
      cascades: 3,
      maxDistance: 150,
      shadowMapSize: 1024,
    });
    const material = new THREE.MeshPhysicalMaterial();
    const original = vi.fn();
    material.onBeforeCompile = original;
    const object = new THREE.Mesh(new THREE.BoxGeometry(), material);

    system.registerObject(object);
    expect(system.cascadeCount).toBe(3);
    expect(system.splitDistances).toHaveLength(3);
    expect(system.splitDistances[0]).toBeLessThan(system.splitDistances[1]);
    expect(material.onBeforeCompile).not.toBe(original);

    system.setEnabled(false);
    system.setShadowMapSize(2048);
    system.setShadowQuality({ bias: -0.0001, normalBias: 0.02, filterRadius: 3, stabilize: true });
    expect(system.csm.lights.every(light => light.shadow.radius === 3)).toBe(true);
    expect(() => system.setShadowQuality({ filterRadius: 20 })).toThrow(RangeError);
    system.update();
    system.dispose();
    expect(material.onBeforeCompile).toBe(original);
    expect(scene.children.filter(child => (child as THREE.DirectionalLight).isDirectionalLight)).toHaveLength(0);
  });

  it('rejects invalid cascade counts and shadow map sizes', () => {
    const camera = new THREE.PerspectiveCamera();
    const scene = new THREE.Scene();
    expect(() => new CascadedShadowSystem(camera, scene, { cascades: 1 })).toThrow(RangeError);
    const system = new CascadedShadowSystem(camera, scene);
    expect(() => system.setShadowMapSize(0)).toThrow(RangeError);
    system.dispose();
  });
});
