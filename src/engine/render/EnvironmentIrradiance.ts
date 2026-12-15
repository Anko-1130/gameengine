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
    const previousProbe = this.probe;
    const temporarilyRemoveProbe = previousProbe !== null && source === this.world;
    if (temporarilyRemoveProbe && previousProbe) this.world.remove(previousProbe);

    const previousToneMapping = this.renderer.toneMapping;
    const previousOutputColorSpace = this.renderer.outputColorSpace;

    try {
      // SH coefficients represent radiance, so avoid applying the editor's
      // display tone mapping while producing the cubemap.
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      camera.update(this.renderer, source);
      // The capture is complete now; restore the previous probe while the
      // asynchronous cubemap readback is in flight.
      if (temporarilyRemoveProbe && previousProbe && this.probe === previousProbe) {
        this.world.add(previousProbe);
      }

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
      if (
        temporarilyRemoveProbe && previousProbe && this.probe === previousProbe &&
        !this.disposed && previousProbe.parent !== this.world
      ) {
        this.world.add(previousProbe);
      }
      target.dispose();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    if (this.probe) this.world.remove(this.probe);
    this.probe = null;
  }
}
