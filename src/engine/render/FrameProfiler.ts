export interface FrameSample {
  cpuFrameMs: number;
  gpuFrameMs?: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  visibleObjects?: number;
  submittedObjects?: number;
}

export interface MetricSummary {
  average: number;
  p50: number;
  p95: number;
  p99: number;
  min: number;
  max: number;
}

export interface ProfilerSnapshot {
  frameCount: number;
  cpuFrameMs: MetricSummary;
  gpuFrameMs: MetricSummary | null;
  averageFps: number;
  averageDrawCalls: number;
  averageTriangles: number;
  averageGeometries: number;
  averageTextures: number;
  averageVisibleObjects: number | null;
}

/** Fixed-capacity rolling profiler; no per-frame arrays are allocated while recording. */
export class FrameProfiler {
  private readonly samples: Array<FrameSample | undefined>;
  private cursor = 0;
  private count = 0;

  constructor(readonly capacity = 600) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100_000) {
      throw new RangeError('Profiler capacity must be an integer from 1 to 100000.');
    }
    this.samples = new Array(capacity);
  }

  record(sample: FrameSample): void {
    if (!Number.isFinite(sample.cpuFrameMs) || sample.cpuFrameMs < 0) throw new RangeError('cpuFrameMs must be non-negative.');
    if (sample.gpuFrameMs !== undefined && (!Number.isFinite(sample.gpuFrameMs) || sample.gpuFrameMs < 0)) {
      throw new RangeError('gpuFrameMs must be non-negative.');
    }
    for (const value of [sample.drawCalls, sample.triangles, sample.geometries, sample.textures]) {
      if (!Number.isFinite(value) || value < 0) throw new RangeError('Profiler counters must be non-negative.');
    }
    this.samples[this.cursor] = { ...sample };
    this.cursor = (this.cursor + 1) % this.capacity;
    this.count = Math.min(this.count + 1, this.capacity);
  }

  snapshot(): ProfilerSnapshot {
    const active: FrameSample[] = [];
    for (let i = 0; i < this.count; i++) {
      const index = (this.cursor - this.count + i + this.capacity) % this.capacity;
      const sample = this.samples[index];
      if (sample) active.push(sample);
    }

    const average = (select: (sample: FrameSample) => number | undefined): number | null => {
      let total = 0;
      let values = 0;
      for (const sample of active) {
        const value = select(sample);
        if (value === undefined) continue;
        total += value;
        values++;
      }
      return values ? total / values : null;
    };

    const summary = (select: (sample: FrameSample) => number | undefined): MetricSummary | null => {
      const values = active.map(select).filter((value): value is number => value !== undefined).sort((a, b) => a - b);
      if (!values.length) return null;
      const percentile = (p: number): number => values[Math.min(values.length - 1, Math.ceil(p * values.length) - 1)];
      return {
        average: values.reduce((sum, value) => sum + value, 0) / values.length,
        p50: percentile(0.5),
        p95: percentile(0.95),
        p99: percentile(0.99),
        min: values[0],
        max: values[values.length - 1],
      };
    };

    const cpuFrameMs = summary(sample => sample.cpuFrameMs);
    if (!cpuFrameMs) {
      return {
        frameCount: 0,
        cpuFrameMs: { average: 0, p50: 0, p95: 0, p99: 0, min: 0, max: 0 },
        gpuFrameMs: null,
        averageFps: 0,
        averageDrawCalls: 0,
        averageTriangles: 0,
        averageGeometries: 0,
        averageTextures: 0,
        averageVisibleObjects: null,
      };
    }

    return {
      frameCount: active.length,
      cpuFrameMs,
      gpuFrameMs: summary(sample => sample.gpuFrameMs),
      averageFps: cpuFrameMs.average > 0 ? 1000 / cpuFrameMs.average : 0,
      averageDrawCalls: average(sample => sample.drawCalls) ?? 0,
      averageTriangles: average(sample => sample.triangles) ?? 0,
      averageGeometries: average(sample => sample.geometries) ?? 0,
      averageTextures: average(sample => sample.textures) ?? 0,
      averageVisibleObjects: average(sample => sample.visibleObjects),
    };
  }

  clear(): void {
    this.samples.fill(undefined);
    this.cursor = 0;
    this.count = 0;
  }
}
