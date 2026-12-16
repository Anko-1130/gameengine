export interface RadianceBudgetGovernorOptions {
  targetFps?: number;
  minRenderScale?: number;
  maxRenderScale?: number;
  attackSeconds?: number;
  releaseSeconds?: number;
}

export interface RadianceBudgetTelemetry {
  /** Wall-clock frame interval supplied by the host animation loop. */
  frameIntervalMs?: number;
  /** CPU submission/update time measured by the engine. */
  cpuFrameMs: number;
  /** Optional asynchronous GPU timer-query result. */
  gpuFrameMs?: number;
  /** Normalized [0, 1] camera movement magnitude. */
  cameraMotion?: number;
  /** Normalized [0, 1] scene-change/disocclusion signal. */
  sceneChange?: number;
  disocclusion?: number;
  /** Confidence in temporally reused GI, where 1 is fully reliable. */
  giHistoryConfidence?: number;
  /** Normalized projected coverage / importance signals. */
  vegetationCoverage?: number;
  lightingComplexity?: number;
  volumetricCoverage?: number;
}

export interface RadianceBudgetPlan {
  targetFrameMs: number;
  predictedFrameMs: number;
  measurementConfidence: number;
  pressure: number;
  /** 0 = no pressure, 1 = severe sustained pressure. */
  renderScale: number;
  giRayCount: number;
  giStepCount: number;
  giHistoryWeight: number;
  vegetationDensityScale: number;
  volumetricSamples: number;
  /** Number of queued probe captures allowed this frame. */
  giCaptureBudget: number;
  /** Number of expensive reflection-probe PMREM refreshes allowed this frame. */
  reflectionUpdateBudget: number;
}

/**
 * AETHER Radiance Budget Governor (ARBG).
 *
 * Coordinates render resolution, SSGI sampling/history, foliage density,
 * volumetric sampling and background lighting work under one frame-time
 * budget. It deliberately uses interpretable signals and deterministic
 * heuristics rather than a platform-specific ML or GPU API, so it can drive
 * both the WebGL2 fallback and optional WebGPU paths.
 *
 * The governor is a policy layer: render systems remain responsible for
 * applying the returned plan to their own resources.
 */
export class RadianceBudgetGovernor {
  readonly targetFps: number;
  readonly targetFrameMs: number;
  readonly minRenderScale: number;
  readonly maxRenderScale: number;
  readonly attackSeconds: number;
  readonly releaseSeconds: number;

  private fastFrameMs = 1000 / 60;
  private slowFrameMs = 1000 / 60;
  private pressure = 0;
  private hasSample = false;
  private plan: RadianceBudgetPlan;

  constructor(options: RadianceBudgetGovernorOptions = {}) {
    this.targetFps = options.targetFps ?? 60;
    if (!Number.isFinite(this.targetFps) || this.targetFps <= 0 || this.targetFps > 1000) {
      throw new RangeError('Radiance budget targetFps must be in (0, 1000].');
    }
    this.targetFrameMs = 1000 / this.targetFps;
    this.minRenderScale = options.minRenderScale ?? 0.75;
    this.maxRenderScale = options.maxRenderScale ?? 1;
    if (!Number.isFinite(this.minRenderScale) || !Number.isFinite(this.maxRenderScale) ||
        this.minRenderScale <= 0 || this.maxRenderScale > 2 ||
        this.minRenderScale > this.maxRenderScale) {
      throw new RangeError('Radiance budget render scale range is invalid.');
    }
    this.attackSeconds = options.attackSeconds ?? 0.24;
    this.releaseSeconds = options.releaseSeconds ?? 1.15;
    if (!Number.isFinite(this.attackSeconds) || this.attackSeconds <= 0 ||
        !Number.isFinite(this.releaseSeconds) || this.releaseSeconds <= 0) {
      throw new RangeError('Radiance budget response times must be positive.');
    }
    this.plan = this.makePlan(0, this.targetFrameMs, 0.35, 0, 1, 0.35, 0.35);
  }

  get currentPlan(): RadianceBudgetPlan {
    return { ...this.plan };
  }

  update(deltaSeconds: number, telemetry: RadianceBudgetTelemetry): RadianceBudgetPlan {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) {
      throw new RangeError('Radiance budget deltaSeconds must be finite and non-negative.');
    }
    this.validateTelemetry(telemetry);

    const frameInterval = telemetry.frameIntervalMs ?? 0;
    const gpu = telemetry.gpuFrameMs ?? 0;
    const observed = Math.max(
      telemetry.cpuFrameMs,
      frameInterval,
      gpu,
    );
    const sample = observed > 0 ? observed : this.targetFrameMs;
    const dt = Math.max(deltaSeconds, 1 / 240);
    const fastAlpha = 1 - Math.exp(-dt / 0.22);
    const slowAlpha = 1 - Math.exp(-dt / 1.4);

    if (!this.hasSample) {
      this.fastFrameMs = sample;
      this.slowFrameMs = sample;
      this.hasSample = true;
    } else {
      this.fastFrameMs += (sample - this.fastFrameMs) * fastAlpha;
      this.slowFrameMs += (sample - this.slowFrameMs) * slowAlpha;
    }

    // Use the slower of the fast and slow estimators so a short hitch is
    // noticed promptly, while sustained pressure remains visible after it.
    const predictedFrameMs = Math.max(this.fastFrameMs, this.slowFrameMs);
    const ratio = predictedFrameMs / this.targetFrameMs;
    const targetPressure = clamp((ratio - 1.03) / 0.45, 0, 1);
    const response = targetPressure > this.pressure
      ? 1 - Math.exp(-dt / this.attackSeconds)
      : 1 - Math.exp(-dt / this.releaseSeconds);
    this.pressure = clamp(this.pressure + (targetPressure - this.pressure) * response, 0, 1);

