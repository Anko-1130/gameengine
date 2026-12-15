import { Scene } from './Scene';

export interface EngineOptions {
  fixedDelta?: number;
  maxFrameDelta?: number;
  maxSubSteps?: number;
  timeScale?: number;
}

export type FixedUpdateSystem = (deltaSeconds: number) => void;

export class Engine {
  scene = new Scene();
  private running = false;
  private disposed = false;
  private previous = 0;
  private accumulator = 0;
  private frame = 0;
  private raf = 0;
  private timeScale: number;
  private readonly fixedSystems = new Set<FixedUpdateSystem>();
  readonly metrics = { fps: 0, delta: 0, frame: 0, fixedSteps: 0 };

  constructor(private readonly options: EngineOptions = {}) {
    this.timeScale = options.timeScale ?? 1;
  }

  addFixedUpdateSystem(system: FixedUpdateSystem): () => void {
    if (this.disposed) throw new Error('Cannot register systems on a disposed engine.');
    this.fixedSystems.add(system);
    return () => this.fixedSystems.delete(system);
  }

  setTimeScale(scale: number): void {
    this.timeScale = Math.max(0, scale);
  }

  start(onFrame: (delta: number, alpha: number) => void): void {
    if (this.disposed) throw new Error('Cannot start a disposed engine.');
    if (this.running) return;
    this.running = true;
    this.previous = performance.now();
    const tick = (now: number) => {
      if (!this.running) return;
      const raw = Math.min((now - this.previous) / 1000, this.options.maxFrameDelta ?? 0.1);
      this.previous = now;
      const scaled = raw * this.timeScale;
      const fixed = this.options.fixedDelta ?? 1 / 60;
      const maxSteps = this.options.maxSubSteps ?? 5;
      this.metrics.delta = raw;
      this.metrics.fps = raw > 0 ? 1 / raw : 0;
      this.metrics.frame = ++this.frame;
      this.accumulator += scaled;
      let steps = 0;
      while (this.accumulator >= fixed && steps < maxSteps) {
        this.scene.update(fixed);
        for (const system of this.fixedSystems) system(fixed);
        this.accumulator -= fixed;
        steps++;
      }
      if (steps === maxSteps && this.accumulator >= fixed) this.accumulator %= fixed;
      this.metrics.fixedSteps = steps;
      onFrame(raw, this.accumulator / fixed);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop(): void {
    this.running = false;
    if (this.raf !== 0 && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.raf);
    }
    this.raf = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.scene.dispose();
    this.fixedSystems.clear();
    this.disposed = true;
  }

  get isRunning(): boolean { return this.running; }
  get isDisposed(): boolean { return this.disposed; }
}
