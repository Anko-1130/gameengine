# Aether Graphics Parity Roadmap

This roadmap uses Unity HDRP as a comparison target, not as an engine dependency. Aether remains an independent renderer.

Status: PR #37, PR #40, PR #43 and PR #44 are merged. PR #45 now carries the A–E implementation tranche: production-scene TSL vegetation compaction/indirect drawing, second-bounce and independently accumulated GI/SSR, per-light PCSS, local volumetric/folliage lighting, cloud-shadowed volumetrics, and cancellable WebGPU device recovery. Remaining items are explicitly listed below. WebGL2 remains the reference/compatibility path. Hardware image/performance validation is intentionally outside implementation completion.

## Implemented graphics baseline (WebGL2)

- Hybrid deferred G-buffer and deferred PBR lighting.
- Temporal screen-space diffuse GI with reprojection, depth/normal rejection, variance clipping, spatial denoising, and a second diffuse bounce. This remains a two-bounce screen-space approximation, not a world-space multi-bounce solver.
- Screen-space reflections, GTAO, runtime GI probe volumes, and local reflection probes. Reflection probes use GGX-prefiltered PMREM mip levels selected from perceptual roughness; the deferred path currently selects up to two local probes.
- Cascaded directional shadows and screen-space volumetric fog with height density, Henyey-Greenstein scattering, local point/spot contribution, available directional shadow sampling, depth-reprojected temporal history, previous-view depth rejection, and neighborhood clipping.
- Rayleigh/Mie atmosphere LUT and cloud field. Multiple scattering remains a bounded approximation, not a full spectral multi-scattering solution.
- Instanced vegetation with GPU frustum culling, wind deformation, thickness-map foliage transmission/SSS, and per-fragment reuse of thickness/profile calculations across direct-light types.
- Height-field terrain LOD, adaptive render scale, and GPU timer-query benchmarking where supported.

## Native WebGPU renderer (PR #40)

The new renderer uses Three.js r187 `WebGPURenderer`, TSL node materials, and `RenderPipeline`. It is preferred by the editor when WebGPU is available and the scene's custom effects have a supported TSL conversion. WebGL2 remains the automatic compatibility path when WebGPU is unavailable or a scene contains unsupported foliage features.

Implemented in this path:
- Scene MRT outputs for color, diffuse, packed normals, metal/roughness, and motion vectors.
- Screen-space GI with a first-bounce pass and a reduced-resolution second diffuse bounce, GI/SSR-specific temporal resolves using velocity reprojection, GTAO, SSR, final temporal AA, and bloom in the TSL pipeline.
- Four practical CSM cascades with cross-fade and bounded PCSS blocker/filtering on each lazily-created cascade shadow; cast-shadow spotlights receive independent native shadow maps and per-light PCSS configuration.
- Runtime SH irradiance probe volumes: 9-coefficient L2 SH, 8-corner trilinear interpolation, availability masks, scalar visibility, bent-normal leak reduction, automatic one-capture-per-frame population, asynchronous cubemap readback, and environment/local probe capture. The editor automatically creates and populates a probe volume when this backend reports support.
- Local specular reflection probes: backend-native cubemap targets, budgeted round-robin capture, common GGX PMREM prefiltering, up to two local probe blends with global environment fallback, spherical influence weighting and box-projected reflection directions.
- Height-aware volumetric fog using a depth-clipped VolumeNodeMaterial ray march, Bayer dithering, a downsampled/blurred volume pass, directional CSM visibility, advected cloud transmittance, local point/spot light scattering and depth/velocity temporal reprojection. Local volumetric lights are not yet individually shadowed. The editor exposes a VOLUMETRICS toggle.
- Rayleigh/Mie SkyMesh atmosphere with procedural clouds, calibrated Rayleigh/Mie LUT blending and HDR environment loading.
- Instanced foliage deformation in TSL, previous-frame wind-deformed vertex positions, thickness-map absorption/transmission and point/spot as well as sun-driven scattering. This remains a thin-sheet approximation rather than a full BSSRDF.
- Adaptive render-scale control and explicit capability reporting for unsupported effects.

## Remaining WebGPU parity gaps

| Area | Integrated in PR #45 | Remaining implementation work |
| --- | --- | --- |
| Shadows | Four CSM cascades with PCSS installed after cascade cloning, per-spotlight maps/projection matrices and Three.js native shadow-pass integration | Automated shader-level tests for blocker search, cascade edges and reversed depth; cloud shadow currently modulates directional volumetric scattering only |
| SSGI/GI | First bounce, reduced-resolution second diffuse bounce sampling first-bounce radiance, spatial denoise, independent GI history, SH probes, progressive capture, portable bake export/restore and bounded invalidation/recapture | More deterministic temporal rejection and probe capture/resource-lifetime tests; quality tuning against WebGL reference scenes |
| Reflections | SSR has its own velocity-reprojected temporal resolve; local GGX PMREM probes and box projection, plus final beauty TRAA | Dedicated history/rejection for local-probe specular (currently resolved through beauty history); automated probe refresh/removal/disposal coverage |
| Atmosphere | SkyMesh with calibrated Rayleigh/Mie LUT interpolation and native procedural clouds | Cloud transmittance currently modulates volumetric directional scattering only; opaque-surface cloud shadows and sun-disc/horizon exposure calibration remain |
| Volumetrics | Depth-clipped height fog, directional CSM visibility, cloud transmittance, local point/spot scattering and velocity/depth temporal resolve | Cloud transmittance modulation for local-light volumetric shadows and additional explicit temporal-history rejection controls |
| Foliage | TSL wind, previous vertex positions for velocity, thickness-map transmission and per-light scattering; GPU-compacted instance matrices/colors | Full BSSRDF/profile parity; more renderer-level velocity attribute tests and supported multi-material/custom-geometry fallbacks |
| GPU architecture | TSL compute compaction, storage instancing buffers and indexed indirect draw are connected to the actual Three.js WebGPU scene path; output participates in regular depth, shadow, G-buffer and velocity passes | Extend batching beyond single-material InstancedMesh vegetation and add automated renderer-level resource lifetime coverage |
| Editor/device lifecycle | Device loss callback, serialized/cancellable recovery, async disposal, scene/settings/HDR/GI restoration; recovery-gate tests | End-to-end renderer GPU-resource recreation and repeated device-loss/disposal tests |
| Materials | Standard/physical material conversion and WebGL2 fallback for unsupported native paths | Full custom GLSL/physical shader feature parity and comprehensive editor fallback tests |

## Compatibility and preservation rules

- Keep the WebGL2 renderer available until all scenes and custom materials have equivalent WebGPU paths.
- Never silently remove a custom shader hook: report the unsupported feature and use the compatibility renderer instead.
- Treat screen-space GI as an approximation, not world-space radiance transport.
- Do not advertise a feature as integrated merely because a class, capability flag, or standalone demo exists.

## Measurement rules

- Separate implemented, integrated, and hardware-validated status.
- CI build/tests verify source and unit behavior; they do not prove GPU image quality or frame-time parity.
- Require deterministic image captures, camera/scene test cases, GPU/adapter details, and measured frame-time budgets before claiming visual or performance gains.
- WebGPU support and performance vary by browser, OS, adapter, and driver. Verify actual hardware behavior before setting a single renderer as an unconditional default.
