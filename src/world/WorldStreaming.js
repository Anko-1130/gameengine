export class WorldStreaming {
  constructor(options = {}) {
    this.loader = options.loader;
    if (typeof this.loader !== "function") throw new TypeError("WorldStreaming requires a chunk loader");
    this.unloader = options.unloader ?? (chunk => chunk?.dispose?.());
    this.onState = options.onState ?? (() => {});
    this.predictionSeconds = options.predictionSeconds ?? 1.25;
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? 4);
    this.levels = (options.levels ?? [{
      level: 0,
      chunkSize: options.chunkSize ?? 64,
      loadRadius: options.loadRadius ?? 2,
      unloadRadius: options.unloadRadius ?? (options.loadRadius ?? 2) + 1
    }]).map(level => ({
      level: level.level,
      chunkSize: level.chunkSize,
      loadRadius: level.loadRadius,
      unloadRadius: Math.max(level.unloadRadius, level.loadRadius)
    }));
    for (const level of this.levels) {
      if (!(level.chunkSize > 0) || level.loadRadius < 0 || level.unloadRadius < level.loadRadius) {
        throw new RangeError("Invalid streaming level configuration");
      }
    }
    this.chunks = new Map();
    this.queue = [];
    this.inFlight = 0;
    this.disposed = false;
    this.frame = 0;
  }

  update(position, velocity = [0, 0, 0], interestPoints = []) {
    this.#assertAlive();
    this.frame++;
    const predicted = [
      position[0] + velocity[0] * this.predictionSeconds,
      position[1] + velocity[1] * this.predictionSeconds,
      position[2] + velocity[2] * this.predictionSeconds
    ];
    const desired = new Map();
    for (const level of this.levels) {
      const centerX = Math.floor(predicted[0] / level.chunkSize);
      const centerZ = Math.floor(predicted[2] / level.chunkSize);
      for (let z = centerZ - level.loadRadius; z <= centerZ + level.loadRadius; z++) {
        for (let x = centerX - level.loadRadius; x <= centerX + level.loadRadius; x++) {
          const key = chunkKey(level.level, x, z);
          const center = [(x + 0.5) * level.chunkSize, predicted[1], (z + 0.5) * level.chunkSize];
          desired.set(key, { key, level: level.level, x, z, chunkSize: level.chunkSize, center, priority: distanceSquared(center, predicted) });
        }
      }
      for (const point of interestPoints) {
        const x = Math.floor(point.position[0] / level.chunkSize);
        const z = Math.floor(point.position[2] / level.chunkSize);
        const key = chunkKey(level.level, x, z);
        desired.set(key, {
          key, level: level.level, x, z, chunkSize: level.chunkSize,
          center: [(x + 0.5) * level.chunkSize, point.position[1], (z + 0.5) * level.chunkSize],
          priority: (point.priority ?? 0) - 1e6
        });
      }
    }

    for (const record of this.chunks.values()) {
      const wanted = desired.has(record.key);
      record.wanted = wanted;
      if (wanted) {
        record.lastWantedFrame = this.frame;
        if (record.state === "active" && record.suspended) this.resume(record.key);
      } else if (record.state === "active") {
        const config = this.levels.find(level => level.level === record.level);
        const dx = (position[0] - record.center[0]) / config.chunkSize;
        const dz = (position[2] - record.center[2]) / config.chunkSize;
        const outside = Math.hypot(dx, dz) > config.unloadRadius + 0.5;
        if (outside && this.frame - record.lastWantedFrame >= 2) {
          void this.#unload(record).catch(error => this.onState({ type: "error", key: record.key, error, meta: record }));
        }
        else if (!record.suspended) this.suspend(record.key);
      } else if (record.state === "queued" && !wanted) {
        record.cancelled = true;
        record.controller.abort();
        this.chunks.delete(record.key);
      }
    }

    for (const item of desired.values()) {
      let record = this.chunks.get(item.key);
      if (!record) {
        record = {
          ...item, state: "queued", wanted: true, suspended: false,
          lastWantedFrame: this.frame, cancelled: false, controller: makeAbortController(),
          data: null, error: null
        };
        this.chunks.set(item.key, record);
        this.queue.push(record);
      } else {
        record.wanted = true;
        record.lastWantedFrame = this.frame;
        record.priority = Math.min(record.priority, item.priority);
      }
    }
    this.queue = this.queue.filter(record => !record.cancelled && record.wanted);
    this.queue.sort((a, b) => a.priority - b.priority);
    this.#pump();
    return this.stats();
  }

  suspend(key) {
    const record = this.chunks.get(key);
    if (!record || record.state !== "active" || record.suspended) return false;
    record.suspended = true;
    record.data?.suspend?.();
    this.onState({ type: "suspend", key, data: record.data });
    return true;
  }

  resume(key) {
    const record = this.chunks.get(key);
    if (!record || record.state !== "active" || !record.suspended) return false;
    record.suspended = false;
    record.data?.resume?.();
    this.onState({ type: "resume", key, data: record.data });
    return true;
  }

  get(key) {
    return this.chunks.get(key) ?? null;
  }

  stats() {
    let active = 0, loading = 0, suspended = 0;
    for (const record of this.chunks.values()) {
      if (record.state === "active") active++;
      if (record.state === "loading") loading++;
      if (record.suspended) suspended++;
    }
    return { active, loading, queued: this.queue.length, suspended, total: this.chunks.size };
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.queue.length = 0;
    const records = [...this.chunks.values()];
    for (const record of records) {
      record.cancelled = true;
      record.controller.abort();
    }
    await Promise.all(records.filter(record => record.state === "active").map(record => this.#disposeRecord(record)));
    this.chunks.clear();
  }

  #pump() {
    while (!this.disposed && this.inFlight < this.maxConcurrent && this.queue.length) {
      const record = this.queue.shift();
      if (record.cancelled || !record.wanted || this.chunks.get(record.key) !== record) continue;
      record.state = "loading";
      this.inFlight++;
      Promise.resolve().then(() => this.loader({
        key: record.key,
        level: record.level,
        x: record.x,
        z: record.z,
        chunkSize: record.chunkSize,
        origin: [record.x * record.chunkSize, 0, record.z * record.chunkSize],
        signal: record.controller.signal
      })).then(async data => {
        if (this.disposed || record.cancelled || !record.wanted || this.chunks.get(record.key) !== record) {
          await this.unloader(data, record);
          if (this.chunks.get(record.key) === record) this.chunks.delete(record.key);
          return;
        }
        record.data = data;
        record.state = "active";
        record.error = null;
        this.onState({ type: "loaded", key: record.key, data, meta: record });
      }).catch(error => {
        record.error = error;
        record.state = "failed";
        this.onState({ type: "error", key: record.key, error, meta: record });
        if (this.chunks.get(record.key) === record) this.chunks.delete(record.key);
      }).finally(() => {
        this.inFlight--;
        this.#pump();
      });
    }
  }

  async #unload(record) {
    if (record.state !== "active") return;
    this.chunks.delete(record.key);
    record.state = "unloading";
    await this.#disposeRecord(record);
    this.onState({ type: "unloaded", key: record.key });
  }

  async #disposeRecord(record) {
    if (record.data !== null) {
      await this.unloader(record.data, record);
      record.data = null;
    }
  }

  #assertAlive() {
    if (this.disposed) throw new Error("WorldStreaming has been disposed");
  }
}

export function chunkKey(level, x, z) {
  return level + ":" + x + ":" + z;
}

function distanceSquared(a, b) {
  const x = a[0] - b[0], z = a[2] - b[2];
  return x * x + z * z;
}

function makeAbortController() {
  return typeof AbortController === "function"
    ? new AbortController()
    : { signal: undefined, abort() {} };
}
