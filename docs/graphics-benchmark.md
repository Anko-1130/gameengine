# Aether Graphics Benchmark

## Scene

createGraphicsBenchmarkScene(scene) builds a deterministic PBR interior with a room shell, red/blue wall panels for diffuse color bleeding, nine metallic/dielectric spheres spanning roughness 0.06–0.98, a repeated reflective corridor, 360 seeded instanced leaves with wind and a thickness map, directional/point/spot lighting, and an emissive strip.

The scene builder fixes geometry, placements, material constants, and the random seed. For Unity HDRP and Unreal, import/recreate the same geometry and textures and configure each renderer's native GI, reflection, shadow, and foliage subsurface systems. Keep the content identical; document any material conversion that cannot be represented identically.

## Measurement protocol

1. Use the same physical machine, GPU, driver, OS, display mode, and power profile. Close background GPU workloads.
2. Use a fixed output resolution (default target 1920x1080), render scale 1.0, and disable dynamic resolution and VSync for throughput tests.
3. Fix the quality tier and record GI, reflection, shadow, and foliage settings separately; preset names are not equivalent across engines.
4. Warm up for 120 frames, then record 600 frames. Repeat at least three runs and report median run results.
5. Compare CPU frame time and p50/p95/p99, GPU frame time and p50/p95/p99, average FPS, draw calls, triangles, geometries, and textures.
6. Capture identical camera transforms and scene states. Compare linear/HDR captures before tone mapping where possible, then final display-referred images with matched exposure and output transforms.

GraphicsBenchmarkRunner measures a supplied render callback and reads WebGL2 EXT_disjoint_timer_query_webgl2 results asynchronously. Only completed, valid queries contribute to GPU statistics; `gpuSampleCount` reports how many samples were actually collected. If GPU timer queries are unavailable or disjoint, GPU fields remain empty rather than being inferred from CPU time. graphicsBenchmarkReportsToCSV exports a common CSV format.

## ARBG comparison mode

For a fixed-quality baseline, call engineRenderer.setRadianceBudgetGovernorEnabled(false) and record the chosen quality profile. For an adaptive run, enable ARBG, use the same scene/camera path, and record engineRenderer.radianceBudgetMetrics alongside the normal benchmark report. Supply completed GPU timer-query samples with reportGpuFrameTimeMs() only when they are valid; do not substitute CPU time for GPU time.

Report both runs separately. The adaptive run may change render scale and subsystem quality, so compare its output images as well as frame-time percentiles. ARBG does not by itself prove equivalent image quality at a lower cost.

## Interpretation limits

- The runner measures Aether only. CI does not run a physical GPU benchmark.
- Unity HDRP and Unreal must be measured on the same target machine using their installed runtimes; this repository cannot execute those runtimes in CI.
- Fair comparisons require identical imported scene assets and matched settings. Publish both exact settings and image/performance results.
- Temporal SSGI reprojects camera motion but does not yet have per-object motion vectors; moving objects can still produce temporal artifacts.
- Volumetric fog is an optional depth-aware screen-space ray-march pass. It supports height density and Henyey-Greenstein phase scattering, but it is not a froxel volume, has no volumetric shadow injection, and requires the deferred depth buffer.
- GI probe volume captures are queued progressively. Wait until readyProbeCount equals probeCount before measuring.
- Box-projected reflection probes currently use world-axis-aligned boxes; oriented rotated boxes are not yet supported.

## Aether run example

Set the canvas CSS size before constructing the renderer. Then call `resize()` to update the drawing buffer and deferred targets. The report records the actual drawing-buffer resolution unless an explicit label is supplied.

```ts
import * as THREE from 'three';
import { EngineRenderer } from '../engine/render/Renderer';
import { Scene as AetherScene } from '../engine/core/Scene';
import { Transform } from '../engine/components/Transform';
import { ReflectionProbeComponent } from '../engine/components/ReflectionProbeComponent';
import { GIProbeVolume } from '../engine/render/GIProbeVolume';
import { GraphicsBenchmarkRunner, graphicsBenchmarkReportsToCSV } from '../engine/render/GraphicsBenchmarkRunner';
import { createGraphicsBenchmarkScene } from '../engine/render/GraphicsBenchmarkScene';

const canvas = document.querySelector<HTMLCanvasElement>('#engine-canvas');
if (!canvas) throw new Error('Missing #engine-canvas');
canvas.style.width = '1920px';
canvas.style.height = '1080px';
const engineRenderer = new EngineRenderer(canvas);
engineRenderer.resize();
engineRenderer.setQuality('high');
engineRenderer.setDeferredGBufferEnabled(true);

const benchmarkScene = createGraphicsBenchmarkScene(engineRenderer.world);
engineRenderer.camera.position.set(0, 4.5, 21);
engineRenderer.camera.lookAt(0, 2.2, -5);
engineRenderer.transformControls.getHelper().visible = false;

const volume = new GIProbeVolume({
  bounds: new THREE.Box3(
    new THREE.Vector3(-12, 0.2, -10),
    new THREE.Vector3(12, 5.5, -1),
  ),
  spacing: 4,
  captureResolution: 32,
});
engineRenderer.setGIProbeVolume(volume);

const runner = new GraphicsBenchmarkRunner(engineRenderer.renderer, {
  engineLabel: 'Aether',
  qualityProfile: 'high',
  warmupFrames: 120,
  sampleFrames: 600,
});

function renderFrame(deltaSeconds: number): boolean {
  runner.measureFrame(
    () => engineRenderer.render(deltaSeconds),
    engineRenderer.world,
  );
  return runner.progress.complete;
}

// After 120 warmup + 600 measured frames:
const json = runner.exportJSON();
const csv = graphicsBenchmarkReportsToCSV([runner.createReport()]);

runner.dispose();
volume.dispose();
benchmarkScene.dispose();
engineRenderer.dispose();
```

For local box reflections, create a ReflectionProbeComponent on an ECS entity and sync that scene with EngineRenderer:

```ts
const ecsScene = new AetherScene('Graphics Benchmark');
const probeEntity = ecsScene.createEntity('Benchmark Corridor Box Probe');
probeEntity.add(new Transform()).position.set(0, 2.5, -5);
probeEntity.add(new ReflectionProbeComponent({
  resolution: 256,
  influenceRadius: 9,
  boxHalfExtents: new THREE.Vector3(4.2, 2.5, 8),
}));
engineRenderer.sync(ecsScene);

// Dispose this ECS scene after the benchmark capture is complete.
// ecsScene.dispose();
```

The volume and probe capture budgets are intentionally progressive. Wait for volume.isComplete before recording; the reflection probe performs its first capture as part of the renderer's probe update pass.
