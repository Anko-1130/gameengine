import * as THREE from 'three';
import type { RenderCapabilities } from './RenderCapabilities';

const OUTPUT_DECLARATIONS = `
layout(location = 1) out vec4 aetherGBufferNormalRoughness;
layout(location = 2) out vec4 aetherGBufferAlbedoMetalness;
layout(location = 3) out vec4 aetherGBufferEmissiveAO;
layout(location = 4) out vec4 aetherGBufferFoliageSSS;
layout(location = 5) out vec4 aetherGBufferFoliageSSSParams;
`;

const OUTPUT_WRITES = `
aetherGBufferNormalRoughness = vec4(normalize(normal) * 0.5 + 0.5, max(roughnessFactor, 0.04));
aetherGBufferAlbedoMetalness = vec4(diffuseColor.rgb, metalnessFactor);
aetherGBufferEmissiveAO = vec4(totalEmissiveRadiance, 1.0);
#ifdef AETHER_FOLIAGE_SSS
aetherGBufferFoliageSSS = vec4(
  aetherFoliageTransmissionColor * aetherFoliageScatterProfile() * aetherFoliageTransmissionStrength,
  aetherFoliageScatteringPower
);
aetherGBufferFoliageSSSParams = vec4(aetherFoliageTransmissionWrap, 1.0, 0.0, 0.0);
#else
aetherGBufferFoliageSSS = vec4(0.0);
aetherGBufferFoliageSSSParams = vec4(0.0);
#endif
`;

/**
 * Adds the Aether MRT outputs to Three.js standard/physical material shaders.
 * The original forward color remains at attachment zero, so an enabled capture
 * does not change the current forward-rendered image.
 */
export function injectDeferredGBufferOutputs(fragmentShader: string): string | null {
  if (fragmentShader.includes('aetherGBufferNormalRoughness')) return fragmentShader;
  const mainMarker = 'void main() {';
  const opaqueMarker = '#include <opaque_fragment>';
  if (!fragmentShader.includes(mainMarker) || !fragmentShader.includes(opaqueMarker)) return null;

  const withDeclarations = fragmentShader.replace(mainMarker, OUTPUT_DECLARATIONS + '\n' + mainMarker);
  if (withDeclarations === fragmentShader) return null;
  return withDeclarations.replace(opaqueMarker, opaqueMarker + '\n' + OUTPUT_WRITES);
}

interface OriginalMaterialHooks {
  onBeforeCompile: THREE.Material['onBeforeCompile'];
  customProgramCacheKey: THREE.Material['customProgramCacheKey'];
  wrappedOnBeforeCompile: THREE.Material['onBeforeCompile'];
  wrappedProgramCacheKey: THREE.Material['customProgramCacheKey'];
}

/**
 * Optional six-target material buffer for the hybrid deferred pipeline.
 *
 * Attachment 0 retains Three.js' original lit color for compatibility.
 * Attachments 1-3 store view normal/roughness, base color/metalness, and
 * emissive/AO. Attachments 4-5 carry optional per-pixel foliage SSS profile data. Non-standard materials and transparent materials remain on the
 * established forward path. The G-buffer is opt-in to avoid extra GPU work on
 * projects that do not consume it yet.
 */
export class DeferredGBuffer {
  private target: THREE.WebGLRenderTarget | null = null;
  private readonly originalHooks = new Map<THREE.Material, OriginalMaterialHooks>();
  private disposed = false;

  constructor(
    capabilities: Pick<RenderCapabilities, 'supportsDeferredGBuffer'>,
    width = 1,
    height = 1,
  ) {
    if (capabilities.supportsDeferredGBuffer) this.allocate(width, height);
  }

  get supported(): boolean {
    return this.target !== null && !this.disposed;
  }

  get width(): number {
    return this.target?.width ?? 0;
  }

  get height(): number {
    return this.target?.height ?? 0;
  }

  get depthTexture(): THREE.DepthTexture | null {
    return this.target?.depthTexture ?? null;
  }

