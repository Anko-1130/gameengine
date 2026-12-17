# WebGL2 / WebGPU Feature Comparison

This is a source-level implementation comparison. A feature is not considered complete merely because a class or capability flag exists; it must be connected to the production renderer path and covered by automated validation. Hardware capture and adapter-specific performance validation are explicitly outside the completion criteria.

## Current implementation matrix

| Feature | WebGL2 reference | WebGPU implementation | Current parity |
| --- | --- | --- | --- |
| Deferred scene data | G-buffer and deferred PBR lighting | Scene MRT: color, diffuse, packed normals, metal/roughness and velocity | Partial: different shading paths and material outputs |
| Directional shadows | CascadedShadowSystem, stabilized cascades, bias controls, soft PCF | Four-cascade CSMShadowNode; bounded PCSS blocker/filter installed on every lazily-created cascade shadow | Partial: custom shader behavior needs broader automated coverage |
| Spot shadows | Per-light local shadow sampling | Cast-shadow SpotLights receive independent per-light shadow maps, camera range/bias and the PCSS-style filter; Three.js owns their per-light projection matrices | Partial: per-light native maps are present; explicit coverage of shadow-map allocation and per-light matrix refresh still needs tests |
| SSGI | Temporal reprojection, depth/normal rejection, variance clipping, spatial denoise and second diffuse bounce | Two-stage TSL SSGI: first-bounce temporal sampling, a lower-resolution second pass sampling first-bounce radiance, depth/normal-aware denoising, and independent TRAA history for each GI result | Partial: no separately tuned GI history rejection/variance controls; native SSGI temporal filtering and independent TRAA histories are both active |
| GI probes | SH probe volume, visibility/bent-normal leak reduction, capture scheduling and portable bake import/export | L2 SH volume, trilinear interpolation, visibility/bent-normal leak reduction, progressive capture, shared bake export/restore and bounded dynamic-probe invalidation/recapture | Partial: bake/invalidation API is connected; capture scheduling and scene-change coverage still need broader tests |
| Specular reflections | SSR, local GGX PMREM probes and box projection | SSR has its own TRAA history; local cubemap capture, GGX PMREM, two-local-probe blending and box projection remain included in final beauty TRAA | Partial: independent history is applied to SSR, but local-probe specular is still resolved through beauty history; no rotated oriented-box probe projection |
| Atmosphere | Calibrated Rayleigh/Mie LUT and cloud field | Native SkyMesh Rayleigh/Mie and procedural clouds, blended with the calibrated LUT using view/altitude/sun-slice interpolation | Partial: a sun-advected cloud transmittance texture modulates volumetric sun scattering; opaque-surface cloud shadows and horizon/sun exposure transitions remain |
| Volumetric fog | Depth-aware ray march, HG phase, local point/spot contribution, directional shadows, temporal reprojection and neighborhood clipping | Depth-clipped VolumeNodeMaterial, height density, directional CSM visibility, sun-advected cloud transmittance, local point/spot scattering, depth/velocity TRAA history | Partial: local point/spot lights and native LightShadow nodes are handled by Three.js VolumetricLightingModel; cloud transmittance currently modulates the directional volumetric component only |
| Foliage | Wind deformation, thickness transmission/SSS, per-light scattering and GPU culling | TSL wind deformation; previous deformed vertex positions; thickness-map absorption/transmission; sun plus up to four brightest local point/spot scattering lobes | Partial: thin-sheet approximation, not a full BSSRDF; GPU temporal history/attribute ownership still relies on Three.js r187 velocity-node lifecycle |
| GPU vegetation | Instanced GPU culling path | Native TSL compute compaction writes StorageInstancedBufferAttributes and an IndirectStorageBufferAttribute consumed by the regular Three.js scene, depth, velocity and shadow passes | Partial: connected for single-material InstancedMesh vegetation; multi-material/custom geometry fallbacks stay on the regular draw path |
| Post-processing | Deferred graph, SSR, GTAO, bloom, output/tone mapping and adaptive resolution | TSL RenderPipeline, SSGI, GTAO, SSR, TRAA, bloom, tone mapping and adaptive resolution | Partial: temporal and material output paths differ |
| Editor/backend lifecycle | WebGL2 canvas, resize and resource cleanup | WebGPU creation/resize/disposal, device-loss callback, async teardown and editor renderer recreation with scene/settings/GI volume restoration | Partial: HDR file, scene, settings and GI data are restored; editor recovery gate is unit-tested, full renderer GPU-resource recreation is not |

