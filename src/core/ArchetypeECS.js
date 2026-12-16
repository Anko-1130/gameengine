const DEFAULT_CAPACITY = 64;
const COMPONENT_LIMIT = 63;

function normalizeField(spec) {
  if (typeof spec === "function" && spec.BYTES_PER_ELEMENT) return { Type: spec, default: 0 };
  const Type = spec?.type ?? Float32Array;
  if (typeof Type !== "function" || !Type.BYTES_PER_ELEMENT) {
    throw new TypeError("Component fields must use a TypedArray constructor");
  }
  return { Type, default: spec.default ?? 0 };
}

class Archetype {
  constructor(definitions, capacity = DEFAULT_CAPACITY) {
    this.definitions = definitions;
    this.mask = definitions.reduce((mask, definition) => mask | (1n << BigInt(definition.id)), 0n);
    this.key = this.mask.toString(16);
    this.capacity = Math.max(1, capacity);
    this.count = 0;
    this.entities = new Uint32Array(this.capacity);
    this.columns = new Map();
    for (const definition of definitions) {
      const fields = new Map();
      for (const [name, field] of Object.entries(definition.fields)) {
        fields.set(name, new field.Type(this.capacity));
      }
      this.columns.set(definition.id, fields);
    }
  }

  ensure(required) {
    if (required <= this.capacity) return;
    let next = this.capacity;
    while (next < required) next *= 2;
    const entities = new Uint32Array(next);
    entities.set(this.entities.subarray(0, this.count));
    this.entities = entities;
    for (const definition of this.definitions) {
      const fields = this.columns.get(definition.id);
      for (const [name, field] of Object.entries(definition.fields)) {
        const values = new field.Type(next);
        values.set(fields.get(name).subarray(0, this.count));
        fields.set(name, values);
      }
    }
    this.capacity = next;
  }

  append(entity, source, sourceRow, overrides) {
    this.ensure(this.count + 1);
    const row = this.count++;
    this.entities[row] = entity;
    for (const definition of this.definitions) {
      const targetFields = this.columns.get(definition.id);
      const sourceFields = source?.columns.get(definition.id);
      const values = overrides?.get(definition.id);
      for (const [name, field] of Object.entries(definition.fields)) {
        const target = targetFields.get(name);
        if (values && Object.hasOwn(values, name)) target[row] = values[name];
        else if (sourceFields) target[row] = sourceFields.get(name)[sourceRow];
        else target[row] = field.default;
      }
    }
    return row;
  }

  removeAt(row) {
    const last = this.count - 1;
    const movedEntity = row === last ? 0 : this.entities[last];
    if (row !== last) {
      this.entities[row] = movedEntity;
      for (const fields of this.columns.values()) {
        for (const values of fields.values()) values[row] = values[last];
      }
    }
    this.count--;
    return movedEntity;
  }
}

export class ArchetypeECS {
  constructor(options = {}) {
    this.capacity = options.initialCapacity ?? DEFAULT_CAPACITY;
    this.definitions = new Map();
    this.archetypes = new Map();
    this.locations = new Map();
    this.nextEntity = 1;
    this.emptyArchetype = this.#getArchetype([]);
    this.commands = new CommandBuffer(this);
  }

  defineComponent(name, schema) {
    if (!name || this.definitions.has(name)) throw new Error("Component name must be unique");
    if (this.definitions.size >= COMPONENT_LIMIT) throw new RangeError("The ECS supports at most 63 component types");
    const fields = {};
    for (const [fieldName, spec] of Object.entries(schema ?? {})) fields[fieldName] = normalizeField(spec);
    const definition = { id: this.definitions.size, name, fields };
    this.definitions.set(name, definition);
    return Object.freeze({ id: definition.id, name, mask: 1n << BigInt(definition.id) });
  }

  create(values = {}) {
    const id = this.nextEntity++;
    if (id > 0xffffffff) throw new RangeError("Entity id space exhausted");
    const archetype = this.emptyArchetype;
    const row = archetype.append(id, null, -1, null);
    this.locations.set(id, { archetype, row });
    for (const [name, data] of Object.entries(values)) this.add(id, name, data);
    return id;
  }