  get textures(): readonly THREE.Texture[] {
    return this.target?.textures ?? [];
  }

  resize(width: number, height: number): void {
    if (!this.target || this.disposed) return;
    this.target.setSize(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
  }

  capture(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): boolean {
    if (!this.target || this.disposed) return false;
    this.installMaterialHooks(scene);

    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    const previousClearColor = renderer.getClearColor(new THREE.Color()).clone();
    const previousClearAlpha = renderer.getClearAlpha();

    try {
      renderer.setRenderTarget(this.target);
      renderer.autoClear = false;
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, true);
      renderer.render(scene, camera);
    } finally {
      renderer.setRenderTarget(previousTarget);
      renderer.autoClear = previousAutoClear;
      renderer.setClearColor(previousClearColor, previousClearAlpha);
    }

    return true;
  }

  private allocate(width: number, height: number): void {
    const depthTexture = new THREE.DepthTexture(
      Math.max(1, Math.floor(width)),
      Math.max(1, Math.floor(height)),
      THREE.UnsignedIntType,
    );
    depthTexture.minFilter = THREE.NearestFilter;
    depthTexture.magFilter = THREE.NearestFilter;

    this.target = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(width)),
      Math.max(1, Math.floor(height)),
      {
        count: 6,
        format: THREE.RGBAFormat,
        type: THREE.HalfFloatType,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: true,
        depthTexture,
        stencilBuffer: false,
      },
    );

    const names = [
      'Aether Forward Color',
      'Aether View Normal + Roughness',
      'Aether Base Color + Metalness',
      'Aether Emissive + AO',
      'Aether Foliage SSS Profile (RGB Transmission, A Scattering Power)',
      'Aether Foliage SSS Parameters (R Wrap, G Enabled)',
    ];
    for (let index = 0; index < this.target.textures.length; index++) {
      this.target.textures[index].name = names[index] ?? `Aether G-Buffer ${index}`;
      this.target.textures[index].colorSpace = THREE.NoColorSpace;
    }
  }

  private installMaterialHooks(scene: THREE.Scene): void {
    scene.traverse(object => {
      if (!(object as THREE.Mesh).isMesh) return;
      const mesh = object as THREE.Mesh;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];

      for (const material of materials) {
        const standard = material as THREE.MeshStandardMaterial;
        if (material.transparent || (!standard.isMeshStandardMaterial && !('isMeshPhysicalMaterial' in material))) continue;
        if (this.originalHooks.has(material)) continue;

        const originalOnBeforeCompile = material.onBeforeCompile;
        const originalProgramCacheKey = material.customProgramCacheKey;
        const wrappedOnBeforeCompile: THREE.Material['onBeforeCompile'] = (shader, activeRenderer) => {
          originalOnBeforeCompile.call(material, shader, activeRenderer);
          const patchedShader = injectDeferredGBufferOutputs(shader.fragmentShader);
          if (patchedShader) shader.fragmentShader = patchedShader;
        };
        const wrappedProgramCacheKey: THREE.Material['customProgramCacheKey'] = () =>
          originalProgramCacheKey.call(material) + '|aether-mrt-gbuffer-v1';

        this.originalHooks.set(material, {
          onBeforeCompile: originalOnBeforeCompile,
          customProgramCacheKey: originalProgramCacheKey,
          wrappedOnBeforeCompile,
          wrappedProgramCacheKey,
        });
        material.onBeforeCompile = wrappedOnBeforeCompile;
        material.customProgramCacheKey = wrappedProgramCacheKey;
        material.needsUpdate = true;
      }
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const [material, hooks] of this.originalHooks) {
      if (material.onBeforeCompile === hooks.wrappedOnBeforeCompile) {
        material.onBeforeCompile = hooks.onBeforeCompile;
      }
      if (material.customProgramCacheKey === hooks.wrappedProgramCacheKey) {
        material.customProgramCacheKey = hooks.customProgramCacheKey;
      }
      material.needsUpdate = true;
    }
    this.originalHooks.clear();
    this.target?.dispose();
    this.target = null;
  }
}
