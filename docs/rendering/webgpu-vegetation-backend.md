# Native WebGPU vegetation backend

This backend provides a real browser WebGPU presentation path for supported vegetation
batches. It is intentionally separate from the current WebGL2 `EngineRenderer`.

## Minimal usage

Create a **fresh** canvas for WebGPU. A canvas that has already acquired a WebGL context
cannot later be switched to WebGPU.

```ts
import * as THREE from 'three';
import { WebGPUVegetationCanvasRenderer } from '../engine/render/WebGPUVegetationCanvasRenderer';

const vegetationRenderer = await WebGPUVegetationCanvasRenderer.create(webgpuCanvas, {
  powerPreference: 'high-performance',
});

vegetationRenderer.setLighting({
  direction: new THREE.Vector3(-0.4, 0.8, 0.3),
  color: '#fff4dc',
  intensity: 1.0,
  ambientColor: '#29313d',
});

// Call once per frame after updating the scene and camera.
vegetationRenderer.render(scene, camera, elapsedSeconds);

// On teardown:
vegetationRenderer.dispose();
```

`WebGPUVegetationRenderSystem` discovers direct `InstancedMeshComponent` vegetation
batches and vegetation meshes below `LODComponent`. It synchronizes instance buffers,
resolves ECS parent transforms, updates LOD selection, performs GPU frustum compaction,
then issues all visible batches through one render pass and one queue submission.

## Current material contract

The native WGSL path supports untextured `MeshBasicMaterial`,
`MeshStandardMaterial` and baseline `MeshPhysicalMaterial` properties:
base color, roughness, metalness, sidedness, instance colors, wind deformation and
the engine's foliage transmission metadata.

Batches using texture maps, alpha cutouts, transparency, custom GLSL hooks, morph targets,
emissive output, advanced physical-material lobes, grouped geometries or unsupported
raster state are rejected by the native backend. The reason is recorded in
`unsupportedReasons` and the existing WebGL renderer remains the correct path for them.
After changing a rejected batch's material or geometry, call
`retryUnsupportedBatches()` to retry native registration.

## Engine integration boundary

The application `EngineRenderer` still creates `THREE.WebGLRenderer` and owns a
WebGL `EffectComposer`, GLSL post-processing, deferred lighting and existing shadow/GI
passes. WebGL and WebGPU resources cannot be shared directly. The standalone WebGPU canvas
host therefore renders supported vegetation only; it does not yet composite with the
engine's terrain, opaque geometry, cascaded shadows, GI, reflection probes or post-processing.

Completing a single-canvas, whole-engine WebGPU backend requires porting those renderer
passes and material shaders to a WebGPU/TSL render graph, then selecting the backend before
a graphics context is acquired. This boundary is deliberate: silently drawing WebGPU
vegetation over a separate WebGL scene would lose correct depth, shadows and lighting.

Automated tests validate CPU packing, scene/LOD transform handling, command encoding,
buffer lifecycle, fallback decisions and canvas-host orchestration. They do not compile
WGSL on a real browser adapter or measure GPU output/performance; those remain hardware
validation tasks.
