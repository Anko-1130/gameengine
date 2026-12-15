import { Scene } from './Scene';
export interface EngineOptions { fixedDelta?: number; maxFrameDelta?: number; }
export class Engine {
  scene = new Scene();
  private running = false;
  private previous = 0;
  private accumulator = 0;
  private frame = 0;
  private raf = 0;
  readonly metrics = { fps: 0, delta: 0, frame: 0 };
  constructor(private readonly options: EngineOptions = {}) {}
  start(onFrame: (delta: number, alpha: number) => void): void {
    if (this.running) return;
    this.running = true; this.previous = performance.now();
    const tick = (now: number) => {
      if (!this.running) return;
      const raw = Math.min((now-this.previous)/1000, this.options.maxFrameDelta ?? .1);
      this.previous = now; this.metrics.delta = raw; this.metrics.fps = raw > 0 ? 1/raw : 0; this.metrics.frame = ++this.frame;
      const fixed = this.options.fixedDelta ?? 1/60; this.accumulator += raw;
      while (this.accumulator >= fixed) { this.scene.update(fixed); this.accumulator -= fixed; }
      onFrame(raw, this.accumulator/fixed); this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  stop(): void { this.running = false; cancelAnimationFrame(this.raf); }
  get isRunning(): boolean { return this.running; }
}
