export interface RenderGraphContext {
  frameIndex: number;
  deltaSeconds: number;
  resources: Map<string, unknown>;
  userData: Map<string, unknown>;
}

export interface RenderGraphPass {
  id: string;
  reads?: string[];
  writes?: string[];
  after?: string[];
  enabled?: boolean;
  execute(context: RenderGraphContext): void;
}

export interface RenderGraphCompileResult {
  order: string[];
  dependencies: Map<string, string[]>;
}

/**
 * Deterministic pass scheduler with read-after-write, write-after-read and
 * write-after-write hazard tracking. GPU resource allocation remains owned by
 * each backend/pass, allowing WebGL and WebGPU implementations to share plans.
 */
export class RenderGraph {
  private readonly passes = new Map<string, RenderGraphPass>();
  private readonly externalResources = new Set<string>();
  private cachedPlan: RenderGraphCompileResult | null = null;

  constructor(externalResources: Iterable<string> = []) {
    for (const resource of externalResources) this.externalResources.add(resource);
  }

  addPass(pass: RenderGraphPass): void {
    if (!pass.id) throw new Error('Render pass id must not be empty.');
    if (this.passes.has(pass.id)) throw new Error('Render pass already exists: ' + pass.id);
    const reads = [...new Set(pass.reads ?? [])];
    const writes = [...new Set(pass.writes ?? [])];
    if ([...reads, ...writes].some(resource => !resource)) throw new Error('Render resource names must not be empty.');
    this.passes.set(pass.id, {
      ...pass,
      reads,
      writes,
      after: [...new Set(pass.after ?? [])],
      enabled: pass.enabled ?? true,
    });
    this.cachedPlan = null;
  }

  removePass(id: string): boolean {
    const removed = this.passes.delete(id);
    if (removed) this.cachedPlan = null;
    return removed;
  }

  setPassEnabled(id: string, enabled: boolean): void {
    const pass = this.passes.get(id);
    if (!pass) throw new Error('Unknown render pass: ' + id);
    if (pass.enabled !== enabled) {
      pass.enabled = enabled;
      this.cachedPlan = null;
    }
  }

  addExternalResource(name: string): void {
    if (!name) throw new Error('External resource name must not be empty.');
    this.externalResources.add(name);
    this.cachedPlan = null;
  }

  compile(): RenderGraphCompileResult {
    if (this.cachedPlan) return this.cachedPlan;

    const active = [...this.passes.values()].filter(pass => pass.enabled !== false);
    const activeById = new Map(active.map(pass => [pass.id, pass]));
    const dependencies = new Map<string, Set<string>>();
    const dependents = new Map<string, Set<string>>();
    for (const pass of active) {
      dependencies.set(pass.id, new Set());
      dependents.set(pass.id, new Set());
    }

    const addDependency = (passId: string, dependencyId: string): void => {
      if (!activeById.has(dependencyId)) {
        throw new Error(`Render pass "${passId}" depends on missing or disabled pass "${dependencyId}".`);
      }
      if (passId === dependencyId) return;
      dependencies.get(passId)!.add(dependencyId);
      dependents.get(dependencyId)!.add(passId);
    };

    for (const pass of active) {
      for (const dependency of pass.after ?? []) addDependency(pass.id, dependency);
    }

    const accesses = new Map<string, {
      readers: Array<{ id: string; index: number }>;
      writers: Array<{ id: string; index: number }>;
    }>();
    const accessFor = (resource: string) => {
      let access = accesses.get(resource);
      if (!access) {
        access = { readers: [], writers: [] };
        accesses.set(resource, access);
      }
      return access;
    };

    active.forEach((pass, index) => {
      for (const resource of pass.reads ?? []) accessFor(resource).readers.push({ id: pass.id, index });
      for (const resource of pass.writes ?? []) accessFor(resource).writers.push({ id: pass.id, index });
    });

    for (const [resource, access] of accesses) {
      const writers = access.writers;
      for (let i = 1; i < writers.length; i++) {
        addDependency(writers[i].id, writers[i - 1].id);
      }

      for (const reader of access.readers) {
        const previousWriter = [...writers].reverse().find(writer => writer.index < reader.index);
        const nextWriter = writers.find(writer => writer.index > reader.index);
        const samePassWriter = writers.find(writer => writer.id === reader.id);

        if (previousWriter) {
          addDependency(reader.id, previousWriter.id);
          if (nextWriter) addDependency(nextWriter.id, reader.id);
        } else if (samePassWriter) {
          if (!this.externalResources.has(resource) && writers.length === 1) {
            throw new Error(`Render pass "${reader.id}" reads and writes "${resource}" without an imported or prior version.`);
          }
        } else if (this.externalResources.has(resource)) {
          // This read consumes the imported version before the first graph write.
          if (writers.length && writers[0].index > reader.index) {
            addDependency(writers[0].id, reader.id);
          }
        } else if (writers.length) {
          // A producer registered later still runs before the consumer.
          addDependency(reader.id, writers[0].id);
        } else {
          throw new Error(`Render pass "${reader.id}" reads "${resource}" before it is produced or imported.`);
        }
      }
    }

    const indegree = new Map<string, number>();
    for (const [id, deps] of dependencies) indegree.set(id, deps.size);
    const ready = active.filter(pass => indegree.get(pass.id) === 0).map(pass => pass.id);
    const order: string[] = [];

    while (ready.length) {
      const id = ready.shift()!;
      order.push(id);
      for (const dependent of dependents.get(id) ?? []) {
        const next = (indegree.get(dependent) ?? 0) - 1;
        indegree.set(dependent, next);
        if (next === 0) ready.push(dependent);
      }
    }

    if (order.length !== active.length) {
      const cyclic = active.filter(pass => !order.includes(pass.id)).map(pass => pass.id);
      throw new Error('Render graph contains a dependency cycle: ' + cyclic.join(', '));
    }

    const frozenDependencies = new Map<string, string[]>();
    for (const [id, values] of dependencies) frozenDependencies.set(id, [...values]);
    this.cachedPlan = { order, dependencies: frozenDependencies };
    return this.cachedPlan;
  }

  execute(context: RenderGraphContext): string[] {
    const plan = this.compile();
    for (const id of plan.order) this.passes.get(id)?.execute(context);
    return [...plan.order];
  }

  clear(): void {
    this.passes.clear();
    this.cachedPlan = null;
  }

  get passCount(): number {
    return this.passes.size;
  }
}
