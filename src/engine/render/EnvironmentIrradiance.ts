import * as THREE from 'three';
import { LightProbeGenerator } from 'three/addons/lights/LightProbeGenerator.js';

/**
 * Builds a low-frequency diffuse irradiance probe from the active environment.
 * Specular reflections continue to use the existing PMREM and local reflection
 * probes; this component adds spherical-harmonic diffuse environment lighting.
 */
export class EnvironmentIrradiance {
  private probe: THREE.LightProbe | null = null;
  private generation = 0;
  private disposed = false;
  private enabled = true;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly world: THREE.Scene,
    private readonly supportsFloatColorBuffer: boolean,
    private readonly resolution = 32,
    private readonly intensity = 0.18,
  ) {}

  get hasProbe(): boolean {
    return this.probe !== null;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.probe) this.probe.intensity = enabled ? this.intensity : 0;
  }

  async updateFromTexture(texture: THREE.Texture): Promise<boolean> {
    const source = new THREE.Scene();
    source.background = texture;
    return this.updateFromScene(source);
  }

  async updateFromScene(source: THREE.Scene): Promise<boolean> {
    if (this.disposed) return false;
    const generation = ++this.generation;
    const target = new THREE.WebGLCubeRenderTarget(this.resolution, {
      format: THREE.RGBAFormat,
      type: this.supportsFloatColorBuffer ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
      depthBuffer: true,
      stencilBuffer: false,
    });
    target.texture.colorSpace = THREE.NoColorSpace;
    const camera = new THREE.CubeCamera(0.1, 100, target);
    const hiddenProbes = this.hideLightProbes(source);
    const previousToneMapping = this.renderer.toneMapping;
    const previousOutputColorSpace = this.renderer.outputColorSpace;

    try {
      // SH coefficients represent radiance, so avoid applying the editor's
      // display tone mapping while producing the cubemap.
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      camera.update(this.renderer, source);
      // Cubemap rendering is synchronous; restore display settings before the
      // asynchronous pixel readback yields control to the normal render loop.
      this.renderer.toneMapping = previousToneMapping;
      this.renderer.outputColorSpace = previousOutputColorSpace;
      this.restoreLightProbes(hiddenProbes);
      const nextProbe = await LightProbeGenerator.fromCubeRenderTarget(this.renderer, target);
      if (this.disposed || generation !== this.generation) return false;

      nextProbe.intensity = this.enabled ? this.intensity : 0;
      nextProbe.userData.aetherGlobalIrradiance = true;
      if (this.probe) this.world.remove(this.probe);
      this.probe = nextProbe;
      this.world.add(nextProbe);
      return true;
    } finally {
      this.renderer.toneMapping = previousToneMapping;
      this.renderer.outputColorSpace = previousOutputColorSpace;
      this.restoreLightProbes(hiddenProbes);
      target.dispose();
    }
  }

  async captureLocalProbe(
    position: THREE.Vector3,
    radius: number,
    resolution = this.resolution,
    source: THREE.Scene = this.world,
  ): Promise<THREE.LightProbe | null> {
    if (this.disposed) return null;
    if (!Number.isFinite(radius) || radius <= 0) {
      throw new RangeError('Local irradiance probe radius must be positive.');
    }
    if (!Number.isInteger(resolution) || resolution < 16 || resolution > 1024) {
      throw new RangeError('Local irradiance probe resolution must be an integer from 16 to 1024.');
    }

    const target = new THREE.WebGLCubeRenderTarget(resolution, {
      format: THREE.RGBAFormat,
      type: this.supportsFloatColorBuffer ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
      depthBuffer: true,
      stencilBuffer: false,
    });
    target.texture.colorSpace = THREE.NoColorSpace;
    const camera = new THREE.CubeCamera(0.1, 100, target);
    camera.position.copy(position);
    const hiddenProbes = this.hideLightProbes(source);
    const previousToneMapping = this.renderer.toneMapping;
    const previousOutputColorSpace = this.renderer.outputColorSpace;
    try {
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      camera.update(this.renderer, source);
      // Do not leave the shared renderer in linear/no-tone-map mode while the
      // asynchronous readback is pending.
      this.renderer.toneMapping = previousToneMapping;
      this.renderer.outputColorSpace = previousOutputColorSpace;
      this.restoreLightProbes(hiddenProbes);
      const localProbe = await LightProbeGenerator.fromCubeRenderTarget(this.renderer, target);
      if (this.disposed) return null;
      localProbe.position.copy(position);
      localProbe.intensity = 1;
      localProbe.userData.aetherProbeRadius = radius;
      localProbe.userData.aetherGlobalIrradiance = false;
      this.world.add(localProbe);
      return localProbe;
    } finally {
      this.restoreLightProbes(hiddenProbes);
      this.renderer.toneMapping = previousToneMapping;
      this.renderer.outputColorSpace = previousOutputColorSpace;
      target.dispose();
    }
  }

  private hideLightProbes(source: THREE.Scene): Array<{ probe: THREE.LightProbe; visible: boolean }> {
    const hidden: Array<{ probe: THREE.LightProbe; visible: boolean }> = [];
    source.traverse(object => {
      const probe = object as THREE.LightProbe;
      if (!probe.isLightProbe) return;
      hidden.push({ probe, visible: probe.visible });
      probe.visible = false;
    });
    return hidden;
  }

  private restoreLightProbes(hidden: Array<{ probe: THREE.LightProbe; visible: boolean }>): void {
    for (const entry of hidden) entry.probe.visible = entry.visible;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    if (this.probe) this.world.remove(this.probe);
    this.probe = null;
  }
}
