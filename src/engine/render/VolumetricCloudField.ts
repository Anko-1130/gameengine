import * as THREE from 'three';

export interface VolumetricCloudFieldOptions {
  width?: number;
  height?: number;
  depth?: number;
  atlasColumns?: number;
  shadowResolution?: number;
  worldScale?: number;
}

function hash3(x: number, y: number, z: number, period: number): number {
  const wrap = (value: number): number => ((value % period) + period) % period;
  let h = Math.imul(wrap(x), 374761393) + Math.imul(y, 668265263) + Math.imul(wrap(z), 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function smoothNoise3(x: number, y: number, z: number, period: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx0 = x - ix, fy0 = y - iy, fz0 = z - iz;
  const fade = (v: number): number => v * v * (3 - 2 * v);
  const fx = fade(fx0), fy = fade(fy0), fz = fade(fz0);
  const a = THREE.MathUtils.lerp(
    THREE.MathUtils.lerp(hash3(ix, iy, iz, period), hash3(ix + 1, iy, iz, period), fx),
    THREE.MathUtils.lerp(hash3(ix, iy + 1, iz, period), hash3(ix + 1, iy + 1, iz, period), fx), fy,
  );
  const b = THREE.MathUtils.lerp(
    THREE.MathUtils.lerp(hash3(ix, iy, iz + 1, period), hash3(ix + 1, iy, iz + 1, period), fx),
    THREE.MathUtils.lerp(hash3(ix, iy + 1, iz + 1, period), hash3(ix + 1, iy + 1, iz + 1, period), fx), fy,
  );
  return THREE.MathUtils.lerp(a, b, fz);
}

/** Procedural 3D cloud density volume plus a sun-projected transmittance map. */
export class VolumetricCloudField {
  readonly densityTexture: THREE.DataTexture;
  readonly shadowTexture: THREE.DataTexture;
  readonly atlasColumns: number;
  readonly atlasRows: number;
  readonly worldScale: number;
  private readonly width: number;
  private readonly height: number;
  private readonly depth: number;
  private readonly density: Uint8Array;
  private readonly shadowResolution: number;
  private readonly shadowData: Uint8Array;
  private readonly lastSunDirection = new THREE.Vector3(0, -1, 0);
  private readonly sunDirectionScratch = new THREE.Vector3();
  private lastShadowTime = Number.NEGATIVE_INFINITY;
  private disposed = false;

  constructor(options: VolumetricCloudFieldOptions = {}) {
    this.width = options.width ?? 48;
    this.height = options.height ?? 24;
    this.depth = options.depth ?? 48;
    this.atlasColumns = options.atlasColumns ?? 8;
    this.atlasRows = Math.ceil(this.depth / this.atlasColumns);
    this.shadowResolution = options.shadowResolution ?? 128;
    this.worldScale = options.worldScale ?? 256;
    if (![this.width, this.height, this.depth, this.atlasColumns, this.shadowResolution]
      .every(Number.isInteger) ||
      this.width < 16 || this.width > 128 || this.height < 8 || this.height > 64 ||
      this.depth < 16 || this.depth > 128 || this.atlasColumns < 1 ||
      this.atlasColumns > 16 || this.shadowResolution < 32 || this.shadowResolution > 512 ||
      !Number.isFinite(this.worldScale) || this.worldScale <= 0) {
      throw new RangeError('Volumetric cloud field dimensions or world scale are invalid.');
    }

    this.density = new Uint8Array(this.width * this.height * this.depth);
    for (let z = 0; z < this.depth; z++) {
      for (let y = 0; y < this.height; y++) {
        for (let x = 0; x < this.width; x++) {
          const nx = x / this.width, ny = y / this.height, nz = z / this.depth;
          const broad = smoothNoise3(nx * 4, ny * 3, nz * 4, 4);
          const medium = smoothNoise3(nx * 9 + 17, ny * 7 + 31, nz * 9 + 11, 9);
          const fine = smoothNoise3(nx * 19 + 7, ny * 15 + 5, nz * 19 + 23, 19);
          const shape = broad * 0.58 + medium * 0.3 + fine * 0.12;
          const verticalProfile = THREE.MathUtils.smoothstep(ny, 0.08, 0.28) *
            (1 - THREE.MathUtils.smoothstep(ny, 0.66, 0.94));
          const density = THREE.MathUtils.clamp((shape - 0.47) * 3.4, 0, 1) * verticalProfile;
          this.density[(z * this.height + y) * this.width + x] = Math.round(density * 255);
        }
      }
    }

    const atlasWidth = this.width * this.atlasColumns;
    const atlasHeight = this.height * this.atlasRows;
    const atlas = new Uint8Array(atlasWidth * atlasHeight);
    for (let z = 0; z < this.depth; z++) {
      const tileX = z % this.atlasColumns;
      const tileY = Math.floor(z / this.atlasColumns);
      for (let y = 0; y < this.height; y++) {
        for (let x = 0; x < this.width; x++) {
          const source = (z * this.height + y) * this.width + x;
          const target = (tileY * this.height + y) * atlasWidth + tileX * this.width + x;
          atlas[target] = this.density[source];
        }
      }
    }
    this.densityTexture = new THREE.DataTexture(
      atlas, atlasWidth, atlasHeight, THREE.RedFormat, THREE.UnsignedByteType,
    );
    this.densityTexture.name = 'AETHER Volumetric Cloud Density 3D Atlas';
    this.densityTexture.minFilter = THREE.LinearFilter;
    this.densityTexture.magFilter = THREE.LinearFilter;
    this.densityTexture.wrapS = THREE.RepeatWrapping;
    this.densityTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.densityTexture.generateMipmaps = false;
    this.densityTexture.colorSpace = THREE.NoColorSpace;
    this.densityTexture.needsUpdate = true;

    this.shadowData = new Uint8Array(this.shadowResolution * this.shadowResolution);
    this.shadowTexture = new THREE.DataTexture(
      this.shadowData, this.shadowResolution, this.shadowResolution,
      THREE.RedFormat, THREE.UnsignedByteType,
    );
    this.shadowTexture.name = 'AETHER Volumetric Cloud Sun Transmittance';
    this.shadowTexture.minFilter = THREE.LinearFilter;
    this.shadowTexture.magFilter = THREE.LinearFilter;
    this.shadowTexture.wrapS = THREE.RepeatWrapping;
    this.shadowTexture.wrapT = THREE.RepeatWrapping;
    this.shadowTexture.generateMipmaps = false;
    this.shadowTexture.colorSpace = THREE.NoColorSpace;
    this.updateSunDirection(new THREE.Vector3(0.3, 0.82, 0.48));
  }

  private sampleDensity(x: number, y: number, z: number): number {
    const wrap = (value: number, size: number): number => ((value % size) + size) % size;
    const ix = wrap(Math.floor(x * this.width), this.width);
    const iy = THREE.MathUtils.clamp(Math.floor(y * this.height), 0, this.height - 1);
    const iz = wrap(Math.floor(z * this.depth), this.depth);
    return this.density[(iz * this.height + iy) * this.width + ix] / 255;
  }

  updateSunDirection(direction: THREE.Vector3, timeSeconds = 0): void {
    if (this.disposed) return;
    if (![direction.x, direction.y, direction.z].every(Number.isFinite) || direction.lengthSq() < 1e-8) {
      throw new RangeError('Cloud shadow sun direction must be finite and non-zero.');
    }
    if (!Number.isFinite(timeSeconds)) throw new RangeError('Cloud shadow time must be finite.');
    const sun = this.sunDirectionScratch.copy(direction).normalize();
    if (sun.dot(this.lastSunDirection) > 0.99995 && Math.abs(timeSeconds - this.lastShadowTime) < 0.5) return;
    this.lastSunDirection.copy(sun);
    this.lastShadowTime = timeSeconds;
    for (let y = 0; y < this.shadowResolution; y++) {
      for (let x = 0; x < this.shadowResolution; x++) {
        let opticalDepth = 0;
        if (sun.y > 0.015) {
          const groundX = (x + 0.5) / this.shadowResolution;
          const groundZ = (y + 0.5) / this.shadowResolution;
          for (let step = 0; step < 20; step++) {
            const height = 0.18 + (step + 0.5) / 20 * 0.68;
            const travel = (height - 0.05) / Math.max(sun.y, 0.015);
            // Advect the projected optical depth with the same slow cloud drift
            // used by the sky volume, preventing stationary ground shadows.
            const sampleX = groundX + timeSeconds * 0.00068 + sun.x * travel * 0.18;
            const sampleZ = groundZ + timeSeconds * 0.00044 + sun.z * travel * 0.18;
            opticalDepth += this.sampleDensity(sampleX, height, sampleZ) * 0.052;
          }
        }
        const transmittance = Math.exp(-opticalDepth * 4.2);
        this.shadowData[y * this.shadowResolution + x] =
          Math.round(THREE.MathUtils.clamp(transmittance, 0.12, 1) * 255);
      }
    }
    this.shadowTexture.needsUpdate = true;
  }

  get volumeSize(): THREE.Vector3 {
    return new THREE.Vector3(this.width, this.height, this.depth);
  }

  get atlasSize(): THREE.Vector2 {
    return new THREE.Vector2(this.width * this.atlasColumns, this.height * this.atlasRows);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.densityTexture.dispose();
    this.shadowTexture.dispose();
  }
}
