import { describe, expect, it } from 'vitest';
import { graphicsBenchmarkReportsToCSV, summarizeGpuFrameTimes, type GraphicsBenchmarkReport } from './GraphicsBenchmarkRunner';

describe('summarizeGpuFrameTimes', () => {
  it('summarizes only completed valid asynchronous GPU samples', () => {
    expect(summarizeGpuFrameTimes([7, 5, 9, Number.NaN, -1])).toEqual({ average: 7, p50: 7, p95: 9, p99: 9, min: 5, max: 9 });
    expect(summarizeGpuFrameTimes([])).toBeNull();
  });
});

describe('graphicsBenchmarkReportsToCSV', () => {
  it('exports comparable CPU/GPU percentiles and quotes CSV fields', () => {
    const report: GraphicsBenchmarkReport = {
      engine: 'Aether, local',
      scene: 'PBR GI Interior',
      qualityProfile: 'high',
      resolution: '1920x1080',
      gpuTimerAvailable: true,
      gpuSampleCount: 600,
      warmupFrames: 120,
      sampleFrames: 600,
      capturedAt: '2026-12-16T00:00:00.000Z',
      metrics: {
        frameCount: 600,
        cpuFrameMs: { average: 12, p50: 11, p95: 16, p99: 18, min: 8, max: 22 },
        gpuFrameMs: { average: 7, p50: 6.8, p95: 9, p99: 10, min: 5, max: 12 },
        averageFps: 83.333,
        averageDrawCalls: 120,
        averageTriangles: 750000,
        averageGeometries: 90,
        averageTextures: 42,
        averageVisibleObjects: 76,
      },
    };
    const csv = graphicsBenchmarkReportsToCSV([report]);
    expect(csv).toContain('"engine","scene"');
    expect(csv).toContain('"Aether, local"');
    expect(csv).toContain('"12","11","16","18","7","6.8","9"');
    expect(csv).toContain('"true","600","600"');
    expect(csv.split('\n')).toHaveLength(2);
  });

  it('leaves GPU columns empty when no GPU timer data is available', () => {
    const report: GraphicsBenchmarkReport = {
      engine: 'Aether',
      scene: 'PBR GI Interior',
      qualityProfile: 'balanced',
      resolution: '1280x720',
      gpuTimerAvailable: false,
      gpuSampleCount: 0,
      warmupFrames: 30,
      sampleFrames: 30,
      capturedAt: '2026-12-16T00:00:00.000Z',
      metrics: {
        frameCount: 30,
        cpuFrameMs: { average: 20, p50: 20, p95: 22, p99: 23, min: 18, max: 24 },
        gpuFrameMs: null,
        averageFps: 50,
        averageDrawCalls: 20,
        averageTriangles: 1000,
        averageGeometries: 2,
        averageTextures: 3,
        averageVisibleObjects: 10,
      },
    };
    const row = graphicsBenchmarkReportsToCSV([report]).split('\n')[1];
    expect(row).toContain('"false"');
    expect(row.split(',').slice(10, 13)).toEqual(['""', '""', '""']);
  });
});
