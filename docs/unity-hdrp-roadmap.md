# AETHER — Unity HDRP Production Direction

## Decision

The high-end game-production target is now a Unity HDRP project. The existing root-level Three.js/WebGL2 editor is retained as a reference implementation and comparison harness; it is not deleted and is not treated as the production renderer.

- Unity Editor: **6000.7.0f1**
- HDRP package: **17.7.0**
- Initial target: **Windows 64-bit, Direct3D 12 first, Direct3D 11 fallback**
- Color space: **Linear**
- Primary objective: high-end 3D game production. No unrelated editor or runtime systems are being added in this migration.

HDRP is a compute-shader-based render pipeline. Choose it deliberately: an HDRP project is not interchangeable with URP or the Built-in Render Pipeline. Browser/WebGL and broad low-end mobile support are not goals for this high-end target.

## Project layout

- \`Unity/AetherHighEnd\`: Unity HDRP project.
- \`Unity/AetherHighEnd/Assets/Aether/Runtime/Graphics\`: project-specific rendering extensions.
- \`Unity/AetherHighEnd/Assets/Aether/Editor\`: editor validation and deterministic scene construction.
- \`src/engine\`: retained Three.js reference renderer and systems.
- \`docs/graphics-benchmark.md\`: original Aether/WebGL benchmark protocol.
- \`docs/unity-hdrp-roadmap.md\`: Unity migration and acceptance plan.

Unity-generated \`Library\`, \`Temp\`, \`Obj\`, \`Logs\`, and build output are intentionally excluded from version control.

## First migration slice

The initial Unity slice provides:

1. A version-pinned Unity 6.7 HDRP project shell.
2. A project validator for active HDRP, Linear color space, compute shaders, GPU instancing, graphics APIs, and hardware ray-tracing availability.
3. An explicit Windows high-end defaults action. It does not overwrite an HDRP Pipeline Asset, Global Settings, Volume Profile, or user quality profile.
4. Deterministic, seeded GPU-instanced foliage placement using Unity's \`Graphics.RenderMeshInstanced\`.
5. A scene builder that recreates the core Aether comparison scene: diffuse color-bleed panels, a metallic/roughness sphere row, reflective corridor, emissive strip, point/spot/directional lights, an HDRP realtime box reflection probe with blending, a physically based sky, an SSGI Volume override, Contact Shadows Volume override, and instanced foliage.
6. A FrameTimingManager benchmark exporter that shares the Aether CSV column names for CPU/GPU frame-time statistics. It leaves GPU or renderer counters blank when they were not measured.

The scene builder creates assets with unique paths. Running it again does not silently replace previously generated materials, meshes, or scenes.

## Required first-open setup

1. Install Unity **6000.7.0f1** with the Windows 64-bit build support module.
2. Open this folder in Unity Hub: \`Unity/AetherHighEnd\`.
3. Let Package Manager resolve HDRP.
4. Open **Window > Rendering > HDRP Wizard**. Create and assign the HDRP Pipeline Asset and Global Settings, then run the wizard's fix/validation actions.
5. Run **AETHER > Graphics > Apply High-End Windows Defaults**.
6. Run **AETHER > Graphics > Validate HDRP Project**. Resolve blocking errors before creating the benchmark scene.
7. In the active HDRP Pipeline Asset, enable **Lighting > Screen Space Global Illumination** and **Shadows > Contact Shadows**. In the Default Frame Settings (and any Camera Frame Settings override), enable the matching SSGI and Contact Shadows features. For the scene's directional/point/spot lights, confirm their HDRP Additional Light Data uses Contact Shadows where supported. The Volume Profile created by the scene tool enables the effect locally, but it cannot override asset-level or frame-level feature gates.
7. Run **AETHER > Graphics > Create HDRP Benchmark Scene**.
8. Enable **Player Settings > Frame Timing Stats** for non-development player builds. FrameTimingManager is always active in Development Player builds; it also depends on platform Dynamic Resolution support.
9. For an uncapped throughput run, disable VSync and record the exact resolution, build type, quality settings, GPU, driver, and graphics API. Do not compare results captured with different settings.

The automation environment used to prepare this project did not contain Unity Editor. Project import, HDRP Wizard completion, C# compilation, scene rendering, and GPU timing must therefore be verified in the Unity Editor on the target PC before this slice is considered validated. The generated Volume overrides alone do not switch on HDRP Asset and Frame Settings feature gates.

## Graphics strategy

### Use HDRP instead of cloning it

Use HDRP's native systems as the baseline and customize only where measurable output or workflow gaps remain:

- Physically based materials, light units, exposure, and color management.
- HDRP shadow filtering, contact shadows, and ray-traced shadows where supported.
- HDRP screen-space effects and ray-traced reflections/GI where supported by the target GPU.
- Adaptive Probe Volumes and baked lighting for stable indirect illumination.
- Reflection probes and HDRP sky/volumetric systems.
- Unity's render graph and supported custom-pass extension points for focused modifications.

Do not layer a second full renderer or duplicate features that HDRP already provides. Unity 6.7 Surface Cache GI is a URP feature, not an HDRP feature; it is intentionally not included in this HDRP target.

### Custom AETHER work, in dependency order

1. **Validation and measurement:** lock the benchmark scene, capture CPU/GPU frame-time distributions, and record the exact render configuration.
2. **Indirect lighting:** compare APV/baked lighting and HDRP screen-space GI / hardware RTGI in separate controlled modes. HDRP's SSGI/RTGI replaces lightmap and legacy Light Probe contribution for that lighting path; do not assume they simply stack. Only then add targeted improvements such as probe placement/streaming policy, temporal stability, or denoising extensions.
3. **Reflections:** test HDRP screen-space and ray-traced reflections against local probes; improve probe volumes/blending only where scenes show a repeatable gap.
4. **Lighting and shadows:** assess contact detail, shadow stability, bias, filtering, and ray-traced shadow cost before authoring custom passes.
5. **Vegetation:** extend the deterministic GPU-instanced placement into distance LOD, density/culling, wind deformation, foliage transmission, and shadow consistency. Keep foliage material authoring compatible with HDRP Lit/Shader Graph.
6. **World scale and streaming:** add terrain/vegetation streaming only when a representative open-world test demonstrates the need.
7. **Regression and performance:** automate scene checks, image captures, render configuration snapshots, and benchmark exports. Validate on the actual target GPU.

Each custom feature must have: a clear visual or performance defect it addresses, an integration point in HDRP, a regression test or deterministic reproduction scene, and measured before/after evidence. Otherwise it is not added.

## Measurement contract

The Unity runner uses \`FrameTimingManager\`. It:

- discards the configured warmup frames (default 120);
- records the configured number of CPU frame-time samples (default 600);
- computes average, p50, p95, p99, and CPU-derived average FPS;
- records GPU timing only when Unity reports a positive finite GPU frame-time sample; `gpuTimerAvailable` is true only when at least one such sample was collected;
- leaves GPU and draw/triangle/geometry/texture counters empty when unavailable.

Frame Timing Stats must be enabled for non-development builds, and FrameTimingManager is only supported on platforms that support Dynamic Resolution. It returns data with a fixed four-frame delay and its collection introduces performance overhead; do not interpret missing samples as zero-cost rendering. Its `cpuFrameTime` is the total interval between frames and includes waiting, while the current Three.js runner measures only the render callback's wall time. Therefore the shared CSV column names are a transport contract, not proof that the CPU values or CPU-derived FPS are directly comparable. The two GPU timers also use different APIs and should be cross-checked with profiler captures. This first runner is not a replacement for the Unity Profiler or GPU Profiler, and it does not yet export draw calls, triangle counts, memory, or image-quality metrics.

A fair Aether-versus-Unity comparison requires the same physical machine, GPU/driver, resolution, camera path, scene content, anti-aliasing/upscaling, shadow/lighting settings, warmup, and sample procedure. Keep at least three runs per configuration and compare distributions, not a single FPS value.

## Current status

- [x] Unity project shell and HDRP package dependency added.
- [x] Editor validation and high-end Windows defaults actions added.
- [x] Deterministic GPU-instanced foliage placement added.
- [x] Core benchmark scene generator added.
- [x] CPU/GPU frame timing CSV path added.
- [ ] Open/import with Unity 6000.7.0f1 and resolve HDRP Wizard setup.
- [ ] Compile all Unity scripts and fix Editor/compiler issues.
- [ ] Validate the generated scene in HDRP and capture baseline images.
- [ ] Run three Aether-WebGL and Unity-HDRP performance captures on the same hardware.
- [ ] Implement and benchmark the first custom GI/lighting/vegetation improvement.

No AAA-quality, parity, or performance claim is made until the corresponding image and hardware measurements exist.