    const giConfidence = clamp(telemetry.giHistoryConfidence ?? 0.7, 0, 1);
    const vegetationCoverage = clamp(telemetry.vegetationCoverage ?? 0.35, 0, 1);
    const lightingComplexity = clamp(telemetry.lightingComplexity ?? 0.35, 0, 1);
    const volumetricCoverage = clamp(telemetry.volumetricCoverage ?? 0.25, 0, 1);
    const motionRisk = Math.max(
      clamp(telemetry.cameraMotion ?? 0, 0, 1),
      clamp(telemetry.sceneChange ?? 0, 0, 1),
      clamp(telemetry.disocclusion ?? 0, 0, 1),
    );

    const measurementConfidence = telemetry.gpuFrameMs !== undefined
      ? 1
      : frameInterval > 0 ? 0.78 : 0.38;

    this.plan = this.makePlan(
      this.pressure,
      predictedFrameMs,
      measurementConfidence,
      motionRisk,
      giConfidence,
      vegetationCoverage,
      lightingComplexity,
      volumetricCoverage,
    );
    return { ...this.plan };
  }

  reset(): void {
    this.fastFrameMs = this.targetFrameMs;
    this.slowFrameMs = this.targetFrameMs;
    this.pressure = 0;
    this.hasSample = false;
    this.plan = this.makePlan(0, this.targetFrameMs, 0.35, 0, 1, 0.35, 0.35);
  }

  private makePlan(
    pressure: number,
    predictedFrameMs: number,
    measurementConfidence: number,
    motionRisk: number,
    giConfidence: number,
    vegetationCoverage: number,
    lightingComplexity: number,
    volumetricCoverage = 0.25,
  ): RadianceBudgetPlan {
    const giPriority = clamp(0.35 + (1 - giConfidence) * 0.35 +
      lightingComplexity * 0.2 + motionRisk * 0.1, 0, 1);
    const foliagePriority = clamp(0.3 + vegetationCoverage * 0.5 + motionRisk * 0.2, 0, 1);
    const fogPriority = clamp(0.25 + volumetricCoverage * 0.55 + lightingComplexity * 0.2, 0, 1);

    // Spend quality on the systems with the strongest current visual demand.
    const giRelief = pressure * (0.78 - giPriority * 0.34);
    const foliageRelief = pressure * (0.68 - foliagePriority * 0.26);
    const fogRelief = pressure * (0.72 - fogPriority * 0.3);

    const renderScale = quantize(clamp(
      this.maxRenderScale - pressure * 0.22,
      this.minRenderScale,
      this.maxRenderScale,
    ), 0.05);

    return {
      targetFrameMs: this.targetFrameMs,
      predictedFrameMs,
      measurementConfidence,
      pressure,
      renderScale,
      giRayCount: clampInteger(Math.round(8 - giRelief * 6), 2, 8),
      giStepCount: clampInteger(Math.round(16 - giRelief * 11), 5, 16),
      // Unreliable history is trusted less during motion and disocclusion.
      giHistoryWeight: quantize(clamp(
        0.48 + giConfidence * 0.42 - motionRisk * 0.38,
        0.16,
        0.93,
      ), 0.01),
      vegetationDensityScale: quantize(clamp(1 - foliageRelief * 0.58, 0.42, 1), 0.05),
      volumetricSamples: clampInteger(
        Math.round((40 - fogRelief * 28) / 4) * 4,
        8,
        40,
      ),
      // Expensive background work is deferred first under load.
      giCaptureBudget: pressure >= 0.92 ? 0 : 1,
      reflectionUpdateBudget: pressure >= 0.5 ? 0 : 1,
    };
  }

  private validateTelemetry(telemetry: RadianceBudgetTelemetry): void {
    if (!telemetry || typeof telemetry !== 'object') {
      throw new TypeError('Radiance budget telemetry is required.');
    }
    const values: Array<[keyof RadianceBudgetTelemetry, number | undefined]> = [
      ['cpuFrameMs', telemetry.cpuFrameMs],
      ['frameIntervalMs', telemetry.frameIntervalMs],
      ['gpuFrameMs', telemetry.gpuFrameMs],
      ['cameraMotion', telemetry.cameraMotion],
      ['sceneChange', telemetry.sceneChange],
      ['disocclusion', telemetry.disocclusion],
      ['giHistoryConfidence', telemetry.giHistoryConfidence],
      ['vegetationCoverage', telemetry.vegetationCoverage],
      ['lightingComplexity', telemetry.lightingComplexity],
      ['volumetricCoverage', telemetry.volumetricCoverage],
    ];
    if (!Number.isFinite(telemetry.cpuFrameMs) || telemetry.cpuFrameMs < 0) {
      throw new RangeError('Radiance budget cpuFrameMs must be non-negative.');
    }
    for (const [name, value] of values) {
      if (value === undefined) continue;
      if (!Number.isFinite(value) || value < 0) {
        throw new RangeError(`Radiance budget ${name} must be finite and non-negative.`);
      }
      if (name !== 'cpuFrameMs' && name !== 'frameIntervalMs' && name !== 'gpuFrameMs' && value > 1) {
        throw new RangeError(`Radiance budget ${name} must be in [0, 1].`);
      }
    }
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampInteger(value: number, min: number, max: number): number {
  return Math.round(clamp(value, min, max));
}

function quantize(value: number, step: number): number {
  return Math.round(value / step) * step;
}
