import { Entity } from './Entity';

export class Scene {
  readonly entities = new Map<number, Entity>();

  constructor(public name = 'Main Scene') {}

  createEntity(name = 'Entity'): Entity {
    const entity = new Entity(name);
    this.entities.set(entity.id, entity);
    return entity;
  }

  destroyEntity(id: number): boolean {
    const entity = this.entities.get(id);
    if (!entity) return false;
    if (entity.parentId !== null) this.entities.get(entity.parentId)?.childIds.delete(id);
    for (const childId of [...entity.childIds]) this.setParent(childId, null);
    entity.childIds.clear();
    return this.entities.delete(id);
  }

  setParent(childId: number, parentId: number | null): boolean {
    const child = this.entities.get(childId);
    if (!child || childId === parentId) return false;
    const parent = parentId === null ? undefined : this.entities.get(parentId);
    if (parentId !== null && !parent) return false;

    let ancestor = parent;
    while (ancestor) {
      if (ancestor.id === childId) return false;
      ancestor = ancestor.parentId === null ? undefined : this.entities.get(ancestor.parentId);
    }

    if (child.parentId !== null) this.entities.get(child.parentId)?.childIds.delete(childId);
    child.parentId = parentId;
    parent?.childIds.add(childId);
    return true;
  }

  getRoots(): Entity[] {
    return [...this.entities.values()].filter(entity => entity.parentId === null);
  }

  findByName(name: string): Entity[] {
    return [...this.entities.values()].filter(entity => entity.name === name);
  }

  update(deltaSeconds: number): void {
    for (const entity of this.entities.values()) {
      if (!entity.active) continue;
      for (const component of entity.components.values()) {
        const candidate = component as { update?: (dt: number) => void };
        candidate.update?.(deltaSeconds);
      }
    }
  }
}
