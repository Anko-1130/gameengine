export type EntityId = number;
export type ComponentType<T> = abstract new (...args: never[]) => T;
export class Entity {
  private static nextId = 1;
  readonly id: EntityId = Entity.nextId++;
  readonly components = new Map<string, unknown>();
  active = true;
  constructor(public name = 'Entity') {}
  add<T extends object>(component: T): T { this.components.set(component.constructor.name, component); return component; }
  get<T>(type: abstract new (...args: never[]) => T): T | undefined { return this.components.get(type.name) as T | undefined; }
  remove<T>(type: abstract new (...args: never[]) => T): boolean { return this.components.delete(type.name); }
  has<T>(type: abstract new (...args: never[]) => T): boolean { return this.components.has(type.name); }
}