## A–E implementation checklist

Real-device validation is deliberately excluded. The remaining items below are code, production integration, deterministic tests and CI only.

### A. Directional and local shadows
- [x] Four-cascade CSM.
- [x] Add bounded PCSS-style blocker search/filtering for the sun shadow.
- [x] Apply per-light PCSS configuration to cast-shadow SpotLights.
- [x] Feed directional CSM visibility into WebGPU volumetric in-scattering.
- [x] Keep per-light spotlight shadow maps and projection matrices on the normal Three.js shadow path.
- [ ] Add deterministic shader-node coverage for cascade boundaries, reversed depth, filter radius and shadow-atlas edges.

### B. Screen-space GI and probe GI
- [x] WebGPU TSL SSGI with frame-varying sampling.
- [x] Depth/normal-aware spatial GI denoising.
- [x] Velocity-based temporal resolve with disocclusion rejection and variance clipping.
- [x] Runtime SH probe interpolation/capture and leak reduction.
- [x] Portable GI bake export/restore.
- [x] Bounded dynamic-probe invalidation and recapture scheduling.
- [x] Add a reduced-resolution second SSGI bounce sampling first-bounce diffuse radiance.
- [ ] Add deterministic tests for SSGI temporal rejection, probe capture scheduling and texture resource lifetime.

### C. Reflections and environment
- [x] WebGPU local cubemap capture and GGX PMREM prefilter.
- [x] Two-local-probe blending, global fallback and box projection.
- [x] Add independent TRAA history for the SSR contribution.
- [ ] Add a dedicated local-probe specular history/rejection policy.
- [ ] Cover probe refresh, scene removal and renderer disposal with automated tests.
- [ ] Add rotated oriented-box projection if required for parity with authored probe shapes.

### D. Atmosphere, clouds, fog and foliage
- [x] Native SkyMesh atmosphere/cloud rendering.
- [x] Blend the calibrated Rayleigh/Mie LUT using bilinear view/altitude and interpolated sun slices.
- [x] Depth-clipped height fog with directional CSM shadowing and depth/velocity temporal reprojection.
- [x] Previous-frame foliage wind positions for velocity generation.
- [x] Native WebGPU foliage thickness-map sampling for transmission.
- [x] Advect a cloud transmittance map with the sun and apply it to volumetric directional scattering.
- [x] Add local point/spot scattering to volumetric fog (local shadowing remains).
- [x] Add local point/spot thickness-based foliage scattering; full BSSRDF remains.
- [ ] Couple cloud shadows to opaque surfaces and finish sun-disc/horizon/exposure transitions.
- [ ] Add renderer-level tests for vegetation motion-vector attribute ownership and recapture/resource lifetime.

### E. Pipeline, editor and GPU integration
- [x] WebGPU renderer path, editor backend selection and WebGL2 fallback.
- [x] Scene MRT, TRAA, bloom, tone mapping and adaptive resolution.
- [x] Device-loss notification, asynchronous renderer teardown and editor renderer recreation.
- [x] Restore the active HDR environment, scene, editor settings and retained GI probe data after device loss.
- [x] Connect TSL GPU compaction/indirect drawing to the Three.js scene path so standard G-buffer, depth, velocity, shadow and GI passes see the compacted InstancedMesh.
- [x] Add automated recovery-gate tests for duplicate loss events and cancelled recovery.
- [ ] Add renderer-level GPU-resource recreation/disposal tests and verify all custom materials use the compatibility fallback when unsupported.
- [ ] Add explicit fallback tests for unsupported materials and preserve custom WebGL2 behavior.

## Completion rules

- A checked item means source implementation and CI tests exist; it does not prove image or performance equivalence.
- Do not describe standalone demo infrastructure as production integration.
- Do not remove the WebGL2 compatibility renderer until each affected scene/material has an equivalent WebGPU path or an explicit compatibility fallback.
- Real-device image/performance validation is a separate follow-up and does not block this implementation checklist.
