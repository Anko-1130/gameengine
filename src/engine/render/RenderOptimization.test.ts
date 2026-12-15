import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { InstancedMeshComponent, LODComponent } from '../components/RenderComponents';
import { AdaptiveResolutionController } from './AdaptiveResolutionController';

describe('InstancedMeshComponent', () => {
  it('enforces a fixed capacity and commits instance bounds', () => {
    const component = new InstancedMeshComponent(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 4);
    const matrix = new THREE.Matrix4().makeTranslation(2, 0, 0);

    component.setMatrixAt(0, matrix);
    component.setColorAt(0, '#ff8844');
    component.commit();

    expect(component.mesh.count).toBe(1);
    expect(component.mesh.boundingSphere).not.toBeNull();
    expect(component.mesh.instanceColor).not.toBeNull();
    expect(() => component.setMatrixAt(4, matrix)).toThrow(RangeError);
    expect(() => component.setCount(5)).toThrow(RangeError);
  });

  it('rejects invalid capacities and instance counts', () => {
    const geometry = new THREE.BoxGeometry();
    const material = new THREE.MeshBasicMaterial();
    expect(() => new InstancedMeshComponent(geometry, material, 0)).toThrow(RangeError);
    expect(() => new InstancedMeshComponent(geometry, material, 2, 3)).toThrow(RangeError);
  });
});

describe('LODComponent', () => {
  it('registers distance levels with hysteresis', () => {
    const component = new LODComponent();
    const near = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    const far = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshBasicMaterial());

    component.addLevel(near, 0).addLevel(far, 40, 0.1);

    expect(component.createObject().levels).toHaveLength(2);
    expect(component.createObject().levels[1].distance).toBe(40);
    expect(component.createObject().levels[1].hysteresis).toBe(0.1);
    expect(() => component.addLevel(far, -1)).toThrow(RangeError);
  });
});

describe('AdaptiveResolutionController', () => {
  it('reduces resolution after sustained frame-time pressure', () => {
    const controller = new AdaptiveResolutionController({
      targetFps: 60,
      sampleWindowSeconds: 0.25,
      minimumChangeIntervalSeconds: 0,
    });
    let scale = 1;
    for (let frame = 0; frame < 30; frame++) scale = controller.update(1 / 30, scale);

    expect(controller.lastMeasuredFps).toBeCloseTo(30, 0);
    expect(scale).toBeLessThan(1);
    expect(scale).toBeGreaterThanOrEqual(0.65);
  });

  it('does not oscillate inside the hysteresis band and recovers when headroom is sustained', () => {
    const controller = new AdaptiveResolutionController({
      targetFps: 60,
      sampleWindowSeconds: 0.25,
      minimumChangeIntervalSeconds: 0,
      hysteresisRatio: 0.1,
    });
    let scale = 0.8;
    for (let frame = 0; frame < 30; frame++) scale = controller.update(1 / 60, scale);
    expect(scale).toBe(0.8);

    for (let frame = 0; frame < 30; frame++) scale = controller.update(1 / 120, scale);
    expect(scale).toBeGreaterThan(0.8);
    expect(scale).toBeLessThanOrEqual(1);
  });

  it('clamps resolution to configured bounds', () => {
    const controller = new AdaptiveResolutionController({ minScale: 0.7, maxScale: 0.9 });
    expect(controller.update(0, 1)).toBe(0.9);
  });
});
