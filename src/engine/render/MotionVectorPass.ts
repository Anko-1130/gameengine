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
uniform float uAetherPreviousTransformValid;
uniform sampler2D uAetherPreviousBoneTexture;
uniform float uAetherPreviousBoneTextureHeight;
uniform float uAetherPreviousWindEnabled;
uniform float uAetherPreviousWindTime;
uniform float uAetherPreviousWindAmplitude;
uniform float uAetherPreviousWindFrequency;
uniform float uAetherPreviousWindSpeed;
uniform float uAetherPreviousWindGust;
uniform float uAetherPreviousWindBaseY;
uniform float uAetherPreviousWindTopY;
uniform float uAetherPreviousMorphInfluences[8];
varying vec4 vAetherPreviousClip;
varying float vAetherPreviousLinearDepth;
varying float vAetherMotionValid;
mat4 aetherGetPreviousBoneMatrix(float boneIndex) {
  float row = (boneIndex + 0.5) / max(uAetherPreviousBoneTextureHeight, 1.0);
  vec4 c0 = texture2D(uAetherPreviousBoneTexture, vec2(0.125, row));
  vec4 c1 = texture2D(uAetherPreviousBoneTexture, vec2(0.375, row));
  vec4 c2 = texture2D(uAetherPreviousBoneTexture, vec2(0.625, row));
  vec4 c3 = texture2D(uAetherPreviousBoneTexture, vec2(0.875, row));
  return mat4(c0, c1, c2, c3);
}`,
  );
  shader.vertexShader = shader.vertexShader.replace(
    '#include <project_vertex>',
    `#include <project_vertex>
vec3 aetherPreviousPosition = position;
if (uAetherPreviousWindEnabled > 0.5) {
  float heightT = clamp((position.y - uAetherPreviousWindBaseY) /
    max(uAetherPreviousWindTopY - uAetherPreviousWindBaseY, 0.001), 0.0, 1.0);
  float heightWeight = heightT * heightT * (3.0 - 2.0 * heightT);
  vec3 windOrigin = modelMatrix[3].xyz;
  #ifdef USE_INSTANCING
    windOrigin = instanceMatrix[3].xyz;
  #endif
  float phase = uAetherPreviousWindTime * uAetherPreviousWindSpeed +
    dot(windOrigin.xz, vec2(uAetherPreviousWindFrequency, uAetherPreviousWindFrequency * 0.73));
  float wave = sin(phase + position.y * 0.45) * uAetherPreviousWindAmplitude;
  float detailPhase = phase * 1.37 + position.y * 1.13 +
    dot(position.xz, vec2(0.17, -0.13));
  float detail = sin(detailPhase) * uAetherPreviousWindAmplitude * 0.22;
  float gust = sin(uAetherPreviousWindTime * uAetherPreviousWindSpeed * 0.31 +
    dot(windOrigin.xz, vec2(0.031, -0.047))) *
    uAetherPreviousWindAmplitude * uAetherPreviousWindGust;
  aetherPreviousPosition.x += (wave + detail + gust) * heightWeight;
  aetherPreviousPosition.z += (wave * 0.38 + detail * 0.62 + gust * 0.25) * heightWeight;
}
#ifdef USE_MORPHTARGETS
  #if MORPHTARGETS_COUNT > 0
    #ifdef MORPHTARGETS_RELATIVE
      aetherPreviousPosition += morphTarget0 * uAetherPreviousMorphInfluences[0];
    #else
      aetherPreviousPosition += (morphTarget0 - position) * uAetherPreviousMorphInfluences[0];
    #endif
  #endif
  #if MORPHTARGETS_COUNT > 1
    #ifdef MORPHTARGETS_RELATIVE
      aetherPreviousPosition += morphTarget1 * uAetherPreviousMorphInfluences[1];
    #else
      aetherPreviousPosition += (morphTarget1 - position) * uAetherPreviousMorphInfluences[1];
    #endif
  #endif
  #if MORPHTARGETS_COUNT > 2
    #ifdef MORPHTARGETS_RELATIVE
      aetherPreviousPosition += morphTarget2 * uAetherPreviousMorphInfluences[2];
    #else
      aetherPreviousPosition += (morphTarget2 - position) * uAetherPreviousMorphInfluences[2];
    #endif
  #endif
  #if MORPHTARGETS_COUNT > 3
    #ifdef MORPHTARGETS_RELATIVE
      aetherPreviousPosition += morphTarget3 * uAetherPreviousMorphInfluences[3];
    #else
      aetherPreviousPosition += (morphTarget3 - position) * uAetherPreviousMorphInfluences[3];
    #endif
  #endif
  #if MORPHTARGETS_COUNT > 4
    #ifdef MORPHTARGETS_RELATIVE
      aetherPreviousPosition += morphTarget4 * uAetherPreviousMorphInfluences[4];
    #else
      aetherPreviousPosition += (morphTarget4 - position) * uAetherPreviousMorphInfluences[4];
    #endif
  #endif
  #if MORPHTARGETS_COUNT > 5
    #ifdef MORPHTARGETS_RELATIVE
      aetherPreviousPosition += morphTarget5 * uAetherPreviousMorphInfluences[5];
    #else
      aetherPreviousPosition += (morphTarget5 - position) * uAetherPreviousMorphInfluences[5];
    #endif
  #endif
  #if MORPHTARGETS_COUNT > 6
    #ifdef MORPHTARGETS_RELATIVE
      aetherPreviousPosition += morphTarget6 * uAetherPreviousMorphInfluences[6];
    #else
      aetherPreviousPosition += (morphTarget6 - position) * uAetherPreviousMorphInfluences[6];
    #endif
  #endif
  #if MORPHTARGETS_COUNT > 7
    #ifdef MORPHTARGETS_RELATIVE
      aetherPreviousPosition += morphTarget7 * uAetherPreviousMorphInfluences[7];
    #else
      aetherPreviousPosition += (morphTarget7 - position) * uAetherPreviousMorphInfluences[7];
    #endif
  #endif
