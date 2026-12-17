# Aether Engine

Aether is a browser-first 3D editor and runtime built around Three.js r187, with a WebGL2 compatibility renderer and a native WebGPU renderer using TSL. The current editor, renderer, GI systems, and simulation integration are retained; the runtime modules in this change provide a separate data-oriented foundation that can be adopted incrementally.

## Run

Requirements: Node.js 22+ and npm.

~~~sh
npm install
npm run dev
~~~

Open the local Vite URL printed by the development server. The existing editor boots from index.html through src/main.js; its runtime profiler reports FPS, draw calls, triangles, render scale, and browser JS heap usage where Chromium exposes it.

Run validation:

~~~sh
npm test
npm run build
~~~

## Runtime modules

| Module | Responsibility |
| --- | --- |
| src/core/EngineCore.js | Fixed-step 60/120 Hz simulation, accumulator, interpolation alpha, time scaling, service container, event bus, module lifecycle, and state-preserving hot swap. |
| src/core/ArchetypeECS.js | BigInt archetype masks, TypedArray SoA columns, archetype migration, query iteration, deferred structural commands, and conflict-aware system DAG scheduling. |
| src/math/SpatialTransform.js | Float32Array vector/quaternion/matrix operations and dirty hierarchical world-transform propagation. |
| src/input/UniversalInput.js | Action mapping and rebinding for keyboard, mouse, gamepad, pointer/touch, virtual stick, and basic pinch/tap/swipe events. |
| src/physics/PhysicsEngine.js | 3D spatial hash, static BVH, sphere/AABB narrowphase, impulse response, raycast, sphere shape-cast, and character movement foundation. |
| src/graphics/RenderPipeline.js | Three.js render graph, PBR and toon/rim material helpers, ACES output, SSR, GTAO, bloom, environment conversion, and extension hooks. |
| src/graphics/CullingAndBatching.js | Frustum tests, InstancedMesh batching, distance LOD with hysteresis, and a conservative CPU hierarchical depth buffer. |
| src/world/WorldStreaming.js | Multi-level grid streaming, velocity-predicted interest, prioritized asynchronous loads, abort handling, hysteresis, and active chunk suspend/resume. |
| src/assets/AssetPipeline.js | Worker-backed JSON decode, deduplicated fetches, reference-counted LRU cache, GLTFLoader with optional Draco/KTX2, and procedural geometry/textures. |
| src/ai/NavigationAndAI.js | Triangle adjacency NavMesh, A*, behavior trees, utility scoring, and separation-based crowd steering. |
| src/editor/InEngineInspector.js | DOM hierarchy/inspector, numeric transform editing, TransformControls attachment, and Three.js scene JSON import/export. |

## Graphics integration

The production graphics implementation has two renderer paths. src/engine/render/Renderer.ts is the WebGL2 reference/compatibility path and owns deferred G-buffer/PBR lighting, temporal SSGI, SSR, GTAO, GI probe volumes, GGX reflection probes, cascaded shadows, the calibrated atmosphere LUT, temporal volumetric fog, and the full foliage material pipeline. src/engine/render/WebGPUEngineRenderer.ts is the native Three.js r187 WebGPU/TSL path and provides its own scene MRT, SSGI, GTAO, SSR, TAA, bloom, four-cascade CSM, SH irradiance probes, local GGX reflection probes with box projection, SkyMesh atmosphere/clouds, height-aware volume ray marching, and TSL foliage deformation.

The two paths are not feature-identical. WebGL2 remains the compatibility/reference renderer for effects that have not been ported to WebGPU. WebGPU reports unsupported capabilities explicitly; custom GLSL effects and unsupported foliage material features must not be silently treated as equivalent. See docs/graphics-parity-roadmap.md for the current gap list and docs/webgl-webgpu-parity.md for the feature-by-feature comparison. The reusable src/graphics/RenderPipeline.js is a separate module and is not a second renderer for the editor canvas.

## Performance and correctness boundaries

- ECS component data is stored in typed columns per archetype. Structural changes migrate rows and should be committed through the command buffer at a synchronization point. A completely allocation-free application is not guaranteed: user systems, event payloads, queries, and editor operations may allocate.
- The physics layer currently resolves spheres and axis-aligned boxes. BVH and spatial hashing provide broadphase acceleration; the implementation does not claim full GJK/EPA, oriented-box manifolds, or production-grade continuous collision detection.
- Sphere shape casts are conservative swept tests against expanded AABBs. Character movement is a foundation and is not a replacement for a tuned platformer controller.
- NavMesh generation assumes consistently wound walkable triangles and joins triangles sharing edges. Production projects should bake/validate navigation meshes from authored collision geometry.
- Draco and KTX2 are decoded through Three.js loader integrations. Worker threads currently handle generic JSON/byte jobs; full glTF scene parsing is performed by GLTFLoader.
- HZB queries expect conventional depth values where smaller values are nearer. Supply a valid opaque depth pyramid and screen-space rectangle from the active camera before using occlusion results.
- Performance claims must be measured on target devices. Use the existing docs/graphics-benchmark.md protocol and compare median CPU/GPU frame times on the same hardware and scene; CI validates code, not GPU throughput or image quality.

## Project structure

The original editor and renderer remain under src/engine and src/ui. New reusable runtime modules live in domain folders directly under src. Automated module tests are in tests/engine.test.js; the existing Vitest suite continues to run alongside them.

## Browser support

Use a current browser with WebGL2 for the compatibility path. The native WebGPU path additionally requires browser and operating-system WebGPU support; the editor must retain WebGL2 fallback when WebGPU is unavailable or a scene requires unsupported custom effects. Gamepad and touch APIs depend on device/browser permission and event support. Memory usage in the profiler is shown only in browsers that expose performance.memory.
