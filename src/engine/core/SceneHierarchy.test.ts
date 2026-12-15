import { describe, expect, it } from 'vitest';
import { Scene } from './Scene';

describe('Scene hierarchy', () => {
  it('supports parenting and rejects cycles', () => {
    const scene = new Scene();
    const root = scene.createEntity('Root');
    const child = scene.createEntity('Child');
    const grandchild = scene.createEntity('Grandchild');
    expect(scene.setParent(child.id, root.id)).toBe(true);
    expect(scene.setParent(grandchild.id, child.id)).toBe(true);
    expect(scene.getRoots().map(entity => entity.name)).toEqual(['Root']);
    expect(scene.setParent(root.id, grandchild.id)).toBe(false);
    expect(scene.setParent(child.id, null)).toBe(true);
    expect(scene.getRoots().map(entity => entity.name)).toEqual(['Root', 'Child']);
  });

  it('preserves children as roots when a parent is deleted', () => {
    const scene = new Scene();
    const parent = scene.createEntity('Parent');
    const child = scene.createEntity('Child');
    scene.setParent(child.id, parent.id);
    expect(scene.destroyEntity(parent.id)).toBe(true);
    expect(scene.entities.has(child.id)).toBe(true);
    expect(child.parentId).toBeNull();
  });
});
