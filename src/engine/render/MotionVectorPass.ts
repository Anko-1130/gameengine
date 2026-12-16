import * as THREE from 'three';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { DeferredGBuffer } from './DeferredGBuffer';

export function injectMotionVectorShader(shader: { uniforms: Record<string, { value: unknown }>; vertexShader: string; fragmentShader: string }): void {
  shader.vertexShader = shader.vertexShader.replace(
    '#include <common>',
    `#include <common>
uniform mat4 uAetherPreviousModelMatrix;
uniform mat4 uAetherPreviousViewProjection;
uniform mat4 uAetherPreviousViewMatrix;
uniform vec2 uAetherResolution;
uniform float uAetherPreviousTransformValid;
uniform vec2 uAetherResolution;
varying vec4 vAetherPreviousClip;
varying float vAetherPreviousLinearDepth;
varying float vAetherMotionValid;`,
  );
  shader.vertexShader = shader.vertexShader.replace(
    '#include <project_vertex>',
    `#include <project_vertex>
vec4 aetherPreviousLocalPosition = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  aetherPreviousLocalPosition = instanceMatrix * aetherPreviousLocalPosition;
#endif
vec4 aetherPreviousWorldPosition = uAetherPreviousModelMatrix * aetherPreviousLocalPosition;
vAetherPreviousClip = uAetherPreviousViewProjection * aetherPreviousWorldPosition;
vAetherPreviousLinearDepth = -(uAetherPreviousViewMatrix * aetherPreviousWorldPosition).z;
vAetherMotionValid = uAetherPreviousTransformValid;`,
  );
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <common>',
    `#include <common>
varying vec4 vAetherCurrentClip;
varying vec4 vAetherPreviousClip;
varying float vAetherPreviousLinearDepth;
varying float vAetherMotionValid;`,
  );
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <opaque_fragment>',
    `vec2 aetherCurrentUv = gl_FragCoord.xy / max(uAetherResolution, vec2(1.0));
vec2 aetherPreviousUv = vAetherPreviousClip.xy / max(abs(vAetherPreviousClip.w), 0.000001) * 0.5 + 0.5;
float aetherValid = vAetherMotionValid * step(0.000001, vAetherPreviousClip.w);
gl_FragColor = vec4(aetherCurrentUv - aetherPreviousUv, max(vAetherPreviousLinearDepth, 0.0), aetherValid);`,
  );
}

type MeshRenderCallback = THREE.Object3D['onBeforeRender'];