#endif
vec4 aetherPreviousLocalPosition = vec4(aetherPreviousPosition, 1.0);
#ifdef USE_SKINNING
  vec4 previousSkinVertex = bindMatrix * aetherPreviousLocalPosition;
  vec4 previousSkinned = vec4(0.0);
  previousSkinned += aetherGetPreviousBoneMatrix(skinIndex.x) * previousSkinVertex * skinWeight.x;
  previousSkinned += aetherGetPreviousBoneMatrix(skinIndex.y) * previousSkinVertex * skinWeight.y;
  previousSkinned += aetherGetPreviousBoneMatrix(skinIndex.z) * previousSkinVertex * skinWeight.z;
  previousSkinned += aetherGetPreviousBoneMatrix(skinIndex.w) * previousSkinVertex * skinWeight.w;
  aetherPreviousLocalPosition = bindMatrixInverse * previousSkinned;
#endif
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
uniform vec2 uAetherResolution;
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

type WindMotionState = {
  time: number;
  amplitude: number;
  frequency: number;
  speed: number;
  gust: number;
  baseY: number;
  topY: number;
};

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
  private readonly activeSkeletons = new Set<THREE.Skeleton>();
  private readonly previousSkeletonTextures = new Map<THREE.Skeleton, THREE.DataTexture>();
  private readonly previousSkeletonMatrices = new Map<THREE.Skeleton, Float32Array>();
  private readonly previousWindTimes = new Map<THREE.Mesh, number>();
  private readonly previousMorphInfluences = new Map<THREE.Mesh, Float32Array>();
  private readonly dummyBoneTexture = new THREE.DataTexture(new Float32Array(16), 4, 1, THREE.RGBAFormat, THREE.FloatType);
  private historyValid = false;
  private disposed = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
    private readonly gBuffer: DeferredGBuffer,
  ) {
    super();
    this.dummyBoneTexture.minFilter = THREE.NearestFilter;
    this.dummyBoneTexture.magFilter = THREE.NearestFilter;
    this.dummyBoneTexture.generateMipmaps = false;
    this.dummyBoneTexture.needsUpdate = true;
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
      shader.uniforms.uAetherPreviousBoneTexture = { value: this.dummyBoneTexture };
      shader.uniforms.uAetherPreviousBoneTextureHeight = { value: 1 };
      shader.uniforms.uAetherPreviousWindEnabled = { value: 0 };
      shader.uniforms.uAetherPreviousWindTime = { value: 0 };
      shader.uniforms.uAetherPreviousWindAmplitude = { value: 0 };
      shader.uniforms.uAetherPreviousWindFrequency = { value: 0 };
      shader.uniforms.uAetherPreviousWindSpeed = { value: 1 };
      shader.uniforms.uAetherPreviousWindGust = { value: 0 };
      shader.uniforms.uAetherPreviousWindBaseY = { value: 0 };
      shader.uniforms.uAetherPreviousWindTopY = { value: 1 };
      shader.uniforms.uAetherPreviousMorphInfluences = { value: new Float32Array(8) };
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
    this.activeSkeletons.clear();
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
        const morphInfluences = mesh.morphTargetInfluences;
        const previousMorph = this.previousMorphInfluences.get(mesh);
        const morphUniform = shader.uniforms.uAetherPreviousMorphInfluences.value as Float32Array;
        for (let morphIndex = 0; morphIndex < morphUniform.length; morphIndex++) {
          morphUniform[morphIndex] = previousMorph?.[morphIndex] ??
            morphInfluences?.[morphIndex] ?? 0;
        }
        shader.uniforms.uAetherPreviousTransformValid.value = 1;

        const skinned = mesh as THREE.SkinnedMesh;
        if (skinned.isSkinnedMesh && skinned.skeleton) {
          const skeleton = skinned.skeleton;
          this.activeSkeletons.add(skeleton);
          let previousTexture = this.previousSkeletonTextures.get(skeleton);
          let previousMatrices = this.previousSkeletonMatrices.get(skeleton);
          if (!previousTexture || !previousMatrices) {
            const boneCount = Math.max(1, skeleton.bones.length);
            previousMatrices = new Float32Array(boneCount * 16);
            const currentBoneMatrices = skeleton.boneMatrices;
            if (currentBoneMatrices) {
              previousMatrices.set(currentBoneMatrices.subarray(0, previousMatrices.length));
            } else {
              shader.uniforms.uAetherPreviousTransformValid.value = 0;
            }
            previousTexture = new THREE.DataTexture(
              previousMatrices, 4, boneCount, THREE.RGBAFormat, THREE.FloatType,
            );
            previousTexture.minFilter = THREE.NearestFilter;
            previousTexture.magFilter = THREE.NearestFilter;
            previousTexture.generateMipmaps = false;
            previousTexture.flipY = false;
            previousTexture.needsUpdate = true;
            this.previousSkeletonMatrices.set(skeleton, previousMatrices);
            this.previousSkeletonTextures.set(skeleton, previousTexture);
          }
          shader.uniforms.uAetherPreviousBoneTexture.value = previousTexture;
          shader.uniforms.uAetherPreviousBoneTextureHeight.value = Math.max(1, skeleton.bones.length);
        } else {
          shader.uniforms.uAetherPreviousBoneTexture.value = this.dummyBoneTexture;
          shader.uniforms.uAetherPreviousBoneTextureHeight.value = 1;
        }

        const wind = mesh.userData.aetherWindMotion as WindMotionState | undefined;
        shader.uniforms.uAetherPreviousWindEnabled.value = wind ? 1 : 0;
        if (wind) {
          shader.uniforms.uAetherPreviousWindTime.value = this.previousWindTimes.get(mesh) ?? wind.time;
          shader.uniforms.uAetherPreviousWindAmplitude.value = wind.amplitude;
          shader.uniforms.uAetherPreviousWindFrequency.value = wind.frequency;
          shader.uniforms.uAetherPreviousWindSpeed.value = wind.speed;
          shader.uniforms.uAetherPreviousWindGust.value = wind.gust;
          shader.uniforms.uAetherPreviousWindBaseY.value = wind.baseY;
          shader.uniforms.uAetherPreviousWindTopY.value = wind.topY;
        }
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
    for (const mesh of this.activeMeshes) {
      const wind = mesh.userData.aetherWindMotion as WindMotionState | undefined;
      if (wind) this.previousWindTimes.set(mesh, wind.time);
      else this.previousWindTimes.delete(mesh);
      const influences = mesh.morphTargetInfluences;
      if (influences?.length) {
        const previous = this.previousMorphInfluences.get(mesh) ?? new Float32Array(8);
        previous.fill(0);
        for (let index = 0; index < Math.min(influences.length, previous.length); index++) {
          previous[index] = influences[index];
        }
        this.previousMorphInfluences.set(mesh, previous);
      } else {
        this.previousMorphInfluences.delete(mesh);
      }
    }
    for (const mesh of this.previousWindTimes.keys()) {
      if (!this.activeMeshes.has(mesh)) this.previousWindTimes.delete(mesh);
    }
    for (const mesh of this.previousMorphInfluences.keys()) {
      if (!this.activeMeshes.has(mesh)) this.previousMorphInfluences.delete(mesh);
    }
    for (const skeleton of this.activeSkeletons) {
      const previous = this.previousSkeletonMatrices.get(skeleton);
      const texture = this.previousSkeletonTextures.get(skeleton);
      if (!previous || !texture) continue;
      const currentBoneMatrices = skeleton.boneMatrices;
      if (currentBoneMatrices) {
        previous.set(currentBoneMatrices.subarray(0, previous.length));
        texture.needsUpdate = true;
      }
    }
    for (const [skeleton, texture] of this.previousSkeletonTextures) {
      if (this.activeSkeletons.has(skeleton)) continue;
      texture.dispose();
      this.previousSkeletonTextures.delete(skeleton);
      this.previousSkeletonMatrices.delete(skeleton);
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
    this.activeSkeletons.clear();
    this.previousWindTimes.clear();
    this.previousMorphInfluences.clear();
    for (const texture of this.previousSkeletonTextures.values()) texture.dispose();
    this.previousSkeletonTextures.clear();
    this.previousSkeletonMatrices.clear();
    this.dummyBoneTexture.dispose();
    if (this.target) {
      this.target.depthTexture = null;
      this.target.dispose();
      this.target = null;
    }
    this.material.dispose();
  }
}
