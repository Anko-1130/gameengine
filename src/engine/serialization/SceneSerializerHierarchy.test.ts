import { describe, expect, it } from 'vitest';
import { Scene } from '../core/Scene';
import { Transform } from '../components/Transform';
import { SceneSerializer } from './SceneSerializer';

describe('SceneSerializer hierarchy', () => {
  it('round-trips parent-child relationships with new runtime ids', () => {
    const scene = new Scene('Nested scene');
    const parent = scene.createEntity('Parent');
    const child = scene.createEntity('Child');
    child.add(new Transform()).position.set(2, 0, 0);
    scene.setParent(child.id, parent.id);

    const restored = SceneSerializer.deserialize(SceneSerializer.stringify(scene));
    const restoredParent = restored.findByName('Parent')[0];
    const restoredChild = restored.findByName('Child')[0];
    expect(restoredChild.parentId).toBe(restoredParent.id);
    expect(restoredParent.childIds.has(restoredChild.id)).toBe(true);
  });
});
