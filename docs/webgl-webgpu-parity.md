# WebGL2 / WebGPU Feature Comparison

This document compares the two renderer implementations in this repository. It is a source-level implementation comparison, not a claim of visual or performance equivalence.

## Current implementation matrix

| Feature | WebGL2 (Renderer.ts) | WebGPU (WebGPUEngineRenderer.ts) | Parity |
| --- | --- | --- | --- |
| Deferred scene data | Deferred G-buffer and deferred PBR lighting | Scene MRT for color, diffuse, normals, metal/roughness and velocity | Partial: distinct implementations; image parity not established |
| Directional shadows | CascadedShadowSystem, practical splits, stabilized shadow cameras, bias/normal-bias controls, soft PCF | Four practical CSMShadowNode cascades with a contact-hardening PCSS filter node | Source-level PCSS path and deterministic blocker/penumbra tests present; image parity is not claimed |
| Spot shadows | Deferred spot-light shadow sampling in the WebGL lighting path | Native Three.js r187 SpotLight shadow nodes with per-light matrices and the shared PCSS filter node | Functional per-light path present; no custom shared atlas is required |
| SSGI | Temporal reprojection, depth/normal rejection, variance clipping, spatial denoising and second diffuse bounce | Primary TSL SSGI, lower-cost second diffuse SSGI bounce, depth/normal/luma DenoiseNode, diffuse TemporalReprojectNode (velocity reprojection, depth/normal confidence, YCoCg variance clipping) and final TRAA | Two-bounce screen-space path; world-space SH transport is a separate probe-bake stage |
| GI probes | Runtime SH probe volume, visibility/bent-normal leak reduction, capture scheduling and bake asset import/export | L2 SH probe volume, trilinear interpolation, availability/visibility, bent-normal leak reduction, progressive capture, shared bake import/export and scheduled dynamic recapture | Partial: iterative 1–4-pass world-space SH transport (3 passes by default); full path-traced transport is not claimed |
| Specular reflections | SSR plus local GGX PMREM probes and box projection | SSR plus local GGX PMREM probes, two-probe blend, spherical weighting, box projection, specular TemporalReprojectNode with hit-point parallax and final TRAA | Temporal specular reprojection and quaternion-oriented box projection are connected |
| Atmosphere | Calibrated Rayleigh/Mie transmittance/scattering LUT and volumetric cloud field | SkyMesh analytic atmosphere/clouds with altitude-aware LUT correction and matched procedural cloud shadows on opaque direct sun, fog and foliage | Partial: full LUT replacement and horizon/sun transitions remain |
| Volumetric fog | Depth-aware screen-space ray march, HG phase, local point/spot contribution, directional shadow sampling, temporal reprojection/depth rejection/neighborhood clipping | Depth-clipped VolumeNodeMaterial ray march, height density, phase-weighted directional scattering, CSM PCSS/local-light shadow injection, separate TemporalReprojectNode history with surface depth/normal/velocity guides, Bayer dithering and downsampled blur | Partial: surface-guided volume reprojection is an approximation; volumetric cloud coupling remains |
| Foliage | GPU culling, wind deformation, thickness-map transmission/SSS and per-light scattering | TSL wind deformation and velocity MRT; MeshPhysicalNodeMaterial thickness-map transmission/attenuation; cloud-shadowed directional plus shadowed point/spot transmission scattering | Partial: non-local BSSRDF remains; double-sided foliage keeps the correct standard draw fallback |
| GPU-driven drawing | WebGL instanced/culling path | Native GPU compaction plus Three.js r187 MeshletDrawingPipeline for supported opaque meshes/instanced batches; unsupported foliage/materials use the standard fallback | Partial: full foliage-path parity remains |
| Post-processing | EffectComposer/deferred graph, SSR, GTAO, bloom, output/tone mapping, adaptive resolution | TSL RenderPipeline, SSGI, GTAO, SSR, TAA, bloom, tone mapping and adaptive resolution | Partial: different temporal and pass implementations |
| Editor/backend lifecycle | WebGL context loss/restoration events with render-target resize and scene resynchronization | WebGPU device-loss reinitialization, scene-wide WebGL2 compatibility fallback, probe/HDR recreation, WebGL context restoration and idempotent teardown on both backends | Renderer-owned resources and scene references are released consistently |

## A–E implementation closure checklist

