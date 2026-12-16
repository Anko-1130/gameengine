import * as THREE from 'three';
import { FrameProfiler, type MetricSummary, type ProfilerSnapshot } from './FrameProfiler';

interface DisjointTimerQueryWebGL2 {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

export interface GraphicsBenchmarkOptions {
  warmupFrames?: number;
  sampleFrames?: number;
  engineLabel?: string;
  qualityProfile?: string;
  resolutionLabel?: string;
}

export interface GraphicsBenchmarkReport {
  engine: string;
  scene: string;
  qualityProfile: string;
  resolution: string;
  gpuTimerAvailable: boolean;
  gpuSampleCount: number;
  warmupFrames: number;
  sampleFrames: number;
  capturedAt: string;
  metrics: ProfilerSnapshot;
}

/** Measures a rendering callback, with asynchronous WebGL2 GPU timer queries when supported. */
export class GraphicsBenchmarkRunner {
  readonly warmupFrames: number;
  readonly sampleFrames: number;
  readonly engineLabel: string;
  readonly qualityProfile: string;
  readonly resolutionLabel: string;

  private readonly profiler: FrameProfiler;
  private readonly previousInfoAutoReset: boolean;
  private readonly gl: WebGL2RenderingContext;
  private readonly timerExtension: DisjointTimerQueryWebGL2 | null;
  private readonly pendingQueries: Array<{ query: WebGLQuery; measured: boolean }> = [];
  private readonly gpuSamples: Float64Array;
  private gpuSampleCount = 0;
  private activeQuery: { query: WebGLQuery; measured: boolean } | null = null;
  private frameIndex = 0;
  private recordedFrames = 0;
  private disposed = false;

  constructor(private readonly renderer: THREE.WebGLRenderer, options: GraphicsBenchmarkOptions = {}) {
    this.warmupFrames = options.warmupFrames ?? 120;
    this.sampleFrames = options.sampleFrames ?? 600;
    if (!Number.isInteger(this.warmupFrames) || this.warmupFrames < 0 || this.warmupFrames > 10000 ||
        !Number.isInteger(this.sampleFrames) || this.sampleFrames < 30 || this.sampleFrames > 10000) {
      throw new RangeError('Benchmark frame counts are outside supported ranges.');
    }
    this.engineLabel = options.engineLabel ?? 'Aether';
    this.qualityProfile = options.qualityProfile ?? 'high';
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    if (typeof this.gl.beginQuery !== 'function') {
      throw new Error('GraphicsBenchmarkRunner requires a WebGL2 renderer.');
    }
    this.timerExtension = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') as
      unknown as DisjointTimerQueryWebGL2 | null;
    this.previousInfoAutoReset = renderer.info.autoReset;
    renderer.info.autoReset = false;
    const drawingBufferSize = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.resolutionLabel = options.resolutionLabel ??
      `${Math.round(drawingBufferSize.x)}x${Math.round(drawingBufferSize.y)}`;
    this.profiler = new FrameProfiler(this.sampleFrames);
    this.gpuSamples = new Float64Array(this.sampleFrames);
  }

  get gpuTimerAvailable(): boolean { return this.timerExtension !== null; }

  get progress(): {
    warmupFrames: number;
    completedWarmupFrames: number;
    sampleFrames: number;
    recordedFrames: number;
    complete: boolean;
  } {
    return {
      warmupFrames: this.warmupFrames,
      completedWarmupFrames: Math.min(this.frameIndex, this.warmupFrames),
      sampleFrames: this.sampleFrames,
      recordedFrames: this.recordedFrames,
      complete: this.recordedFrames >= this.sampleFrames,
    };
  }

  get snapshot(): ProfilerSnapshot { return this.profiler.snapshot(); }

  measureFrame(render: () => void, scene?: THREE.Scene): void {
    if (this.disposed) throw new Error('Benchmark runner has been disposed.');
    if (this.recordedFrames >= this.sampleFrames) return;
    this.renderer.info.reset();
    const start = performance.now();
    this.beginGpuQuery();
    try {
      render();
    } finally {
      const cpuFrameMs = Math.max(0, performance.now() - start);
      this.endGpuQuery();
      this.pollGpuQueries();
      this.frameIndex++;
      if (this.frameIndex > this.warmupFrames) {
        let visibleObjects = 0;
        scene?.traverseVisible(object => {
          if ((object as THREE.Mesh).isMesh ||
              (object as THREE.Line).isLine ||
              (object as THREE.Points).isPoints) visibleObjects++;
        });
        this.profiler.record({
          cpuFrameMs,
          drawCalls: this.renderer.info.render.calls,
          triangles: this.renderer.info.render.triangles,
          geometries: this.renderer.info.memory.geometries,
          textures: this.renderer.info.memory.textures,
          visibleObjects,
          submittedObjects: this.renderer.info.render.calls,
        });
        this.recordedFrames++;
      }
      this.renderer.info.reset();
    }
  }

