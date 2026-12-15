import { Entity } from './Entity';
export class Scene {
  readonly entities = new Map<number, Entity>();
  constructor(public name = 'Main Scene') {}
  createEntity(name = 'Entity'): Entity { const entity = new Entity(name); this.entities.set(entity.id, entity); return entity; }
  destroyEntity(id: number): boolean { return this.entities.delete(id); }
  findByName(name: string): Entity[] { return [...this.entities.values()].filter(e => e.name === name); }
  update(deltaSeconds: number): void { for (const entity of this.entities.values()) if (entity.active) for (const component of entity.components.values()) { const candidate = component as { update?: (dt: number) => void }; candidate.update?.(deltaSeconds); } }
}
