# WebGL2 / WebGPU Feature Comparison

This is a source-level implementation comparison. A feature is not considered complete merely because a class or capability flag exists; it must be connected to the production renderer path and covered by automated validation. Hardware capture and adapter-specific performance validation are explicitly outside the completion criteria.

## Current implementation matrix

| Feature | WebGL2 reference | WebGPU implementation | Current parity |
| --- | --- | --- | --- |
| Deferred scene data | G-buffer and deferred PBR lighting | Scene MRT: color, diffuse, packed normals, metal/roughness and velocity | Partial: different shading paths and material outputs |
| Directional shadows | CascadedShadowSystem, stabilized cascades, bias controls, soft PCF | Four-cascade CSMShadowNode; bounded PCSS-style blocker/filter node assigned to the sun shadow before cascade creation | Partial: custom shader behavior needs broader automated coverage |
| Spot shadows | Per-light local shadow sampling | Cast-shadow SpotLights receive a per-light shadow map, camera range/bias and the PCSS-style filter | Partial: no shared local-shadow atlas or explicit atlas allocator |
| SSGI | Temporal reprojection, depth/normal rejection, variance clipping, spatial denoise and second diffuse bounce | TSL SSGI with frame-varying sampling, depth/normal-aware DenoiseNode, then TRAA velocity reprojection, disocclusion rejection and variance clipping | Partial: no second diffuse bounce and no independently maintained GI-only history |
| GI probes | SH probe volume, visibility/bent-normal leak reduction, capture scheduling and portable bake import/export | L2 SH volume, trilinear interpolation, visibility/bent-normal leak reduction, progressive capture, shared bake export/restore and bounded dynamic-probe invalidation/recapture | Partial: bake/invalidation API is connected; capture scheduling and scene-change coverage still need broader tests |
| Specular reflections | SSR, local GGX PMREM probes and box projection | SSR, local cubemap capture, GGX PMREM, two-local-probe blending and box projection; final TRAA covers the reflected scene contribution | Partial: no dedicated specular-history buffer, rotated boxes or separate specular rejection policy |
| Atmosphere | Calibrated Rayleigh/Mie LUT and cloud field | Native SkyMesh Rayleigh/Mie and procedural clouds, blended with the calibrated LUT using view/altitude/sun-slice interpolation | Partial: native cloud-shadow coupling and horizon/sun transition calibration remain |
| Volumetric fog | Depth-aware ray march, HG phase, local point/spot contribution, directional shadows, temporal reprojection and neighborhood clipping | Depth-clipped VolumeNodeMaterial, height density, phase-weighted directional scattering, CSM visibility and depth/velocity TRAA history | Partial: no local point/spot shadow injection or independently tuned fog history rejection |
| Foliage | Wind deformation, thickness transmission/SSS, per-light scattering and GPU culling | TSL wind deformation; previous wind-deformed positions in `positionPrevious`; thickness-map sampling in native transmission | Partial: full BSSRDF/per-light scattering parity and GPU compaction integration remain |
| GPU vegetation | Instanced GPU culling path | Native WGSL compaction and indexed indirect draw exist as a separate scene bridge | Missing from the Three.js WebGPU production frame path |
| Post-processing | Deferred graph, SSR, GTAO, bloom, output/tone mapping and adaptive resolution | TSL RenderPipeline, SSGI, GTAO, SSR, TRAA, bloom, tone mapping and adaptive resolution | Partial: temporal and material output paths differ |
| Editor/backend lifecycle | WebGL2 canvas, resize and resource cleanup | WebGPU creation/resize/disposal, device-loss callback, async teardown and editor renderer recreation with scene/settings/GI volume restoration | Partial: active HDR environment restoration and full resource-recreation tests remain |

## A–E implementation checklist

Real-device validation is deliberately excluded. The remaining items below are code, production integration, deterministic tests and CI only.

### A. Directional and local shadows
- [x] Four-cascade CSM.
- [x] Add bounded PCSS-style blocker search/filtering for the sun shadow.
- [x] Apply per-light PCSS configuration to cast-shadow SpotLights.
- [x] Feed directional CSM visibility into WebGPU volumetric in-scattering.
- [ ] Implement a shared local shadow atlas with stable per-light tile allocation/matrices.
- [ ] Add deterministic shader-node coverage for cascade boundaries, reversed depth, filter radius and shadow-atlas edges.

### B. Screen-space GI and probe GI
- [x] WebGPU TSL SSGI with frame-varying sampling.
- [x] Depth/normal-aware spatial GI denoising.
- [x] Velocity-based temporal resolve with disocclusion rejection and variance clipping.
- [x] Runtime SH probe interpolation/capture and leak reduction.
- [x] Portable GI bake export/restore.
- [x] Bounded dynamic-probe invalidation and recapture scheduling.
- [ ] Port the WebGL second diffuse bounce.
- [ ] Add deterministic tests for SSGI temporal rejection and probe capture scheduling/resource lifetime.

### C. Reflections and environment
- [x] WebGPU local cubemap capture and GGX PMREM prefilter.
- [x] Two-local-probe blending, global fallback and box projection.
- [x] Temporal resolve of the reflected scene contribution through TRAA.
- [ ] Add dedicated specular history/rejection rather than relying only on final scene TRAA.
- [ ] Cover probe refresh, scene removal and renderer disposal with automated tests.
- [ ] Add rotated oriented-box projection if required for parity with authored probe shapes.

### D. Atmosphere, clouds, fog and foliage
- [x] Native SkyMesh atmosphere/cloud rendering.
- [x] Blend the calibrated Rayleigh/Mie LUT using bilinear view/altitude and interpolated sun slices.
- [x] Depth-clipped height fog with directional CSM shadowing and depth/velocity temporal reprojection.
- [x] Previous-frame foliage wind positions for velocity generation.
- [x] Native WebGPU foliage thickness-map sampling for transmission.
- [ ] Couple volumetric clouds, cloud shadows, sun-disc/horizon transitions and atmospheric LUT exposure.
- [ ] Add local point/spot shadow contribution to volumetric fog.
- [ ] Port full foliage BSSRDF and per-light scattering.
- [ ] Add renderer-level tests for vegetation motion-vector attribute ownership and recapture/resource lifetime.

### E. Pipeline, editor and GPU integration
- [x] WebGPU renderer path, editor backend selection and WebGL2 fallback.
- [x] Scene MRT, TRAA, bloom, tone mapping and adaptive resolution.
- [x] Device-loss notification, asynchronous renderer teardown and editor renderer recreation.
- [ ] Restore active HDR environment and every runtime GPU resource after device loss.
- [ ] Connect WGSL GPU compaction/indirect drawing to the actual Three.js WebGPU scene frame without bypassing G-buffer, depth, motion-vector, shadow or GI outputs.
- [ ] Add automated lifecycle tests for repeated device loss, cancelled recovery and resource disposal.
- [ ] Add explicit fallback tests for unsupported materials and preserve custom WebGL2 behavior.

## Completion rules

- A checked item means source implementation and CI tests exist; it does not prove image or performance equivalence.
- Do not describe standalone demo infrastructure as production integration.
- Do not remove the WebGL2 compatibility renderer until each affected scene/material has an equivalent WebGPU path or an explicit compatibility fallback.
- Real-device image/performance validation is a separate follow-up and does not block this implementation checklist.
