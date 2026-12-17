import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DynamicSceneChangeTracker } from './DynamicSceneChangeTracker';

describe('DynamicSceneChangeTracker', () => {
  it('reports added, transformed, geometry-changed and removed world bounds once', () => {
    const tracker = new DynamicSceneChangeTracker();
    const geometry = new THREE.BoxGeometry(2, 2, 2);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    const objects = new Map([[1, mesh]]);

    const added = tracker.update(objects);
    expect(added).not.toBeNull();
    expect(added!.getCenter(new THREE.Vector3()).toArray()).toEqual([0, 0, 0]);
    expect(tracker.update(objects)).toBeNull();

    mesh.position.set(5, 0, 0);
    const moved = tracker.update(objects)!;
    expect(moved.min.x).toBeLessThanOrEqual(-1);
    expect(moved.max.x).toBeGreaterThanOrEqual(6);
    expect(tracker.update(objects)).toBeNull();

    geometry.scale(2, 1, 1);
    const resized = tracker.update(objects)!;
    expect(resized.max.x).toBeGreaterThanOrEqual(7);

    objects.delete(1);
    const removed = tracker.update(objects)!;
    expect(removed.max.x).toBeGreaterThanOrEqual(7);
    expect(tracker.update(objects)).toBeNull();

    geometry.dispose();
    (mesh.material as THREE.Material).dispose();
    tracker.clear();
  });

  it('includes child movement caused by a parent transform', () => {
    const tracker = new DynamicSceneChangeTracker();
    const parent = new THREE.Group();
    const child = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    child.position.x = 2;
    parent.add(child);
    const objects = new Map([[1, parent]]);
    tracker.update(objects);
    parent.position.y = 3;
    const bounds = tracker.update(objects);
    expect(bounds).not.toBeNull();
    expect(bounds!.min.y).toBeLessThan(3);
    expect(bounds!.max.y).toBeGreaterThan(3);
    child.geometry.dispose();
    (child.material as THREE.Material).dispose();
  });
});