  destroy(entity) {
    const location = this.locations.get(entity);
    if (!location) return false;
    const moved = location.archetype.removeAt(location.row);
    if (moved) this.locations.get(moved).row = location.row;
    this.locations.delete(entity);
    return true;
  }

  has(entity, componentName) {
    const definition = this.#definition(componentName);
    const location = this.locations.get(entity);
    return Boolean(location && (location.archetype.mask & (1n << BigInt(definition.id))) !== 0n);
  }

  add(entity, componentName, values = {}) {
    const definition = this.#definition(componentName);
    const location = this.#requireEntity(entity);
    const bit = 1n << BigInt(definition.id);
    if ((location.archetype.mask & bit) !== 0n) {
      this.set(entity, componentName, values);
      return false;
    }
    const definitions = [...location.archetype.definitions, definition].sort((a, b) => a.id - b.id);
    const target = this.#getArchetype(definitions);
    const overrides = new Map([[definition.id, values]]);
    this.#move(entity, location, target, overrides);
    return true;
  }

  remove(entity, componentName) {
    const definition = this.#definition(componentName);
    const location = this.locations.get(entity);
    if (!location || (location.archetype.mask & (1n << BigInt(definition.id))) === 0n) return false;
    const target = this.#getArchetype(location.archetype.definitions.filter(item => item.id !== definition.id));
    this.#move(entity, location, target, null);
    return true;
  }

  set(entity, componentName, values) {
    const definition = this.#definition(componentName);
    const location = this.#requireEntity(entity);
    const fields = location.archetype.columns.get(definition.id);
    if (!fields) throw new Error("Entity does not have component " + componentName);
    for (const [name, value] of Object.entries(values)) {
      const column = fields.get(name);
      if (!column) throw new Error("Unknown field " + componentName + "." + name);
      if (!Number.isFinite(value)) throw new TypeError("Component values must be finite numbers");
      column[location.row] = value;
    }
  }

  get(entity, componentName) {
    const definition = this.#definition(componentName);
    const location = this.#requireEntity(entity);
    const fields = location.archetype.columns.get(definition.id);
    if (!fields) return undefined;
    const value = {};
    for (const name of fields.keys()) value[name] = fields.get(name)[location.row];
    return value;
  }

  getFieldArray(archetype, componentName, fieldName) {
    const definition = this.#definition(componentName);
    const fields = archetype.columns.get(definition.id);
    if (!fields?.has(fieldName)) throw new Error("Component field is not present in this archetype");
    return fields.get(fieldName);
  }

  query(...componentNames) {
    const definitions = componentNames.map(name => this.#definition(name));
    const mask = definitions.reduce((value, definition) => value | (1n << BigInt(definition.id)), 0n);
    const matches = [];
    for (const archetype of this.archetypes.values()) {
      if ((archetype.mask & mask) === mask && archetype.count > 0) matches.push(archetype);
    }
    return matches;
  }

  forEach(componentNames, callback) {
    const names = Array.isArray(componentNames) ? componentNames : [componentNames];
    for (const archetype of this.query(...names)) {
      const columns = names.map(name => {
        const definition = this.#definition(name);
        return archetype.columns.get(definition.id);
      });
      for (let row = 0; row < archetype.count; row++) callback(archetype.entities[row], columns, row, archetype);
    }
  }

  entityCount() {
    return this.locations.size;
  }

  flushCommands() {
    this.commands.flush();
  }

  #move(entity, oldLocation, target, overrides) {
    const row = target.append(entity, oldLocation.archetype, oldLocation.row, overrides);
    const movedEntity = oldLocation.archetype.removeAt(oldLocation.row);
    if (movedEntity) this.locations.get(movedEntity).row = oldLocation.row;
    this.locations.set(entity, { archetype: target, row });
  }

