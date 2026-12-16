import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ReflectionProbeComponent } from './ReflectionProbeComponent';

describe('ReflectionProbeComponent', () => {
  it('creates a cubemap target and tracks position dirtiness', () => {
    const probe = new ReflectionProbeComponent({ resolution: 64 });
    expect(probe.texture.mapping).toBe(THREE.CubeReflectionMapping);
    expect(probe.influenceRadius).toBe(24);
    expect(probe.boxHalfExtents).toBeNull();
    expect(probe.needsUpdate).toBe(true);

    probe.setPosition(new THREE.Vector3(2, 1, -3));
    expect(probe.needsUpdate).toBe(true);
    probe.dispose();
    expect(probe.isDisposed).toBe(true);
  });

  it('validates capture settings', () => {
    expect(() => new ReflectionProbeComponent({ resolution: 8 })).toThrow(RangeError);
    expect(() => new ReflectionProbeComponent({ near: 10, far: 2 })).toThrow(RangeError);
    expect(() => new ReflectionProbeComponent({ intervalSeconds: 0 })).toThrow(RangeError);
    expect(() => new ReflectionProbeComponent({ influenceRadius: 0 })).toThrow(RangeError);
    expect(() => new ReflectionProbeComponent({ boxHalfExtents: new THREE.Vector3(1, 0, 1) })).toThrow(RangeError);
    const boxProbe = new ReflectionProbeComponent({ boxHalfExtents: new THREE.Vector3(4, 2, 3) });
    expect(boxProbe.boxHalfExtents?.toArray()).toEqual([4, 2, 3]);
    boxProbe.dispose();
  });

  it('binds its cubemap to a physical material', () => {
    const probe = new ReflectionProbeComponent({ resolution: 32 });
    const material = new THREE.MeshPhysicalMaterial();
    probe.applyTo(material);
    expect(material.envMap).toBe(probe.texture);
    probe.dispose();
    material.dispose();
  });

  it('does not attempt to capture after disposal', () => {
    const probe = new ReflectionProbeComponent();
    probe.dispose();
    expect(probe.update({} as THREE.WebGLRenderer, new THREE.Scene())).toBe(false);
  });
});
