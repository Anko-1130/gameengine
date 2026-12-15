export interface AdaptiveResolutionOptions {
  targetFps?: number;
  minScale?: number;
  maxScale?: number;
  step?: number;
  sampleWindowSeconds?: number;
  hysteresisRatio?: number;
  minimumChangeIntervalSeconds?: number;
}

/**
 * CPU-side frame-time controller for internal render resolution.
 * It deliberately uses a sampling window and hysteresis to avoid oscillation.
 */
export class AdaptiveResolutionController {
  readonly targetFps: number;
  readonly minScale: number;
  readonly maxScale: number;
  readonly step: number;
  readonly sampleWindowSeconds: number;
  readonly hysteresisRatio: number;
  readonly minimumChangeIntervalSeconds: number;

  lastMeasuredFps = 0;
  private sampleElapsed = 0;
  private sampleFrames = 0;
  private sinceLastChange = Number.POSITIVE_INFINITY;

  constructor(options: AdaptiveResolutionOptions = {}) {
    this.targetFps = options.targetFps ?? 60;
    this.minScale = options.minScale ?? 0.65;
    this.maxScale = options.maxScale ?? 1;
    this.step = options.step ?? 0.05;
    this.sampleWindowSeconds = options.sampleWindowSeconds ?? 0.75;
    this.hysteresisRatio = options.hysteresisRatio ?? 0.08;
    this.minimumChangeIntervalSeconds = options.minimumChangeIntervalSeconds ?? 1;

    if (!Number.isFinite(this.targetFps) || this.targetFps <= 0) throw new RangeError('targetFps must be positive.');
    if (!Number.isFinite(this.minScale) || !Number.isFinite(this.maxScale) || this.minScale <= 0 || this.maxScale < this.minScale) {
      throw new RangeError('Invalid adaptive resolution scale range.');
    }
    if (!Number.isFinite(this.step) || this.step <= 0) throw new RangeError('step must be positive.');
    if (!Number.isFinite(this.sampleWindowSeconds) || this.sampleWindowSeconds <= 0) throw new RangeError('sampleWindowSeconds must be positive.');
    if (!Number.isFinite(this.hysteresisRatio) || this.hysteresisRatio < 0 || this.hysteresisRatio >= 1) {
      throw new RangeError('hysteresisRatio must be in [0, 1).');
    }
    if (!Number.isFinite(this.minimumChangeIntervalSeconds) || this.minimumChangeIntervalSeconds < 0) {
      throw new RangeError('minimumChangeIntervalSeconds must be non-negative.');
    }
  }

  update(deltaSeconds: number, currentScale: number): number {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return this.clampScale(currentScale);

    this.sampleElapsed += deltaSeconds;
    this.sampleFrames += 1;
    this.sinceLastChange += deltaSeconds;
    if (this.sampleElapsed + 1e-6 < this.sampleWindowSeconds) return this.clampScale(currentScale);

    this.lastMeasuredFps = this.sampleFrames / this.sampleElapsed;
    this.sampleElapsed = 0;
    this.sampleFrames = 0;

    if (this.sinceLastChange < this.minimumChangeIntervalSeconds) return this.clampScale(currentScale);

    const lowThreshold = this.targetFps * (1 - this.hysteresisRatio);
    const highThreshold = this.targetFps * (1 + this.hysteresisRatio);
    const scale = this.clampScale(currentScale);
    let next = scale;

    if (this.lastMeasuredFps < lowThreshold) next = Math.max(this.minScale, scale - this.step);
    else if (this.lastMeasuredFps > highThreshold) next = Math.min(this.maxScale, scale + this.step);

    if (next !== scale) this.sinceLastChange = 0;
    return next;
  }

  private clampScale(scale: number): number {
    if (!Number.isFinite(scale)) return this.maxScale;
    return Math.min(this.maxScale, Math.max(this.minScale, scale));
  }
}
