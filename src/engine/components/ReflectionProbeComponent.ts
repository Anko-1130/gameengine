import * as THREE from 'three';

export type ReflectionProbeUpdateMode = 'on-demand' | 'interval' | 'every-frame';

export interface ReflectionProbeOptions {
  resolution?: number;
  near?: number;
  far?: number;
  updateMode?: ReflectionProbeUpdateMode;
  intervalSeconds?: number;
  influenceRadius?: number;
  boxHalfExtents?: THREE.Vector3;
}

/**
 * Local cubemap capture. Captures are budgeted explicitly because each update
 * renders six views of the scene.
 */
export class ReflectionProbeComponent {
  readonly renderTarget: THREE.WebGLCubeRenderTarget;
  readonly camera: THREE.CubeCamera;
  readonly position = new THREE.Vector3();
  readonly updateMode: ReflectionProbeUpdateMode;
  readonly intervalSeconds: number;
  readonly influenceRadius: number;
  readonly boxHalfExtents: THREE.Vector3 | null;

  private elapsed = 0;
  private dirty = true;
  private disposed = false;

  constructor(options: ReflectionProbeOptions = {}) {
    const resolution = options.resolution ?? 128;
    const near = options.near ?? 0.1;
    const far = options.far ?? 100;
    const interval = options.intervalSeconds ?? 1;
    const influenceRadius = options.influenceRadius ?? 24;
    const boxHalfExtents = options.boxHalfExtents?.clone() ?? null;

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
    if (!Number.isFinite(interval) || interval <= 0) {
      throw new RangeError('Reflection probe intervalSeconds must be positive.');
    }

    this.updateMode = options.updateMode ?? 'on-demand';
    this.intervalSeconds = interval;
    this.influenceRadius = influenceRadius;
    this.boxHalfExtents = boxHalfExtents;
    this.renderTarget = new THREE.WebGLCubeRenderTarget(resolution, {
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
    });
    this.renderTarget.texture.mapping = THREE.CubeReflectionMapping;
    this.camera = new THREE.CubeCamera(near, far, this.renderTarget);
  }

  get texture(): THREE.CubeTexture {
    return this.renderTarget.texture;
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

  markDirty(): void {
    if (!this.disposed) this.dirty = true;
  }

  update(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    deltaSeconds = 0,
    excludeObject?: THREE.Object3D,
  ): boolean {
    if (this.disposed) return false;

    if (this.updateMode === 'interval' && Number.isFinite(deltaSeconds) && deltaSeconds > 0) {
      this.elapsed += deltaSeconds;
      if (this.elapsed >= this.intervalSeconds) {
        this.elapsed %= this.intervalSeconds;
        this.dirty = true;
      }
    }

    const shouldCapture = this.updateMode === 'every-frame' || this.dirty;
    if (!shouldCapture) return false;

    const previousVisible = excludeObject?.visible;
    try {
      if (excludeObject) excludeObject.visible = false;
      this.camera.position.copy(this.position);
      this.camera.update(renderer, scene);
      this.dirty = false;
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
