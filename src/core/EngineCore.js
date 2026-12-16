export class EventBus {
  #topics = new Map();

  on(type, listener, options = {}) {
    if (typeof listener !== "function") throw new TypeError("listener must be a function");
    const current = this.#topics.get(type) ?? [];
    const entry = { listener, once: options.once === true, active: true };
    this.#topics.set(type, [...current, entry]);
    return () => {
      entry.active = false;
      const entries = this.#topics.get(type);
      if (!entries) return;
      const next = entries.filter(item => item.active);
      if (next.length) this.#topics.set(type, next);
      else this.#topics.delete(type);
    };
  }

  emit(type, payload) {
    const entries = this.#topics.get(type);
    if (!entries) return 0;
    let called = 0;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry.active) continue;
      if (entry.once) entry.active = false;
      entry.listener(payload);
      called++;
    }
    const active = entries.filter(entry => entry.active);
    if (active.length) this.#topics.set(type, active);
    else this.#topics.delete(type);
    return called;
  }

  clear(type) {
    if (type === undefined) this.#topics.clear();
    else this.#topics.delete(type);
  }

  listenerCount(type) {
    return (this.#topics.get(type) ?? []).reduce((count, entry) => count + Number(entry.active), 0);
  }
}

export class ServiceContainer {
  #values = new Map();
  #factories = new Map();

