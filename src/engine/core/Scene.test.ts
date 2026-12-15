import { describe, expect, it, vi } from 'vitest';
import { Scene } from './Scene';
import { Transform } from '../components/Transform';

describe('Scene', () => {
  it('creates, finds and destroys entities without disturbing others', () => {
    const scene = new Scene();
    const a = scene.createEntity('Hero');
    const b = scene.createEntity('Camera');
    expect(scene.findByName('Hero')).toHaveLength(1);
    expect(scene.destroyEntity(a.id)).toBe(true);
    expect(scene.entities.has(b.id)).toBe(true);
  });

  it('updates active components only', () => {
    const scene = new Scene();
    const entity = scene.createEntity();
    const transform = entity.add(new Transform());
    let calls = 0;
    (transform as Transform & { update: () => void }).update = () => calls++;
    scene.update(1 / 60);
    entity.active = false;
    scene.update(1 / 60);
    expect(calls).toBe(1);
  });

  it('disposes components when an entity is removed and keeps child entities alive', () => {
    const scene = new Scene();
    const parent = scene.createEntity('Parent');
    const child = scene.createEntity('Child');
    const dispose = vi.fn();
    parent.add({ dispose });
    scene.setParent(child.id, parent.id);

    expect(scene.destroyEntity(parent.id)).toBe(true);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(scene.entities.has(child.id)).toBe(true);
    expect(child.parentId).toBeNull();
  });

  it('disposes all entities and rejects later scene mutations', () => {
    const scene = new Scene();
    const dispose = vi.fn();
    scene.createEntity().add({ dispose });
    scene.createEntity();
    scene.dispose();
    scene.dispose();

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(scene.entities.size).toBe(0);
    expect(scene.isDisposed).toBe(true);
    expect(() => scene.createEntity()).toThrow(/disposed/i);
  });

  it('disposes replaced and explicitly removed components', () => {
    const scene = new Scene();
    const entity = scene.createEntity();
    const disposeOld = vi.fn();
    const disposeNew = vi.fn();
    class Component { constructor(readonly dispose: () => void) {} }
    entity.add(new Component(disposeOld));
    entity.add(new Component(disposeNew));
    expect(disposeOld).toHaveBeenCalledTimes(1);
    expect(entity.remove(Component)).toBe(true);
    expect(disposeNew).toHaveBeenCalledTimes(1);
  });
});
