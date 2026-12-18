import * as THREE from 'three';
import { CubeRenderTarget } from 'three/webgpu';
import type { WebGPURenderer } from 'three/webgpu';

export type ReflectionProbeBackend = 'webgl' | 'webgpu';

export type ReflectionProbeUpdateMode = 'on-demand' | 'interval' | 'every-frame';

export interface ReflectionProbeOptions {
  resolution?: number;
  near?: number;
  far?: number;
  updateMode?: ReflectionProbeUpdateMode;
  intervalSeconds?: number;
  influenceRadius?: number;
  boxHalfExtents?: THREE.Vector3;
  /** World-space orientation of the influence box. */
  boxRotation?: THREE.Quaternion;
  backend?: ReflectionProbeBackend;
}

/**
 * Local cubemap capture. Captures are budgeted explicitly because each update
 * renders six views of the scene.
 */
export class ReflectionProbeComponent {
  renderTarget: THREE.WebGLCubeRenderTarget | CubeRenderTarget;
  camera: THREE.CubeCamera;
  backend: ReflectionProbeBackend;
  private readonly resolution: number;
  private readonly near: number;
  private readonly far: number;
  readonly position = new THREE.Vector3();
  readonly updateMode: ReflectionProbeUpdateMode;
  readonly intervalSeconds: number;
  readonly influenceRadius: number;
  readonly boxHalfExtents: THREE.Vector3 | null;
  readonly boxRotation: THREE.Quaternion;

  private elapsed = 0;
  private dirty = true;
  private disposed = false;

  constructor(options: ReflectionProbeOptions = {}) {
    const resolution = options.resolution ?? 128;
    const near = options.near ?? 0.1;
    const far = options.far ?? 100;
    this.resolution = resolution;
    this.near = near;
    this.far = far;
    this.backend = options.backend ?? 'webgl';
    const interval = options.intervalSeconds ?? 1;
    const influenceRadius = options.influenceRadius ?? 24;
    const boxHalfExtents = options.boxHalfExtents?.clone() ?? null;
    const boxRotation = options.boxRotation?.clone() ?? new THREE.Quaternion();

    if (!Number.isInteger(resolution) || resolution < 16 || resolution > 2048) {
      throw new RangeError('Reflection probe resolution must be an integer from 16 to 2048.');
    }
    if (!Number.isFinite(near) || near <= 0 || !Number.isFinite(far) || far <= near) {
      throw new RangeError('Reflection probe clipping planes are invalid.');
    }
    if (!Number.isFinite(influenceRadius) || influenceRadius <= 0) {
      throw new RangeError('Reflection probe influenceRadius must be positive.');
    }
    if (boxHalfExtents && ![boxHalfExtents.x, boxHalfExtents.y, boxHalfExtents.z].every(value => Number.isFinite(value) && value > 0)) {
      throw new RangeError('Reflection probe boxHalfExtents must contain finite positive values.');
    }
    if (![boxRotation.x, boxRotation.y, boxRotation.z, boxRotation.w].every(Number.isFinite) ||
        boxRotation.lengthSq() < 1e-8) {
      throw new RangeError('Reflection probe boxRotation must be a finite non-zero quaternion.');
    }
    boxRotation.normalize();
    if (!Number.isFinite(interval) || interval <= 0) {
      throw new RangeError('Reflection probe intervalSeconds must be positive.');
    }

    this.updateMode = options.updateMode ?? 'on-demand';
    this.intervalSeconds = interval;
    this.influenceRadius = influenceRadius;
    this.boxHalfExtents = boxHalfExtents;
    this.boxRotation = boxRotation;
    this.renderTarget = this.createRenderTarget(this.backend);
    this.camera = new THREE.CubeCamera(near, far, this.renderTarget);
  }

  get texture(): THREE.CubeTexture {
    return this.renderTarget.texture;
  }

  private createRenderTarget(backend: ReflectionProbeBackend): THREE.WebGLCubeRenderTarget | CubeRenderTarget {
    const options = {
      format: THREE.RGBAFormat,
      type: backend === 'webgpu' ? THREE.HalfFloatType : THREE.UnsignedByteType,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
    };
    if (backend === 'webgpu') {
      const target = new CubeRenderTarget(this.resolution, options);
      target.texture.mapping = THREE.CubeReflectionMapping;
      return target;
    }
    const target = new THREE.WebGLCubeRenderTarget(this.resolution, options);
    target.texture.mapping = THREE.CubeReflectionMapping;
    return target;
  }

  /** Switches the cubemap resource to the renderer's native backend without changing probe settings. */
  setBackend(backend: ReflectionProbeBackend): void {
    if (this.disposed || this.backend === backend) return;
    this.renderTarget.dispose();
    this.backend = backend;
    this.renderTarget = this.createRenderTarget(backend);
    this.camera = new THREE.CubeCamera(this.near, this.far, this.renderTarget);
    this.dirty = true;
  }

  /** Recreates backend-owned GPU resources after a device/context loss. */
  recreateBackendResources(backend: ReflectionProbeBackend = this.backend): void {
    if (this.disposed) return;
    this.renderTarget.dispose();
    this.backend = backend;
    this.renderTarget = this.createRenderTarget(backend);
    this.camera = new THREE.CubeCamera(this.near, this.far, this.renderTarget);
    this.elapsed = 0;
    this.dirty = true;
  }

  /** True when the update policy requests a capture this frame. */
  shouldCapture(deltaSeconds = 0): boolean {
    if (this.disposed) return false;
    if (this.updateMode === 'interval' && Number.isFinite(deltaSeconds) && deltaSeconds > 0) {
      this.elapsed += deltaSeconds;
      if (this.elapsed >= this.intervalSeconds) {
        this.elapsed %= this.intervalSeconds;
        this.dirty = true;
      }
    }
    return this.updateMode === 'every-frame' || this.dirty;
  }

  markCaptured(): void {
    if (!this.disposed) this.dirty = false;
  }

  get needsUpdate(): boolean {
    return this.dirty;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  setPosition(position: THREE.Vector3): void {
    if (this.position.distanceToSquared(position) <= 1e-8) return;
    this.position.copy(position);
    this.dirty = true;
  }

  setBoxRotation(rotation: THREE.Quaternion): void {
    if (this.disposed) return;
    if (![rotation.x, rotation.y, rotation.z, rotation.w].every(Number.isFinite) ||
        rotation.lengthSq() < 1e-8) {
      throw new RangeError('Reflection probe boxRotation must be a finite non-zero quaternion.');
    }
    const next = rotation.clone().normalize();
    if (this.boxRotation.angleTo(next) <= 1e-7) return;
    this.boxRotation.copy(next);
    this.dirty = true;
  }

  markDirty(): void {
    if (!this.disposed) this.dirty = true;
  }

  update(
    renderer: THREE.WebGLRenderer | WebGPURenderer,
    scene: THREE.Scene,
    deltaSeconds = 0,
    excludeObject?: THREE.Object3D,
  ): boolean {
    if (!this.shouldCapture(deltaSeconds)) return false;

    const previousVisible = excludeObject?.visible;
    try {
      if (excludeObject) excludeObject.visible = false;
      this.camera.position.copy(this.position);
      this.camera.update(renderer, scene);
      this.markCaptured();
    } finally {
      if (excludeObject && previousVisible !== undefined) excludeObject.visible = previousVisible;
    }

    return true;
  }

  applyTo(material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial): void {
    if (this.disposed) throw new Error('Cannot bind a disposed reflection probe.');
    material.envMap = this.texture;
    material.needsUpdate = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderTarget.dispose();
  }
}
