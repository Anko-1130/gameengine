import * as THREE from 'three';

/**
 * Tracks world-space scene entity changes and returns the union of old/new
 * bounds. It catches both ECS-driven transforms and additions/removals, while
 * avoiding per-frame invalidation when matrices and geometry bounds are stable.
 */
export class DynamicSceneChangeTracker {
  private readonly previous = new Map<number, {
    matrixWorld: THREE.Matrix4;
    bounds: THREE.Box3;
  }>();

  update(objects: ReadonlyMap<number, THREE.Object3D>): THREE.Box3 | null {
    const changedBounds = new THREE.Box3();
    let changed = false;

    for (const [id, object] of objects) {
      object.updateWorldMatrix(true, false);
      const currentBounds = new THREE.Box3().setFromObject(object);
      const previous = this.previous.get(id);
      if (!previous) {
        changedBounds.union(currentBounds);
        this.previous.set(id, {
          matrixWorld: object.matrixWorld.clone(),
          bounds: currentBounds.clone(),
        });
        changed = true;
        continue;
      }

      if (!previous.matrixWorld.equals(object.matrixWorld) || !previous.bounds.equals(currentBounds)) {
        changedBounds.union(previous.bounds).union(currentBounds);
        previous.matrixWorld.copy(object.matrixWorld);
        previous.bounds.copy(currentBounds);
        changed = true;
      }
    }

    for (const [id, previous] of this.previous) {
      if (objects.has(id)) continue;
      changedBounds.union(previous.bounds);
      this.previous.delete(id);
      changed = true;
    }

    return changed ? changedBounds : null;
  }

  clear(): void {
    this.previous.clear();
  }
}
