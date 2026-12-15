export type AssetKind = 'model' | 'texture' | 'audio' | 'material' | 'scene';
export type AssetLoadState = 'unloaded' | 'loading' | 'loaded' | 'failed';

export interface AssetRecord {
  id: string;
  name: string;
  kind: AssetKind;
  source: string;
  size: number;
  dependencies?: string[];
}

interface AssetEntry {
  record: AssetRecord;
  state: AssetLoadState;
  value?: unknown;
  promise?: Promise<unknown>;
  error?: unknown;
  references: number;
  dependencyReferences: string[];
  lastUsedAt: number;
}

export interface AssetLease<T> {
  readonly value: T;
  release(): void;
}

/** Async asset index with shared in-flight loads, dependency ordering and leases. */
export class AssetRegistry {
  private readonly assets = new Map<string, AssetEntry>();

  add(record: AssetRecord): void {
    if (!record.id || !record.name || !record.source) throw new Error('Asset id, name and source are required.');
    if (!Number.isFinite(record.size) || record.size < 0) throw new RangeError('Asset size must be non-negative.');
    if (this.assets.has(record.id)) throw new Error('Asset id already exists: ' + record.id);
    const dependencies = record.dependencies ? [...new Set(record.dependencies)] : undefined;
    if (dependencies?.includes(record.id)) throw new Error('An asset cannot depend on itself.');
    this.assets.set(record.id, {
      record: { ...record, ...(dependencies ? { dependencies } : {}) },
      state: 'unloaded',
      references: 0,
      dependencyReferences: [],
      lastUsedAt: Date.now(),
    });
  }

  get(id: string): AssetRecord | undefined {
    const entry = this.assets.get(id);
    if (!entry) return undefined;
    const record = { ...entry.record };
    if (entry.record.dependencies) record.dependencies = [...entry.record.dependencies];
    return record;
  }

  getState(id: string): AssetLoadState | undefined {
    return this.assets.get(id)?.state;
  }

  getReferenceCount(id: string): number {
    return this.assets.get(id)?.references ?? 0;
  }

  setDependencies(id: string, dependencies: string[]): void {
    const entry = this.requireEntry(id);
    if (entry.state === 'loading' || entry.state === 'loaded') {
      throw new Error('Dependencies cannot change while an asset is loading or loaded.');
    }
    const unique = [...new Set(dependencies)];
    if (unique.includes(id)) throw new Error('An asset cannot depend on itself.');
    for (const dependency of unique) this.requireEntry(dependency);
    const previous = entry.record.dependencies;
    entry.record.dependencies = unique;
    try {
      this.assertAcyclic();
    } catch (error) {
      entry.record.dependencies = previous;
      throw error;
    }
  }

  getDependencies(id: string): string[] {
    return [...(this.requireEntry(id).record.dependencies ?? [])];
  }

  async load<T>(id: string, loader: (record: AssetRecord) => Promise<T>): Promise<T> {
    const entry = this.requireEntry(id);
    entry.lastUsedAt = Date.now();
    if (entry.state === 'loaded') return entry.value as T;
    if (entry.state === 'loading' && entry.promise) return entry.promise as Promise<T>;

    entry.state = 'loading';
    entry.error = undefined;
    const record = { ...entry.record };
    if (entry.record.dependencies) record.dependencies = [...entry.record.dependencies];
    const promise = Promise.resolve().then(() => loader(record)).then(value => {
      if (this.assets.get(id) !== entry) {
        this.disposeValue(value);
        throw new Error('Asset was removed while loading: ' + id);
      }
      entry.value = value;
      entry.state = 'loaded';
      entry.promise = undefined;
      entry.lastUsedAt = Date.now();
      return value;
    }).catch(error => {
      entry.state = 'failed';
      entry.error = error;
      entry.promise = undefined;
      throw error;
    });
    entry.promise = promise;
    return promise;
  }

  async acquire<T>(id: string, loader: (record: AssetRecord) => Promise<T>): Promise<AssetLease<T>> {
    const value = await this.load<T>(id, loader);
    const entry = this.requireEntry(id);
    entry.references++;
    entry.lastUsedAt = Date.now();
    let released = false;
    return {
      value,
      release: () => {
        if (released) return;
        released = true;
        if (this.assets.get(id) !== entry) return;
        entry.references = Math.max(0, entry.references - 1);
        entry.lastUsedAt = Date.now();
      },
    };
  }

  remove(id: string, force = false): boolean {
    const entry = this.assets.get(id);
    if (!entry) return false;
    if (entry.references > 0 && !force) return false;

    this.assets.delete(id);
    for (const dependencyId of entry.dependencyReferences) {
      const dependency = this.assets.get(dependencyId);
      if (dependency) dependency.references = Math.max(0, dependency.references - 1);
    }
    entry.dependencyReferences.length = 0;
    this.disposeValue(entry.value);
    entry.value = undefined;
    entry.promise = undefined;
    entry.state = 'unloaded';
    return true;
  }

  list(kind?: AssetKind): AssetRecord[] {
    return [...this.assets.values()]
      .filter(entry => !kind || entry.record.kind === kind)
      .map(entry => {
        const record = { ...entry.record };
        if (entry.record.dependencies) record.dependencies = [...entry.record.dependencies];
        return record;
      });
  }

  async loadWithDependencies<T>(
    id: string,
    loader: (record: AssetRecord) => Promise<unknown>,
  ): Promise<T> {
    const order: string[] = [];
    const visited = new Set<string>();
    const active = new Set<string>();
    const visit = (current: string): void => {
      if (active.has(current)) throw new Error('Asset dependency cycle detected at: ' + current);
      if (visited.has(current)) return;
      active.add(current);
      for (const dependency of this.getDependencies(current)) visit(dependency);
      active.delete(current);
      visited.add(current);
      order.push(current);
    };
    visit(id);

    for (const assetId of order) await this.load(assetId, loader);

    // Every loaded node retains its direct dependencies. Repeated loads do not
    // accumulate references, and removing a parent releases them exactly once.
    for (const assetId of order) {
      const entry = this.requireEntry(assetId);
      for (const dependencyId of entry.record.dependencies ?? []) {
        if (entry.dependencyReferences.includes(dependencyId)) continue;
        const dependency = this.requireEntry(dependencyId);
        dependency.references++;
        dependency.lastUsedAt = Date.now();
        entry.dependencyReferences.push(dependencyId);
      }
    }
    return this.requireEntry(id).value as T;
  }

  private requireEntry(id: string): AssetEntry {
    const entry = this.assets.get(id);
    if (!entry) throw new Error('Unknown asset id: ' + id);
    return entry;
  }

  private assertAcyclic(): void {
    const visited = new Set<string>();
    const active = new Set<string>();
    const visit = (id: string): void => {
      if (active.has(id)) throw new Error('Asset dependency cycle detected at: ' + id);
      if (visited.has(id)) return;
      active.add(id);
      for (const dependency of this.getDependencies(id)) visit(dependency);
      active.delete(id);
      visited.add(id);
    };
    for (const id of this.assets.keys()) visit(id);
  }

  private disposeValue(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const candidate = value as { dispose?: () => void };
    candidate.dispose?.();
  }
}