  createReport(): GraphicsBenchmarkReport {
    if (this.recordedFrames < 1) throw new Error('No measured frames have been recorded.');
    this.pollGpuQueries();
    const metrics = this.profiler.snapshot();
    metrics.gpuFrameMs = summarizeGpuFrameTimes(this.gpuSamples.subarray(0, this.gpuSampleCount));
    return {
      engine: this.engineLabel,
      scene: 'Aether Graphics Benchmark - PBR GI Interior',
      qualityProfile: this.qualityProfile,
      resolution: this.resolutionLabel,
      gpuTimerAvailable: this.gpuTimerAvailable,
      gpuSampleCount: this.gpuSampleCount,
      warmupFrames: this.warmupFrames,
      sampleFrames: this.recordedFrames,
      capturedAt: new Date().toISOString(),
      metrics,
    };
  }

  exportJSON(): string { return JSON.stringify(this.createReport(), null, 2); }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.activeQuery) {
      if (this.timerExtension) this.gl.endQuery(this.timerExtension.TIME_ELAPSED_EXT);
      this.gl.deleteQuery(this.activeQuery.query);
      this.activeQuery = null;
    }
    for (const entry of this.pendingQueries) this.gl.deleteQuery(entry.query);
    this.pendingQueries.length = 0;
    this.renderer.info.reset();
    this.renderer.info.autoReset = this.previousInfoAutoReset;
  }

  private beginGpuQuery(): void {
    if (!this.timerExtension || this.activeQuery ||
        this.gl.getParameter(this.timerExtension.GPU_DISJOINT_EXT)) return;
    const query = this.gl.createQuery();
    if (!query) return;
    this.gl.beginQuery(this.timerExtension.TIME_ELAPSED_EXT, query);
    this.activeQuery = { query, measured: this.frameIndex >= this.warmupFrames };
  }

  private endGpuQuery(): void {
    if (!this.timerExtension || !this.activeQuery) return;
    this.gl.endQuery(this.timerExtension.TIME_ELAPSED_EXT);
    this.pendingQueries.push(this.activeQuery);
    this.activeQuery = null;
  }

  private pollGpuQueries(): void {
    if (!this.timerExtension || this.pendingQueries.length === 0) return;
    if (this.gl.getParameter(this.timerExtension.GPU_DISJOINT_EXT)) {
      for (const entry of this.pendingQueries) this.gl.deleteQuery(entry.query);
      this.pendingQueries.length = 0;
      return;
    }
    for (let index = 0; index < this.pendingQueries.length;) {
      const entry = this.pendingQueries[index];
      const query = entry.query;
      if (!this.gl.getQueryParameter(query, this.gl.QUERY_RESULT_AVAILABLE)) {
        index++;
        continue;
      }
      const nanoseconds = this.gl.getQueryParameter(query, this.gl.QUERY_RESULT) as number;
      this.gl.deleteQuery(query);
      this.pendingQueries.splice(index, 1);
      if (entry.measured && Number.isFinite(nanoseconds) && nanoseconds >= 0 && this.gpuSampleCount < this.gpuSamples.length) {
        this.gpuSamples[this.gpuSampleCount++] = nanoseconds / 1_000_000;
      }
    }
  }
}


/** Summarizes only completed, valid asynchronous GPU timer-query samples. */
export function summarizeGpuFrameTimes(samples: ArrayLike<number>): MetricSummary | null {
  const values = Array.from({ length: samples.length }, (_, index) => samples[index])
    .filter((value): value is number => Number.isFinite(value) && value >= 0)
    .sort((a, b) => a - b);
  if (values.length === 0) return null;
  const percentile = (p: number): number =>
    values[Math.min(values.length - 1, Math.ceil(p * values.length) - 1)];
  return {
    average: values.reduce((sum, value) => sum + value, 0) / values.length,
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    min: values[0],
    max: values[values.length - 1],
  };
}

export function graphicsBenchmarkReportsToCSV(reports: readonly GraphicsBenchmarkReport[]): string {
  const columns = [
    'engine', 'scene', 'qualityProfile', 'resolution', 'gpuTimerAvailable', 'gpuSampleCount', 'sampleFrames',
    'cpuAvgMs', 'cpuP50Ms', 'cpuP95Ms', 'cpuP99Ms', 'gpuAvgMs', 'gpuP50Ms', 'gpuP95Ms',
    'averageFps', 'drawCalls', 'triangles', 'geometries', 'textures', 'visibleObjects',
  ];
  const quote = (value: string | number | boolean | null): string => {
    const text = value === null ? '' : String(value);
    return `"${text.replaceAll('"', '""')}"`;
  };
  const rows = reports.map(report => {
    const metrics = report.metrics;
    return [
      report.engine, report.scene, report.qualityProfile, report.resolution,
      report.gpuTimerAvailable, report.gpuSampleCount, report.sampleFrames,
      metrics.cpuFrameMs.average, metrics.cpuFrameMs.p50, metrics.cpuFrameMs.p95,
      metrics.cpuFrameMs.p99, metrics.gpuFrameMs?.average ?? null,
      metrics.gpuFrameMs?.p50 ?? null, metrics.gpuFrameMs?.p95 ?? null,
      metrics.averageFps, metrics.averageDrawCalls, metrics.averageTriangles,
      metrics.averageGeometries, metrics.averageTextures, metrics.averageVisibleObjects,
    ].map(quote).join(',');
  });
  return [columns.map(quote).join(','), ...rows].join('\n');
}