  register(token, value) {
    if (this.#values.has(token) || this.#factories.has(token)) throw new Error("Service already registered");
    this.#values.set(token, value);
    return this;
  }

  registerFactory(token, factory, options = {}) {
    if (typeof factory !== "function") throw new TypeError("factory must be a function");
    if (this.#values.has(token) || this.#factories.has(token)) throw new Error("Service already registered");
    this.#factories.set(token, { factory, singleton: options.singleton !== false });
    return this;
  }

  has(token) {
    return this.#values.has(token) || this.#factories.has(token);
  }

  get(token) {
    if (this.#values.has(token)) return this.#values.get(token);
    const definition = this.#factories.get(token);
    if (!definition) throw new Error("Unknown service: " + String(token));
    const value = definition.factory(this);
    if (definition.singleton) {
      this.#factories.delete(token);
      this.#values.set(token, value);
    }
    return value;
  }

  remove(token) {
    this.#values.delete(token);
    this.#factories.delete(token);
  }

  clear() {
    this.#values.clear();
    this.#factories.clear();
  }
}

export class EngineCore {
  constructor(options = {}) {
    const hz = options.hz ?? 60;
    if (hz !== 60 && hz !== 120 && options.fixedDelta === undefined) {
      throw new RangeError("Supported fixed frequencies are 60 Hz and 120 Hz");
    }
    this.fixedDelta = options.fixedDelta ?? 1 / hz;
    if (!(this.fixedDelta > 0)) throw new RangeError("fixedDelta must be positive");
    this.maxFrameDelta = options.maxFrameDelta ?? 0.1;
    this.maxSubSteps = options.maxSubSteps ?? 8;
    this.timeScale = options.timeScale ?? 1;
    this.accumulator = 0;
    this.simulationTime = 0;
    this.frame = 0;
    this.running = false;
    this.disposed = false;
    this.raf = 0;
    this.previousTime = 0;
    this.systems = [];
    this.modules = new Map();
    this.services = options.services ?? new ServiceContainer();
    this.events = options.events ?? new EventBus();
    this.metrics = {
      fps: 0, frameTimeMs: 0, fixedSteps: 0, frame: 0,
      simulationTime: 0, droppedTime: 0, alpha: 0, memoryBytes: null
    };
    this.onError = options.onError ?? (error => queueMicrotask(() => { throw error; }));
  }

  addSystem(system, priority = 0) {
    this.#assertAlive();
    if (typeof system !== "function") throw new TypeError("system must be a function");
    const entry = { system, priority, order: this.systems.length };
    this.systems.push(entry);
    this.systems.sort((a, b) => a.priority - b.priority || a.order - b.order);
    return () => {
      const index = this.systems.indexOf(entry);
      if (index !== -1) this.systems.splice(index, 1);
    };
  }

  registerModule(name, module) {
    this.#assertAlive();
    if (!name || !module || this.modules.has(name)) throw new Error("Invalid or duplicate module");
    this.modules.set(name, module);
    return module;
  }

  async initialize() {
    this.#assertAlive();
    for (const [name, module] of this.modules) {
      if (typeof module.initialize === "function") await module.initialize(this);
      this.events.emit("module:initialized", { name, module });
    }
  }

  async hotSwap(name, replacement) {
    this.#assertAlive();
    const previous = this.modules.get(name);
    if (!previous || !replacement) throw new Error("Module not found: " + name);
    const state = typeof previous.serialize === "function" ? await previous.serialize() : undefined;
    if (typeof previous.stop === "function") await previous.stop();
    try {
      if (typeof replacement.initialize === "function") await replacement.initialize(this);
      if (state !== undefined && typeof replacement.restore === "function") {
        await replacement.restore(state);
      }
      this.modules.set(name, replacement);
      if (this.running && typeof replacement.start === "function") await replacement.start();
      if (typeof previous.dispose === "function") await previous.dispose();
      this.events.emit("module:swapped", { name, previous, replacement });
      return replacement;
    } catch (error) {
      if (typeof replacement.dispose === "function") await replacement.dispose();
      if (typeof previous.start === "function" && this.running) await previous.start();
      throw error;
    }
  }

  setTimeScale(value) {
    if (!Number.isFinite(value) || value < 0) throw new RangeError("timeScale must be finite and non-negative");
    this.timeScale = value;
  }

  setFrequency(hz) {
    if (hz !== 60 && hz !== 120) throw new RangeError("Only 60 Hz and 120 Hz are supported");
    this.fixedDelta = 1 / hz;
    this.accumulator = Math.min(this.accumulator, this.fixedDelta);
  }

  advance(deltaSeconds, render = () => {}) {
    this.#assertAlive();
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) throw new RangeError("deltaSeconds must be non-negative");
    const raw = Math.min(deltaSeconds, this.maxFrameDelta);
    const clamped = Math.max(0, deltaSeconds - raw);
    const scaled = raw * this.timeScale;
    this.accumulator += scaled;
    let steps = 0;
    while (this.accumulator + Number.EPSILON >= this.fixedDelta && steps < this.maxSubSteps) {
      for (const entry of this.systems) {
        try {
          entry.system(this.fixedDelta, this.simulationTime, this);
        } catch (error) {
          this.onError(error);
        }
      }
      this.accumulator -= this.fixedDelta;
      this.simulationTime += this.fixedDelta;
      steps++;
    }
    if (steps === this.maxSubSteps && this.accumulator >= this.fixedDelta) {
      const retained = this.accumulator % this.fixedDelta;
      this.metrics.droppedTime += this.accumulator - retained;
      this.accumulator = retained;
    }
    this.frame++;
    const alpha = Math.min(1, this.accumulator / this.fixedDelta);
    this.metrics.frame = this.frame;
    this.metrics.frameTimeMs = raw * 1000;
    this.metrics.fps = raw > 0 ? 1 / raw : 0;
    this.metrics.fixedSteps = steps;
    this.metrics.simulationTime = this.simulationTime;
    this.metrics.alpha = alpha;
    this.metrics.droppedTime += clamped * this.timeScale;
    render(raw, alpha, this.metrics);
    this.events.emit("frame", { delta: raw, alpha, metrics: this.metrics });
    return alpha;
  }

  start(render = () => {}) {
    this.#assertAlive();
    if (this.running) return;
    if (typeof requestAnimationFrame !== "function") {
      throw new Error("requestAnimationFrame is unavailable; use advance() in this environment");
    }
    this.running = true;
    this.previousTime = performance.now();
    for (const module of this.modules.values()) {
      if (typeof module.start === "function") Promise.resolve(module.start()).catch(this.onError);
    }
    const tick = now => {
      if (!this.running) return;
      const delta = Math.max(0, (now - this.previousTime) / 1000);
      this.previousTime = now;
      try {
        this.advance(delta, render);
      } catch (error) {
        this.onError(error);
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    if (this.raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const module of this.modules.values()) {
      if (typeof module.stop === "function") Promise.resolve(module.stop()).catch(this.onError);
    }
  }

  async dispose() {
    if (this.disposed) return;
    this.stop();
    for (const module of [...this.modules.values()].reverse()) {
      if (typeof module.dispose === "function") await module.dispose();
    }
    this.modules.clear();
    this.systems.length = 0;
    this.events.clear();
    this.services.clear();
    this.disposed = true;
  }

  #assertAlive() {
    if (this.disposed) throw new Error("EngineCore has been disposed");
  }
}