  #getArchetype(definitions) {
    const ordered = [...definitions].sort((a, b) => a.id - b.id);
    const mask = ordered.reduce((value, definition) => value | (1n << BigInt(definition.id)), 0n);
    const key = mask.toString(16);
    let archetype = this.archetypes.get(key);
    if (!archetype) {
      archetype = new Archetype(ordered, this.capacity);
      this.archetypes.set(key, archetype);
    }
    return archetype;
  }

  #definition(name) {
    const definition = this.definitions.get(name);
    if (!definition) throw new Error("Unknown component: " + name);
    return definition;
  }

  #requireEntity(entity) {
    const location = this.locations.get(entity);
    if (!location) throw new Error("Unknown entity: " + entity);
    return location;
  }
}

export class CommandBuffer {
  constructor(world) {
    this.world = world;
    this.pending = [];
  }

  create(values) {
    this.pending.push({ type: "create", values });
  }

  add(entity, component, values) {
    this.pending.push({ type: "add", entity, component, values });
  }

  remove(entity, component) {
    this.pending.push({ type: "remove", entity, component });
  }

  destroy(entity) {
    this.pending.push({ type: "destroy", entity });
  }

  flush() {
    const commands = this.pending;
    this.pending = [];
    const created = [];
    for (const command of commands) {
      if (command.type === "create") created.push(this.world.create(command.values));
      else if (command.type === "add" && this.world.locations.has(command.entity)) {
        this.world.add(command.entity, command.component, command.values);
      } else if (command.type === "remove" && this.world.locations.has(command.entity)) {
        this.world.remove(command.entity, command.component);
      } else if (command.type === "destroy") this.world.destroy(command.entity);
    }
    return created;
  }

  clear() {
    this.pending.length = 0;
  }
}

export class SystemScheduler {
  constructor(options = {}) {
    this.systems = new Map();
    this.executor = options.executor ?? null;
    this.compiledLayers = null;
  }

  add(system) {
    if (!system?.name || typeof system.run !== "function" || this.systems.has(system.name)) {
      throw new TypeError("Each system needs a unique name and run function");
    }
    this.systems.set(system.name, {
      ...system,
      reads: new Set(system.reads ?? []),
      writes: new Set(system.writes ?? []),
      after: new Set(system.after ?? [])
    });
    this.compiledLayers = null;
    return this;
  }

  compile() {
    const systems = [...this.systems.values()];
    const edges = new Map(systems.map(system => [system.name, new Set()]));
    const indegree = new Map(systems.map(system => [system.name, 0]));
    const addEdge = (from, to) => {
      if (from === to || !edges.has(from) || !edges.has(to)) return;
      if (!edges.get(from).has(to)) {
        edges.get(from).add(to);
        indegree.set(to, indegree.get(to) + 1);
      }
    };
    for (const system of systems) {
      for (const dependency of system.after) {
        if (!this.systems.has(dependency)) throw new Error("Unknown system dependency: " + dependency);
        addEdge(dependency, system.name);
      }
    }
    for (let i = 0; i < systems.length; i++) {
      for (let j = i + 1; j < systems.length; j++) {
        const a = systems[i];
        const b = systems[j];
        const conflict = intersects(a.writes, b.reads) || intersects(a.writes, b.writes) || intersects(b.writes, a.reads);
        if (conflict) addEdge(a.name, b.name);
      }
    }
    const layers = [];
    let ready = systems.filter(system => indegree.get(system.name) === 0).map(system => system.name);
    let visited = 0;
    while (ready.length) {
      const layer = ready;
      layers.push(layer);
      visited += layer.length;
      const next = [];
      for (const name of layer) {
        for (const target of edges.get(name)) {
          indegree.set(target, indegree.get(target) - 1);
          if (indegree.get(target) === 0) next.push(target);
        }
      }
      ready = next;
    }
    if (visited !== systems.length) throw new Error("System dependency graph contains a cycle");
    this.compiledLayers = layers;
    return layers.map(layer => [...layer]);
  }

  async execute(context) {
    const layers = this.compiledLayers ?? this.compile();
    for (const layer of layers) {
      await Promise.all(layer.map(name => {
        const system = this.systems.get(name);
        const task = () => system.run(context);
        return this.executor ? this.executor(task, system, context) : task();
      }));
    }
  }
}

function intersects(a, b) {
  for (const value of a) if (b.has(value)) return true;
  return false;
}
