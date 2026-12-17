import * as THREE from 'three';

/**
 * Tracks world-space scene entity changes and returns the union of old/new
 * bounds. It detects entity and child transforms, morph weights, instancing
 * changes, and geometry attribute revisions. Bounds are recalculated only for
 * entities whose signature changed, avoiding a full Box3 traversal every frame.
 */
export class DynamicSceneChangeTracker {
  private readonly previous = new Map<number, {
    signature: number;
    bounds: THREE.Box3;
  }>();

  update(objects: ReadonlyMap<number, THREE.Object3D>): THREE.Box3 | null {
    const changedBounds = new THREE.Box3();
    let changed = false;

    for (const [id, object] of objects) {
      object.updateWorldMatrix(true, true);
      const signature = this.getSceneSignature(object);
      const previous = this.previous.get(id);
      if (!previous) {
        changedBounds.union(new THREE.Box3().setFromObject(object));
        this.previous.set(id, {
          signature,
          bounds: new THREE.Box3().setFromObject(object),
        });
        changed = true;
        continue;
      }

      if (previous.signature !== signature) {
        const currentBounds = new THREE.Box3().setFromObject(object);
        changedBounds.union(previous.bounds).union(currentBounds);
        previous.signature = signature;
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

  private getSceneSignature(root: THREE.Object3D): number {
    let hash = 2166136261;
    const mix = (value: number): void => {
      const quantized = Number.isFinite(value) ? Math.round(value * 100000) : 0;
      hash ^= quantized;
      hash = Math.imul(hash, 16777619);
    };

    root.traverse(object => {
      mix(object.id);
      mix(object.visible ? 1 : 0);
      for (const value of object.matrixWorld.elements) mix(value);

      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const geometry = mesh.geometry;
      mix(geometry.id);
      mix(geometry.drawRange.start);
      mix(geometry.drawRange.count);
      if (geometry.index) mix(geometry.index.version);
      for (const attribute of Object.values(geometry.attributes)) mix(attribute.version);

      const instanced = object as THREE.InstancedMesh;
      if (instanced.isInstancedMesh) {
        mix(instanced.count);
        mix(instanced.instanceMatrix.version);
        if (instanced.instanceColor) mix(instanced.instanceColor.version);
      }
      if (mesh.morphTargetInfluences) {
        for (const influence of mesh.morphTargetInfluences) mix(influence);
      }
    });

    return hash >>> 0;
  }
}