export class MotionVectorPass extends Pass {
  private readonly material: THREE.MeshBasicMaterial;
  private target: THREE.WebGLRenderTarget | null = null;
  private readonly previousViewProjection = new THREE.Matrix4();
  private readonly previousView = new THREE.Matrix4();
  private readonly currentViewProjection = new THREE.Matrix4();
  private readonly resolution = new THREE.Vector2(1, 1);
  private readonly previousModelMatrices = new Map<THREE.Mesh, THREE.Matrix4>();
  private readonly originalCallbacks = new Map<THREE.Mesh, MeshRenderCallback>();
  private readonly wrappedCallbacks = new Map<THREE.Mesh, MeshRenderCallback>();
  private readonly activeMeshes = new Set<THREE.Mesh>();
  private historyValid = false;
  private disposed = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
    private readonly gBuffer: DeferredGBuffer,
  ) {
    super();
    this.material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    const originalCompile = this.material.onBeforeCompile;
    const originalCacheKey = this.material.customProgramCacheKey;
    this.material.onBeforeCompile = (shader, renderer) => {
      originalCompile.call(this.material, shader, renderer);
      shader.uniforms.uAetherPreviousModelMatrix = { value: new THREE.Matrix4() };
      shader.uniforms.uAetherPreviousViewProjection = { value: this.previousViewProjection };
      shader.uniforms.uAetherPreviousViewMatrix = { value: this.previousView };
      shader.uniforms.uAetherResolution = { value: this.resolution };
      shader.uniforms.uAetherPreviousTransformValid = { value: 1 };
      injectMotionVectorShader(shader);
      this.material.userData.aetherCompiledShader = shader;
    };
    this.material.customProgramCacheKey = () => originalCacheKey.call(this.material) + '|aether-motion-vectors-v1';
    this.material.colorWrite = true;
    this.needsSwap = false;
    this.clear = true;
  }

  get texture(): THREE.Texture | null {
    return this.target?.texture ?? null;
  }

  override setSize(width: number, height: number): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
      throw new RangeError('Motion vector dimensions must be finite and positive.');
    }
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    this.resolution.set(w, h);
    if (this.target?.width === w && this.target.height === h) return;
    if (this.target) {
      // The depth attachment is owned by DeferredGBuffer and is shared only
      // for this pass; detach it before disposing the velocity framebuffer.
      this.target.depthTexture = null;
      this.target.dispose();
    }
    this.target = new THREE.WebGLRenderTarget(w, h, {
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      depthTexture: this.gBuffer.depthTexture ?? undefined,
      stencilBuffer: false,
    });
    this.target.texture.name = 'Aether Per-Pixel Motion Vectors + Previous Linear Depth';
    this.target.texture.colorSpace = THREE.NoColorSpace;
  }

  override render(renderer: THREE.WebGLRenderer): void {
    if (this.disposed || !this.target) return;
    this.scene.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);
    this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert();
    this.currentViewProjection.multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse,
    );
    if (!this.historyValid) {
      this.previousViewProjection.copy(this.currentViewProjection);
      this.previousView.copy(this.camera.matrixWorldInverse);
    }

    this.activeMeshes.clear();
    this.scene.traverseVisible(object => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || mesh.material === this.material) return;
      this.activeMeshes.add(mesh);
      if (this.originalCallbacks.has(mesh)) return;
      const original = mesh.onBeforeRender;
      this.originalCallbacks.set(mesh, original);
      const wrapped: MeshRenderCallback = (activeRenderer, activeScene, activeCamera, geometry, material, group) => {
        original.call(mesh, activeRenderer, activeScene, activeCamera, geometry, material, group);
        if (activeScene.overrideMaterial !== this.material) return;
        const shader = this.material.userData.aetherCompiledShader as { uniforms: Record<string, { value: unknown }> } | undefined;
        if (!shader) return;
        const previous = this.previousModelMatrices.get(mesh) ?? mesh.matrixWorld;
        (shader.uniforms.uAetherPreviousModelMatrix.value as THREE.Matrix4).copy(previous);
        shader.uniforms.uAetherPreviousTransformValid.value =
          (mesh as THREE.InstancedMesh).isInstancedMesh ||
          (mesh as THREE.SkinnedMesh).isSkinnedMesh ||
          (mesh.morphTargetInfluences && mesh.morphTargetInfluences.length > 0) ? 0 : 1;
      };
      this.wrappedCallbacks.set(mesh, wrapped);
      mesh.onBeforeRender = wrapped;
    });

    const previousTarget = renderer.getRenderTarget();
    const previousOverride = this.scene.overrideMaterial;
    const previousAutoClear = renderer.autoClear;
    const previousClearColor = renderer.getClearColor(new THREE.Color()).clone();
    const previousClearAlpha = renderer.getClearAlpha();
    try {
      this.scene.overrideMaterial = this.material;
      renderer.setRenderTarget(this.target);
      renderer.autoClear = false;
      renderer.setClearColor(0x000000, 0);
      // Reuse the deferred G-buffer depth attachment. This keeps velocity
      // rasterization aligned with the exact visible surface, including
      // unsupported animated materials, without a second depth prepass.
      renderer.clear(true, false, false);
      renderer.render(this.scene, this.camera);
    } finally {
      this.scene.overrideMaterial = previousOverride;
      renderer.setRenderTarget(previousTarget);
      renderer.autoClear = previousAutoClear;
      renderer.setClearColor(previousClearColor, previousClearAlpha);
    }

    for (const mesh of this.activeMeshes) {
      let previous = this.previousModelMatrices.get(mesh);
      if (!previous) {
        previous = new THREE.Matrix4();
        this.previousModelMatrices.set(mesh, previous);
      }
      previous.copy(mesh.matrixWorld);
    }
    for (const mesh of this.previousModelMatrices.keys()) {
      if (!this.activeMeshes.has(mesh)) this.previousModelMatrices.delete(mesh);
    }
    for (const [mesh, original] of this.originalCallbacks) {
      if (this.activeMeshes.has(mesh)) continue;
      if (mesh.onBeforeRender === this.wrappedCallbacks.get(mesh)) mesh.onBeforeRender = original;
      this.originalCallbacks.delete(mesh);
      this.wrappedCallbacks.delete(mesh);
    }
    this.previousViewProjection.copy(this.currentViewProjection);
    this.previousView.copy(this.camera.matrixWorldInverse);
    this.historyValid = true;
  }

  override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [mesh, original] of this.originalCallbacks) {
      if (mesh.onBeforeRender === this.wrappedCallbacks.get(mesh)) mesh.onBeforeRender = original;
    }
    this.originalCallbacks.clear();
    this.wrappedCallbacks.clear();
    this.previousModelMatrices.clear();
    this.activeMeshes.clear();
    if (this.target) {
      this.target.depthTexture = null;
      this.target.dispose();
      this.target = null;
    }
    this.material.dispose();
  }
}
