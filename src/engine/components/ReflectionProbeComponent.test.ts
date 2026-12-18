import * as THREE from 'three';
import { CubeRenderTarget } from 'three/webgpu';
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
    const boxRotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    const boxProbe = new ReflectionProbeComponent({
      boxHalfExtents: new THREE.Vector3(4, 2, 3),
      boxRotation,
    });
    expect(boxProbe.boxHalfExtents?.toArray()).toEqual([4, 2, 3]);
    expect(boxProbe.boxRotation.angleTo(boxRotation)).toBeLessThan(1e-6);
    boxProbe.markCaptured();
    const rotated = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.7);
    boxProbe.setBoxRotation(rotated);
    expect(boxProbe.boxRotation.angleTo(rotated)).toBeLessThan(1e-6);
    expect(boxProbe.needsUpdate).toBe(true);
    expect(() => new ReflectionProbeComponent({
      boxHalfExtents: new THREE.Vector3(1, 1, 1),
      boxRotation: new THREE.Quaternion(0, 0, 0, 0),
    })).toThrow(RangeError);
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

  it('switches between backend-native cubemap targets without losing probe settings', () => {
    const probe = new ReflectionProbeComponent({
      resolution: 64,
      influenceRadius: 18,
      boxHalfExtents: new THREE.Vector3(3, 2, 4),
      boxRotation: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.4),
    });

    probe.setBackend('webgpu');
    expect(probe.backend).toBe('webgpu');
    expect(probe.renderTarget).toBeInstanceOf(CubeRenderTarget);
    expect(probe.renderTarget.width).toBe(64);
    expect(probe.needsUpdate).toBe(true);

    probe.setBackend('webgl');
    expect(probe.backend).toBe('webgl');
    expect(probe.renderTarget).toBeInstanceOf(THREE.WebGLCubeRenderTarget);
    expect(probe.influenceRadius).toBe(18);
    expect(probe.boxHalfExtents?.toArray()).toEqual([3, 2, 4]);
    expect(probe.boxRotation.angleTo(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.4))).toBeLessThan(1e-6);
    probe.dispose();
  });

  it('advances interval capture policy and round-robin consumers can preserve dirty probes', () => {
    const probe = new ReflectionProbeComponent({ updateMode: 'interval', intervalSeconds: 1 });
    expect(probe.shouldCapture(0.4)).toBe(true);
    probe.markCaptured();
    expect(probe.shouldCapture(0.5)).toBe(false);
    expect(probe.shouldCapture(0.6)).toBe(true);
    expect(probe.needsUpdate).toBe(true);
    probe.markCaptured();
    expect(probe.shouldCapture(0.1)).toBe(false);
    probe.dispose();
  });

  it('recreates backend targets after a device loss', () => {
    const probe = new ReflectionProbeComponent({ backend: 'webgpu', resolution: 32 });
    const previousTarget = probe.renderTarget;
    probe.markCaptured();

    probe.recreateBackendResources('webgpu');

    expect(probe.renderTarget).not.toBe(previousTarget);
    expect(probe.backend).toBe('webgpu');
    expect(probe.needsUpdate).toBe(true);
    probe.dispose();
  });

  it('keeps disposal idempotent and blocks capture after disposal', () => {
    const probe = new ReflectionProbeComponent();
    probe.dispose();
    expect(() => probe.dispose()).not.toThrow();
    expect(probe.update({} as THREE.WebGLRenderer, new THREE.Scene())).toBe(false);
  });
});
