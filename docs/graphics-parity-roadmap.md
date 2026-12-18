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
- Height-aware volumetric fog using a depth-clipped VolumeNodeMaterial ray march, Bayer dithering, a downsampled/blurred volume pass, and adjustable density, base height, falloff, anisotropy and sample count. The editor exposes a VOLUMETRICS toggle.
- Rayleigh/Mie SkyMesh atmosphere with procedural clouds and HDR environment loading.
- Instanced foliage deformation in TSL shares shadow and velocity paths; MeshPhysicalNodeMaterial thickness-map transmission/attenuation and cloud-shadowed directional plus shadowed point/spot scattering are active. Non-local BSSRDF transport remains.
- Adaptive render-scale control and explicit capability reporting for unsupported effects.

## Remaining WebGPU parity gaps

| Area | WebGPU status | Remaining work |
| --- | --- | --- |
| GI | Two-bounce SSGI with depth/normal/luma-guided denoising, diffuse temporal reprojection with depth/normal rejection and YCoCg variance clipping, final TRAA, runtime SH probe volume, shared bake import/export and scheduled dynamic recapture | Configurable 1–4-pass world-space SH probe transport (3 passes by default), repeated after dynamic refresh |
| Volumetrics | Depth-clipped height-density VolumeNodeMaterial ray march with phase-weighted directional scattering, per-ray CSM PCSS visibility, native local-light shadow injection, separate temporal history with depth/normal/velocity rejection and variance clipping, dithering and downsampled blur | World-space volume reprojection and volumetric cloud/lighting coupling |
| Reflections | SSR/global HDR and local probes with GGX PMREM blending, box projection, specular temporal reprojection with hit-point parallax and final TRAA are integrated | Oriented box projection uses the probe quaternion to transform the ray into local box space |
| Atmosphere | SkyMesh Rayleigh/Mie sky and procedural clouds blend altitude-aware calibrated LUT correction; the matching cloud field shadows opaque direct sun, fog and foliage | Full LUT replacement and horizon/sun transitions |
| Foliage | TSL wind deformation drives current shadow positions and previous-frame velocity; MeshPhysicalNodeMaterial thickness-map transmission/attenuation and shadowed directional/point/spot scattering | Non-local BSSRDF remains; double-sided foliage keeps the standard draw fallback |
| Shadows | Four practical CSM cascades with cross-fade, shared PCSS filtering for CSM/SpotLight shadow nodes, volumetric shadow injection and deterministic split/bias/filter tests | No remaining implementation blocker in the A shadow scope; visual parity is intentionally not claimed |
| Terrain | Mesh/instanced terrain ECS bridge and normal renderer support | Streaming, crack-free clipmap/quadtree LOD, virtual texturing and large-world validation |
| GPU architecture | Standalone native WebGPU path, Three.js r187 MeshletDrawingPipeline on supported opaque scene/instanced batches, WebGPU device-loss recovery with probe/HDR recreation plus WebGL2 fallback, and WebGL context restoration | Double-sided foliage meshlet compatibility; scene-wide WebGL2 fallback and idempotent renderer teardown are connected |
| Materials | PBR material cloning and TSL vegetation path | Custom-GLSL-to-TSL migration, layered material feature parity and texture streaming; unsupported materials safely trigger scene-wide WebGL2 fallback |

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