Physical GPU image capture, adapter-specific performance measurement and real-device validation are deliberately excluded from this implementation checklist.

### A. Directional and local shadows
- [x] Four-cascade CSM path in WebGPU.
- [x] PCSS/contact-hardening filter node for CSM cascades and SpotLight shadows, with deterministic blocker/penumbra edge tests.
- [x] SpotLight shadow maps and per-light matrices through Three.js r187 WebGPU shadow nodes with PCSS filtering.
- [x] Reuse directional CSM PCSS and local-light shadow-node visibility in volumetric scattering.
- [x] Deterministic coverage: CSM split/bias tests, per-light spot-shadow binding tests and WebGPU PCSS blocker/penumbra kernel edge tests.

### B. Screen-space GI and probe GI
- [x] WebGPU TSL SSGI and temporal filtering switch.
- [x] Runtime SH probe interpolation/capture and visibility leak reduction.
- [x] Add depth/normal/luma-guided spatial denoising and diffuse TemporalReprojectNode with velocity reprojection, depth/normal rejection and YCoCg variance clipping.
- [x] Shared versioned GI bake import/export and scheduled dynamic probe re-capture (WebGPU `exportGIBake` / `restoreGIBake` / `notifyDynamicObjectsMoved`).
- [x] Keep two-bounce screen-space SSGI distinct from world-space probe transport.
- [x] Capture configurable 1–4-pass world-space SH transport (3 passes by default), including dynamic probe refresh.
- [x] Higher-order world-space SH transport through repeated probe capture passes.

### C. Reflections and environment
- [x] WebGPU local cubemap capture and GGX PMREM prefilter.
- [x] Two-local-probe blending, global fallback and box projection.
- [x] Specular TemporalReprojectNode with hit-point parallax reprojection, depth/normal confidence and variance clipping; final TRAA remains as the output antialiasing pass.
- [x] Preserve probe resource lifecycle across refresh/removal and recreate backend targets during renderer/device recovery.

### D. Atmosphere, clouds, fog and foliage
- [x] WebGPU SkyMesh atmosphere/cloud baseline.
- [x] Depth-clipped height fog ray march and TSL wind deformation.
- [x] Blend the calibrated transmittance/scattering LUT into the WebGPU SkyMesh while retaining procedural cloud and sun-disc layers.
- [ ] Full LUT replacement, opaque-surface cloud shadows and matching horizon/sun transitions.
- [x] Dedicated volume-layer temporal history with depth/normal/velocity rejection and variance clipping; shadow injection is connected. Surface motion is used as the current reprojection guide.
- [x] Foliage wind motion vectors from previous-frame wind deformation; shadow positions use the current deformation.
- [x] Thickness-map transmission/attenuation through MeshPhysicalNodeMaterial and wrapped scattering from directional, point and spot lights.
- [ ] Non-local BSSRDF transport beyond the current physical transmission approximation.

### E. Pipeline, editor and GPU integration
- [x] WebGPU renderer path and editor backend selection.
- [x] Scene MRT, TAA, bloom and adaptive render scale.
- [x] Connect Three.js r187 MeshletDrawingPipeline to the production WebGPU scene path for supported opaque meshes and instanced batches; unsupported foliage/materials retain the standard fallback.
- [x] WebGPU device-loss recovery: recreate the WebGPU renderer on the existing canvas, fall back to a React-remounted WebGL2 canvas if reinitialization fails, and rebuild reflection-probe/HDR resources.
- [x] WebGL context-loss/restoration handling with renderer reset, resize and scene resynchronization.
- [x] Idempotent renderer teardown on both backends, including WebGL scene-reference release and probe/GPU resource cleanup.
- [x] Scene-wide WebGL2 fallback for unsupported native WebGPU materials and foliage; source materials remain intact.
- [ ] Native TSL migration remains incomplete; startup now switches the whole scene to WebGL2 when any unsupported material is detected.

## Completion rules

- A checked implementation item means source code and automated tests exist; it does not mean visual/performance equivalence has been measured.
- Do not mark a capability complete based only on a flag, type declaration, isolated helper or demo path. It must be connected to the renderer's production frame path.
- Do not remove the WebGL2 fallback until the relevant WebGPU feature has equivalent behavior and unsupported content is safely handled.
- Real-device image/performance validation is a separate follow-up and is not a blocker for the implementation checklist above.
