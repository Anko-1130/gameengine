# Aether Graphics Benchmark

## Scene

createGraphicsBenchmarkScene(scene) builds a deterministic PBR interior with a room shell, red/blue wall panels for diffuse color bleeding, nine metallic/dielectric spheres spanning roughness 0.06–0.98, a repeated reflective corridor, 360 seeded instanced leaves with wind and a thickness map, directional/point/spot lighting, and an emissive strip.

The scene builder fixes geometry, placements, material constants, and the random seed. For Unity HDRP and Unreal, import/recreate the same geometry and textures and configure each renderer's native GI, reflection, shadow, and foliage subsurface systems. Keep the content identical; document any material conversion that cannot be represented identically.

## Measurement protocol

1. Use the same physical machine, GPU, driver, OS, display mode, and power profile. Close background GPU workloads.
2. Use a fixed output resolution (default target 1920x1080), render scale 1.0, and disable dynamic resolution and VSync for throughput tests.
3. Fix the quality tier and record GI, reflection, shadow, and foliage settings separately; preset names are not equivalent across engines.
4. Warm up for 120 frames, then record 600 frames. Repeat at least three runs and report median run results.
5. Compare CPU frame time and p50/p95/p99, GPU frame time and p50/p95/p99, average FPS, draw calls, triangles, geometries, and textures.
6. Capture identical camera transforms and scene states. Compare linear/HDR captures before tone mapping where possible, then final display-referred images with matched exposure and output transforms.

GraphicsBenchmarkRunner measures a supplied render callback and reads WebGL2 EXT_disjoint_timer_query_webgl2 results asynchronously. If GPU timer queries are unavailable or disjoint, GPU fields remain empty rather than being inferred from CPU time. graphicsBenchmarkReportsToCSV exports a common CSV format.

## Interpretation limits

- The runner measures Aether only. CI does not run a physical GPU benchmark.
- Unity HDRP and Unreal must be measured on the same target machine using their installed runtimes; this repository cannot execute those runtimes in CI.
- Fair comparisons require identical imported scene assets and matched settings. Publish both exact settings and image/performance results.
- Temporal SSGI reprojects camera motion but does not yet have per-object motion vectors; moving objects can still produce temporal artifacts.
- GI probe volume captures are queued progressively. Wait until readyProbeCount equals probeCount before measuring.
- Box-projected reflection probes currently use world-axis-aligned boxes; oriented rotated boxes are not yet supported.
