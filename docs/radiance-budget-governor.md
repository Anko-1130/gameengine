# AETHER Radiance Budget Governor (ARBG)

## Purpose

ARBG is a unified, CPU-side quality allocator for AETHER's vegetation, indirect lighting, volumetric lighting, and render resolution. Instead of lowering every quality setting together, it estimates frame-time pressure and reduces redundant work while retaining more work for systems with higher current visual demand.

The governor is designed to work with the existing WebGL2 renderer. It does not require compute shaders, neural inference, hardware ray tracing, or a specific GPU vendor. Optional WebGPU systems can consume the same plan later.

## Combined technique

ARBG combines five ideas into one feedback loop:

1. **Dual-horizon frame-time prediction.** A fast exponential moving average reacts to short hitches; a slower average tracks sustained pressure. The larger estimate is used for conservative allocation.
2. **Asymmetric adaptation.** Quality relief is applied with a short attack time, while quality recovery uses a longer release time. This avoids oscillation around the frame target.
3. **Temporal-reliability allocation.** SSGI history weight is lowered when camera motion, scene changes, or disocclusion make old radiance less trustworthy. Stable scenes can retain more history.
4. **Cross-system budget allocation.** GI rays/steps, foliage instance density, volumetric samples, render scale, probe captures, and reflection-probe PMREM refreshes are adjusted as one quality vector.
5. **Work deferral before visible quality loss.** GI probe captures and reflection-probe filtering are deferred under high pressure before the governor reduces the full render resolution.

This is a new engine-side policy layer; it is not a reproduction of a neural irradiance network or a GPU work-graph implementation.

## Per-frame inputs

The governor accepts:

- frameIntervalMs: animation-loop frame interval, when supplied by the host.
- cpuFrameMs: engine CPU update/submission time.
- gpuFrameMs: optional valid asynchronous GPU timer-query result.
- cameraMotion: normalized camera movement magnitude.
- sceneChange and disocclusion: normalized change signals.
- giHistoryConfidence: normalized confidence in temporal GI history.
- vegetationCoverage, lightingComplexity, and volumetricCoverage: normalized importance hints.

EngineRenderer supplies frame timing, camera movement, and the dynamic-object notification signal automatically. Applications may supply scene-importance hints using setRadianceBudgetContext(). GPU timing is optional and is passed with reportGpuFrameTimeMs() when available.

## Outputs and effects

| Output | Range | Applied system |
|---|---:|---|
| renderScale | configured min–max, default 0.75–1.0 | EngineRenderer drawing-buffer and post-process resolution |
| giRayCount | 2–8 | Deferred SSGI rays |
| giStepCount | 5–16 | Deferred SSGI ray-march steps |
| giHistoryWeight | 0.16–0.93 | Temporal SSGI accumulation |
| vegetationDensityScale | 0.42–1.0 | Scatter-generated instanced vegetation count |
| volumetricSamples | 8–40 | Volumetric fog ray-march samples |
| giCaptureBudget | 0–1 | Queued GI probe captures per frame |
| reflectionUpdateBudget | 0–1 | Reflection-probe PMREM refreshes per frame |

Render scale and vegetation density are quantized to avoid constantly rebuilding render targets or changing instance counts. The governor has a small neutral frame-time dead zone and uses different attack/release constants to reduce quality oscillation.

## Usage

ARBG is enabled by default by EngineRenderer.

\`\`\`ts
// Optional scene importance hints, normalized to [0, 1].
engineRenderer.setRadianceBudgetContext({
  vegetationCoverage: 0.8,
  lightingComplexity: 0.65,
  volumetricCoverage: 0.35,
  disocclusion: 0.1,
});

// Supply a completed GPU timer-query sample when the host has one.
engineRenderer.reportGpuFrameTimeMs(11.8);

// Read the coordinated quality allocation.
const plan = engineRenderer.radianceBudgetMetrics;
console.log(plan.pressure, plan.giRayCount, plan.vegetationDensityScale);

// Restore the selected fixed quality profile if deterministic settings are needed.
engineRenderer.setRadianceBudgetGovernorEnabled(false);
\`\`\`

If no GPU timing extension is available, ARBG uses the host frame interval (when supplied) and CPU frame time. GPU time is never inferred from CPU time.

## Relationship to existing AETHER work

- PR1–19 provide adaptive resolution, PBR/deferred lighting, SSR/GTAO, SSGI temporal accumulation, probe volumes, foliage transmission, benchmark tools, and the modular engine base.
- PR21–29 provide the optional volumetric, GI bake, WebGPU compute, vegetation culling/impostor, terrain streaming, local volumetric lighting/shadowing, dynamic-GI, spot-shadow, and probe-occlusion work.
- PR30 adds a shared policy layer that coordinates several of these budgets rather than replacing their renderers.

The governor's vegetation tier is intentionally conservative: it changes the submitted instance prefix for scatter batches. Placement data is seeded and distributed, so the prefix is a stable sample, but it is not yet a camera-distance-sorted or occlusion-aware selection. The existing GPU frustum-culling path remains a separate optional path.

## Research inspiration

- Kuth et al., *Real-Time GPU Tree Generation*, High-Performance Graphics 2025, DOI: https://doi.org/10.2312/hpg.20251168
- Coomans et al., *Real-time Rendering with a Neural Irradiance Volume*, Computer Graphics Forum, first published 15 April 2026, DOI: https://doi.org/10.1111/cgf.70400
- Klepikov et al., *Reliability-Weighted Averaging for Real-Time Neural Incident Radiance Caching*, 2026, DOI: https://doi.org/10.24132/CSRN.2026-F07
- *FovGI-1.0: Foveated screen space radiance caching for real-time global illumination*, published 21 August 2026, DOI: https://doi.org/10.26599/CVM.2026.9450506

These works motivate GPU-resident geometry, compact/adaptive GI representations, reliability-aware temporal reuse, and importance-driven allocation. ARBG uses an interpretable heuristic controller suited to AETHER's current runtime rather than claiming to implement those papers' algorithms.

## Validation status and limitations

- Unit tests cover frame-pressure response, stable-scene history reuse, motion/disocclusion handling, gradual recovery, input validation, and reversible vegetation density tiers.
- CI build/tests validate TypeScript integration and deterministic policy behavior only.
- No physical-GPU frame-time or image-quality result is claimed in this PR. Browser/GPU validation and matched-scene benchmarks remain required.
- The quality hints are scene-level scalars, not per-pixel saliency maps. Per-object motion vectors, a per-pixel GI confidence buffer, neural irradiance inference, screen-space foveation, and GPU Work Graph tree generation are not implemented here.
- ARBG does not guarantee a particular FPS or prove visual parity with Unity HDRP. Actual results depend on the host animation loop, GPU timing availability, scene composition, and quality settings.
