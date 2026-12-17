# Aether Graphics Parity Roadmap

This roadmap uses Unity HDRP as a comparison target, not as an engine dependency. Aether remains an independent Three.js/WebGL2 renderer.

Status: `main` includes the quality and integration changes merged in PR #38. These changes improve the WebGL renderer; they do not establish full HDRP parity or complete WebGPU parity.

## Implemented graphics baseline

- Hybrid deferred G-buffer and deferred PBR lighting.
- Temporal screen-space diffuse GI with reprojection, depth/normal rejection, variance clipping, spatial denoising, and a second diffuse bounce. This remains a two-bounce screen-space approximation, not a world-space multi-bounce solver.
- Screen-space reflections, GTAO, runtime GI probe volumes, and local reflection probes. Reflection probes use GGX-prefiltered PMREM mip levels selected from perceptual roughness; the deferred path currently selects up to two local probes.
- Cascaded directional shadows and screen-space volumetric fog with height density, Henyey-Greenstein scattering, local point/spot contribution, available directional shadow sampling, depth-reprojected temporal history, previous-view depth rejection, and neighborhood clipping.
- Rayleigh/Mie atmosphere LUT and cloud field. The scattering LUT now has a higher default resolution and integrates a representative relative azimuth; the sky shader corrects the phase term using the actual view-to-sun angle. Multiple scattering remains a bounded approximation, not a full spectral multi-scattering solution.
- Instanced vegetation with GPU frustum culling, wind deformation, thickness-map foliage transmission/SSS, and per-fragment reuse of the thickness/profile calculation across direct-light types.
- Height-field terrain LOD, adaptive render scale, and GPU timer-query benchmarking where supported.

## Remaining gaps

| Area | Current status | Remaining work |
| --- | --- | --- |
| GI | Runtime probes, irradiance volumes, denoised two-bounce SSGI | World-space/baked higher-order transport, object motion-vector reprojection, probe relocation/streaming, robust leak-resistant visibility, and stable large-scene coverage |
| Volumetrics | Screen-space ray march with depth-reprojected temporal accumulation | Froxel/volume integration, per-local-light volumetric shadows, moving-object motion-vector rejection, and broader GPU validation |
| Reflections | SSR plus roughness-aware local PMREM probes (up to two selected probes) | More robust oriented box projection and spatial blending, temporal specular filtering, larger probe sets, and ray-traced reflections where supported |
| Atmosphere | Rayleigh/Mie scattering LUT, angular phase correction, procedural cloud field | Higher-order spectral multiple scattering, richer angular LUT parameterization, volumetric cloud/light integration, and validated horizon/sun transitions |
| Foliage | Wind deformation and thickness-aware transmission/SSS in the deferred lighting path | GPU-driven occlusion/LOD at scale, motion-vector parity across backends, and image-based validation across leaf materials and lighting conditions |
| Shadows | Cascaded shadow maps and directional volumetric visibility | Stable cascade transitions, contact-hardening quality, local-light shadow atlas, and temporal shadow validation |
| Terrain | Height-field mesh LOD | Chunk streaming, crack-free clipmap/quadtree LOD, virtual texturing, authoring tools, and tighter vegetation integration |
| GPU architecture | WebGL2 is the primary integrated renderer; a standalone native WebGPU vegetation path exists | Full WebGPU scene-renderer integration for GI, shadows, reflections, atmosphere, volumetrics, post-processing, resource lifecycle, and editor/backend switching |
| Materials | Three.js PBR extension and deferred material buffer | Full material feature parity, robust texture streaming, layered materials, and production shader validation |

## WebGPU integration boundary

The main branch does not yet expose a single native WebGPU scene renderer with the five graphics systems above. The open draft PR #37 adds an ECS scene bridge and shared frame graph, but explicitly reports GI, CSM/PCSS, reflection probes, volumetrics, and post-processing as unsupported. It must not be treated as completed backend parity. The WebGL renderer remains the complete path for these effects.

## Priority order

1. Complete a single WebGPU scene-rendering path and integrate the five graphics systems through its frame graph, preserving the WebGL fallback.
2. Improve correctness around moving geometry: object motion vectors for GI and volumetric history, plus stable probe visibility and leak rejection.
3. Extend world-space radiance transport and volumetric shadowing beyond current screen-space approximations.
4. Validate foliage, atmosphere, reflections, and shadows with deterministic image captures and measured frame-time budgets.

## Measurement rules

- A feature is not considered HDRP-equivalent merely because an API or shader exists.
- Separate implemented, integrated, and hardware-validated status.
- CI build/tests verify code behavior; they do not prove GPU image quality or frame-time parity.
- WebGL2 does not expose general compute shaders, storage buffers, indirect drawing, or hardware ray tracing. These require another backend or platform-specific APIs.
