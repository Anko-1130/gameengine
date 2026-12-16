# Aether Graphics Parity Roadmap

This roadmap uses Unity HDRP as a comparison target, not as an engine dependency. Aether remains an independent Three.js/WebGL2 renderer.

## Current foundations

- Hybrid deferred G-buffer and deferred PBR lighting.
- Temporal SSGI with camera reprojection, depth/normal rejection, variance clipping, and spatial denoising.
- Screen-space reflections and GTAO.
- Environment irradiance, runtime GI probe volumes, and local reflection probes.
- Cascaded directional shadows.
- Instanced vegetation with wind deformation and foliage transmission/SSS profile support.
- Height-field terrain LOD, adaptive render scale, and GPU timer-query benchmark support where available.
- Optional depth-aware volumetric fog ray marching with height density and anisotropic phase scattering.

## Gaps relative to Unity HDRP

| Area | Aether status | Remaining work |
| --- | --- | --- |
| GI | Runtime probes + SSGI | Baked GI workflow, robust probe streaming/relocation, object motion vectors, higher-order diffuse transport, and leak-resistant visibility |
| Volumetrics | Screen-space ray march | Froxel/volume integration, temporal reprojection, volumetric shadowing, local lights, and reprojection stability |
| Reflections | SSR + local cubemap probes | Hardware ray tracing is unavailable in WebGL2; improve probe blending, oriented box projection, and roughness-aware temporal filtering |
| Shadows | Cascaded shadow maps | Contact-hardening filtering, stable cascade transitions, local-light shadow atlas, and temporal shadow denoising |
| Vegetation | GPU instancing + wind + foliage transmission | GPU frustum/occlusion culling, density LOD, impostors, clustered placement, and scalable biome authoring |
| Terrain | Height-field mesh LOD | Chunk streaming, crack-free clipmap/quadtree LOD, virtual texturing, erosion/authoring tools, and vegetation integration |
| GPU architecture | WebGL2 | WebGPU backend for compute, storage buffers, indirect draws, and larger GPU-driven workloads |
| Materials | Three.js PBR extension | Full material feature parity, robust texture streaming, layered materials, and production shader validation |

## Priority order

1. Correctness and temporal stability: moving-object GI rejection/motion vectors, probe visibility/leak handling, and deterministic regression scenes.
2. Lighting quality: improve GI transport and probe blending; add temporal volumetric history and shadowing.
3. World rendering scale: GPU culling, terrain chunk streaming, vegetation LOD/impostors.
4. Backend ceiling: introduce WebGPU as a separate backend behind shared renderer interfaces, retaining WebGL2 fallback.
5. Production validation: image-difference captures and same-machine CPU/GPU benchmarks against Unity HDRP with matched content and documented settings.

## Measurement rules

- A feature is not considered HDRP-equivalent merely because an API or shader exists.
- Separate implemented, integrated, and hardware-validated status.
- CI tests code behavior; it does not prove GPU image quality or frame-time parity.
- WebGL2 does not expose general compute shaders, storage buffers, indirect drawing, or hardware ray tracing. These require a different backend or platform-specific APIs.
