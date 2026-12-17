# Aether Graphics Parity Roadmap

This roadmap uses Unity HDRP as a comparison target, not as an engine dependency. Aether remains an independent renderer.

Status: PR #37 (native WebGPU ECS/vegetation bridge and shared single-submit frame graph), PR #40 (Three.js r187 WebGPURenderer/TSL editor path), and PR #43 (local reflection probes with GGX PMREM blending and box projection) are merged. The WebGL2 renderer remains the reference/compatibility path for effects and materials not yet ported. Hardware image/performance validation is intentionally tracked separately from implementation completion.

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
- Screen-space GI, GTAO, SSR, temporal reprojection AA, and bloom in a single TSL pipeline.
- Four practical CSM cascades with cross-fade, using a 2K per-cascade upper bound to keep depth-buffer memory controlled (mobile profile can use 1K).
- Runtime SH irradiance probe volumes: 9-coefficient L2 SH, 8-corner trilinear interpolation, availability masks, scalar visibility, bent-normal leak reduction, automatic one-capture-per-frame population, asynchronous cubemap readback, and environment/local probe capture. The editor automatically creates and populates a probe volume when this backend reports support.
- Local specular reflection probes: backend-native cubemap targets, budgeted round-robin capture, common GGX PMREM prefiltering, up to two local probe blends with global environment fallback, spherical influence weighting and box-projected reflection directions.
- Height-aware volumetric fog using a depth-clipped VolumeNodeMaterial ray march, Bayer dithering, a downsampled/blurred volume pass, adjustable density/base height/falloff/anisotropy/sample count, directional CSM visibility and depth/velocity temporal reprojection. The editor exposes a VOLUMETRICS toggle.
- Rayleigh/Mie SkyMesh atmosphere with procedural clouds, calibrated Rayleigh/Mie LUT blending and HDR environment loading.
- Instanced foliage deformation in TSL, with matching previous-frame wind-deformed positions for motion-vector generation and the same current deformation used for shadow positions. Native TSL samples foliage thickness maps for absorption/transmission. This is not a full BSSRDF or per-light scattering port.
- Adaptive render-scale control and explicit capability reporting for unsupported effects.

## Remaining WebGPU parity gaps

| Area | Integrated now | Remaining non-hardware implementation work |
| --- | --- | --- |
| Shadows | Four practical CSM cascades, bounded PCSS-style blocker/filtering, per-spotlight PCSS configuration and directional fog shadowing | Shared stable local-shadow atlas/per-light tile matrices; edge/reversed-depth shader tests |
| SSGI/GI | TSL SSGI, depth/normal denoise before TRAA, velocity temporal resolve, SH probes, portable bake export/restore and bounded invalidation/recapture | WebGL second diffuse bounce; independent GI history rejection tests and capture scheduler/lifecycle tests |
| Reflections | SSR, global HDR and local GGX PMREM probes with box projection; final TRAA includes the reflected contribution | Dedicated specular history/rejection, rotated oriented-box projection and probe lifetime tests |
| Atmosphere | SkyMesh clouds/sky blended with calibrated Rayleigh/Mie LUT, view/altitude/sun-slice interpolation | Cloud shadow/sun/horizon coupling and full exposure calibration |
| Volumetrics | Depth-clipped height-density ray march, directional CSM visibility and depth/velocity TRAA history | Local point/spot shadow contribution and dedicated temporal history controls |
| Foliage | TSL wind, previous deformed-position attribute, thickness-map transmission and shadow deformation | Full BSSRDF/per-light scattering and GPU compaction/indirect draw integration into the Three.js frame |
| GPU architecture | PR #37 standalone native WebGPU ECS/vegetation renderer and compaction/indirect draw | Integrate compute compaction into the actual Three.js scene path while preserving G-buffer, depth, velocity, shadows and GI outputs |
| Editor/device lifecycle | Device-loss callback, async disposal, editor renderer recreation, scene/settings/GI volume restoration | Restore active HDR environment and remaining runtime resources; automated repeated-loss/cancelled-recovery tests |
| Materials | PBR cloning and TSL vegetation material for supported sources, WebGL2 compatibility fallback retained | Full custom GLSL/physical material feature parity and explicit fallback tests |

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
