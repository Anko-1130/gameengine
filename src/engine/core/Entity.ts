export type EntityId = number;

function disposeComponent(component: unknown): void {
  const candidate = component as { dispose?: () => void };
  candidate.dispose?.();
}

export class Entity {
  private static nextId = 1;
  readonly id: EntityId = Entity.nextId++;
  readonly components = new Map<string, unknown>();
  readonly childIds = new Set<EntityId>();
  parentId: EntityId | null = null;
  active = true;
  private disposed = false;

  constructor(public name = 'Entity') {}

  add<T extends object>(component: T): T {
    if (this.disposed) throw new Error('Cannot add a component to a disposed entity.');
    const key = component.constructor.name;
    const previous = this.components.get(key);
    if (previous && previous !== component) disposeComponent(previous);
    this.components.set(key, component);
    return component;
  }

  get<T>(type: abstract new (...args: never[]) => T): T | undefined {
    return this.components.get(type.name) as T | undefined;
  }

  remove<T>(type: abstract new (...args: never[]) => T): boolean {
    const key = type.name;
    const component = this.components.get(key);
    if (!this.components.delete(key)) return false;
    disposeComponent(component);
    return true;
  }

  has<T>(type: abstract new (...args: never[]) => T): boolean {
    return this.components.has(type.name);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const component of this.components.values()) disposeComponent(component);
    this.components.clear();
    this.childIds.clear();
    this.parentId = null;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }
}
