import * as THREE from 'three';

export interface GIProbeVolumeOptions {
  bounds: THREE.Box3;
  spacing: number | THREE.Vector3;
  maxProbes?: number;
  captureResolution?: number;
  captureRadius?: number;
  leakReduction?: number;
  /** Uniform visibility rays per probe: 14, 26, 42, or 64. */
  occlusionSamples?: 14 | 26 | 42 | 64;
}

export interface GIProbeOcclusion {
  visibility?: number;
  bentNormal?: THREE.Vector3;
  bentNormalStrength?: number;
}

export interface GIProbeInterpolationWeight {
  index: number;
  weight: number;
}

function createOcclusionSampleDirections(count: number): THREE.Vector3[] {
  const directions: THREE.Vector3[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let index = 0; index < count; index++) {
    const y = 1 - 2 * (index + 0.5) / count;
    const radius = Math.sqrt(Math.max(0, 1 - y * y));
    const angle = index * goldenAngle;
    directions.push(new THREE.Vector3(Math.cos(angle) * radius, y, Math.sin(angle) * radius));
  }
  return directions;
}

/**
 * Regular, automatically placed irradiance-probe volume.
 *
 * The generated DataTextures are consumed by DeferredLightingPass, which
 * performs per-pixel trilinear SH interpolation. Occlusion metadata contains
 * a visibility scalar and a world-space bent normal for conservative
 * interpolation near walls and corners.
 */
export class GIProbeVolume {
  readonly bounds: THREE.Box3;
  readonly resolution: THREE.Vector3;
  readonly spacing: THREE.Vector3;
  readonly captureResolution: number;
  readonly captureRadius: number;
  readonly leakReduction: number;
  readonly occlusionSampleCount: 14 | 26 | 42 | 64;
  private readonly occlusionSampleDirections: THREE.Vector3[];
  readonly probePositions: THREE.Vector3[] = [];
  readonly shTexture: THREE.DataTexture;
  readonly occlusionTexture: THREE.DataTexture;

  private readonly probes: Array<THREE.LightProbe | null>;
  private readonly probeRevisions: Uint32Array;
  private readonly visibility: number[];
  private readonly bentNormals: THREE.Vector3[];
  private readonly bentNormalStrengths: number[];
  private disposed = false;

  constructor(options: GIProbeVolumeOptions) {
    if (!options.bounds || options.bounds.isEmpty()) {
      throw new RangeError('GI probe volume bounds must be a non-empty Box3.');
    }
    const bounds = options.bounds.clone();
    const size = bounds.getSize(new THREE.Vector3());
    if (![bounds.min.x, bounds.min.y, bounds.min.z, bounds.max.x, bounds.max.y, bounds.max.z]
      .every(Number.isFinite) || size.x <= 0 || size.y <= 0 || size.z <= 0) {
      throw new RangeError('GI probe volume bounds must have finite positive dimensions.');
    }

    const spacing = typeof options.spacing === 'number'
      ? new THREE.Vector3(options.spacing, options.spacing, options.spacing)
      : options.spacing.clone();
    if (![spacing.x, spacing.y, spacing.z].every(value => Number.isFinite(value) && value > 0)) {
      throw new RangeError('GI probe spacing must be finite and positive.');
    }

    const maxProbes = options.maxProbes ?? 512;
    if (!Number.isInteger(maxProbes) || maxProbes < 8 || maxProbes > 4096) {
      throw new RangeError('maxProbes must be an integer from 8 to 4096.');
    }
    const resolution = new THREE.Vector3(
      Math.max(2, Math.ceil(size.x / spacing.x) + 1),
      Math.max(2, Math.ceil(size.y / spacing.y) + 1),
      Math.max(2, Math.ceil(size.z / spacing.z) + 1),
    );
    const count = resolution.x * resolution.y * resolution.z;
    if (count > maxProbes) {
      throw new RangeError(`GI probe volume requires ${count} probes, exceeding maxProbes=${maxProbes}.`);
    }

    const captureResolution = options.captureResolution ?? 32;
    if (!Number.isInteger(captureResolution) || captureResolution < 8 || captureResolution > 256) {
      throw new RangeError('captureResolution must be an integer from 8 to 256.');
    }
    const captureRadius = options.captureRadius ?? spacing.length() * 1.5;
    if (!Number.isFinite(captureRadius) || captureRadius <= 0) {
      throw new RangeError('captureRadius must be positive.');
    }
    const leakReduction = options.leakReduction ?? 0.7;
    if (!Number.isFinite(leakReduction) || leakReduction < 0 || leakReduction > 1) {
      throw new RangeError('leakReduction must be in [0, 1].');
    }
    const occlusionSampleCount = options.occlusionSamples ?? 42;
    if (![14, 26, 42, 64].includes(occlusionSampleCount)) {
      throw new RangeError('occlusionSamples must be 14, 26, 42, or 64.');
    }

    this.bounds = bounds;
    this.spacing = spacing;
    this.resolution = resolution;
    this.captureResolution = captureResolution;
    this.captureRadius = captureRadius;
    this.leakReduction = leakReduction;
    this.occlusionSampleCount = occlusionSampleCount;
    this.occlusionSampleDirections = createOcclusionSampleDirections(occlusionSampleCount);

    for (let z = 0; z < resolution.z; z++) {
      for (let y = 0; y < resolution.y; y++) {
        for (let x = 0; x < resolution.x; x++) {
          this.probePositions.push(new THREE.Vector3(
            THREE.MathUtils.lerp(bounds.min.x, bounds.max.x, x / (resolution.x - 1)),
            THREE.MathUtils.lerp(bounds.min.y, bounds.max.y, y / (resolution.y - 1)),
            THREE.MathUtils.lerp(bounds.min.z, bounds.max.z, z / (resolution.z - 1)),
          ));
        }
      }
    }

    this.probes = new Array(count).fill(null);
    this.probeRevisions = new Uint32Array(count);
    this.visibility = new Array(count).fill(1);
    this.bentNormals = Array.from({ length: count }, () => new THREE.Vector3(0, 1, 0));
    this.bentNormalStrengths = new Array(count).fill(0);

    // Nine RGBA texels per row: RGB stores one L2 SH coefficient, alpha is reserved.
    this.shTexture = new THREE.DataTexture(
      new Float32Array(count * 9 * 4),
      9,
      count,
      THREE.RGBAFormat,
      THREE.FloatType,
    );
    this.shTexture.name = 'Aether GI Probe Volume SH';
    this.shTexture.minFilter = THREE.NearestFilter;
    this.shTexture.magFilter = THREE.NearestFilter;
    this.shTexture.generateMipmaps = false;
    this.shTexture.flipY = false;
    this.shTexture.unpackAlignment = 1;
    this.shTexture.colorSpace = THREE.NoColorSpace;

    // Two RGBA texels per probe: bent normal + visibility, then a presence flag.
    this.occlusionTexture = new THREE.DataTexture(
      new Float32Array(count * 8),
      2,
      count,
      THREE.RGBAFormat,
      THREE.FloatType,
    );
    this.occlusionTexture.name = 'Aether GI Probe Volume Occlusion';
    this.occlusionTexture.minFilter = THREE.NearestFilter;
    this.occlusionTexture.magFilter = THREE.NearestFilter;
    this.occlusionTexture.generateMipmaps = false;
    this.occlusionTexture.flipY = false;
    this.occlusionTexture.unpackAlignment = 1;
    this.occlusionTexture.colorSpace = THREE.NoColorSpace;
    this.updateOcclusionTexture();
  }

  get probeCount(): number {
    return this.probes.length;
  }

  get readyProbeCount(): number {
    return this.probes.reduce((count, probe) => count + (probe ? 1 : 0), 0);
  }

  get isComplete(): boolean {
    return this.readyProbeCount === this.probeCount;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  getProbePosition(index: number): THREE.Vector3 {
    this.assertIndex(index);
    return this.probePositions[index].clone();
  }

  hasProbe(index: number): boolean {
    this.assertIndex(index);
    return this.probes[index] !== null;
  }

  /** Monotonic generation for rejecting captures that overlapped a later invalidation. */
  getProbeRevision(index: number): number {
    this.assertActive();
    this.assertIndex(index);
    return this.probeRevisions[index];
  }

  /** Invalidates one captured cell without changing the volume grid. */
  clearProbe(index: number): boolean {
    this.assertActive();
    this.assertIndex(index);
    if (!this.probes[index]) return false;
    this.clearProbeData(index);
    this.shTexture.needsUpdate = true;
    this.updateOcclusionTexture();
    return true;
  }

  /** Clears all captured probes using one texture upload revision. */
  clearAllProbes(): number {
    this.assertActive();
    let cleared = 0;
    for (let index = 0; index < this.probeCount; index++) {
      if (!this.probes[index]) continue;
      this.clearProbeData(index);
      cleared++;
    }
    if (cleared > 0) {
      this.shTexture.needsUpdate = true;
      this.updateOcclusionTexture();
    }
    return cleared;
  }

  /** Clears captured probes whose capture regions overlap the supplied world-space bounds. */
  clearProbes(bounds: THREE.Box3): number {
    this.assertActive();
    if (!bounds || bounds.isEmpty() ||
        ![bounds.min.x, bounds.min.y, bounds.min.z, bounds.max.x, bounds.max.y, bounds.max.z].every(Number.isFinite)) {
      throw new RangeError('GI probe invalidation bounds must be finite and non-empty.');
    }
    const expanded = bounds.clone().expandByScalar(this.captureRadius);
    let cleared = 0;
    for (let index = 0; index < this.probeCount; index++) {
      if (!this.probes[index] || !expanded.containsPoint(this.probePositions[index])) continue;
      this.clearProbeData(index);
      cleared++;
    }
    if (cleared > 0) {
      this.shTexture.needsUpdate = true;
      this.updateOcclusionTexture();
    }
    return cleared;
  }

  private clearProbeData(index: number): void {
    this.probeRevisions[index] = (this.probeRevisions[index] + 1) >>> 0;
    this.probes[index] = null;
    const sh = this.shTexture.image.data as Float32Array;
    sh.fill(0, index * 9 * 4, (index + 1) * 9 * 4);
    this.visibility[index] = 1;
    this.bentNormals[index].set(0, 1, 0);
    this.bentNormalStrengths[index] = 0;
  }

  setProbe(index: number, probe: THREE.LightProbe, occlusion: GIProbeOcclusion = {}): void {
    this.assertActive();
    this.assertIndex(index);
    if (!probe?.isLightProbe) throw new TypeError('setProbe requires a THREE.LightProbe.');
    if (!Number.isFinite(probe.intensity) || probe.intensity < 0) {
      throw new RangeError('GI probe intensity must be finite and non-negative.');
    }
    const coefficients = probe.sh.coefficients;
    if (coefficients.length !== 9 || coefficients.some(value =>
      !Number.isFinite(value.x) || !Number.isFinite(value.y) || !Number.isFinite(value.z))) {
      throw new RangeError('GI probe SH coefficients must contain nine finite vectors.');
    }
    // Validate and store occlusion before marking the probe ready. Invalid
    // metadata must not leave a partially registered probe in the volume.
    this.setProbeOcclusion(index, occlusion);
    this.probes[index] = probe;
    const data = this.shTexture.image.data as Float32Array;
    const offset = index * 9 * 4;
    for (let coefficient = 0; coefficient < 9; coefficient++) {
      const value = coefficients[coefficient];
      data[offset + coefficient * 4] = value.x * probe.intensity;
      data[offset + coefficient * 4 + 1] = value.y * probe.intensity;
      data[offset + coefficient * 4 + 2] = value.z * probe.intensity;
      data[offset + coefficient * 4 + 3] = 0;
    }
    this.shTexture.needsUpdate = true;
    this.updateOcclusionTexture();
  }

  setProbeOcclusion(index: number, occlusion: GIProbeOcclusion = {}): void {
    this.assertActive();
    this.assertIndex(index);
    const visibility = occlusion.visibility ?? 1;
    if (!Number.isFinite(visibility) || visibility < 0 || visibility > 1) {
      throw new RangeError('Probe visibility must be in [0, 1].');
    }
    const normal = occlusion.bentNormal?.clone() ?? new THREE.Vector3(0, 1, 0);
    const bentNormalStrength = occlusion.bentNormalStrength ?? (occlusion.bentNormal ? 1 : 0);
    if (![normal.x, normal.y, normal.z].every(Number.isFinite) || normal.lengthSq() < 1e-8) {
      throw new RangeError('Probe bentNormal must be a finite non-zero vector.');
    }
    if (!Number.isFinite(bentNormalStrength) || bentNormalStrength < 0 || bentNormalStrength > 1) {
      throw new RangeError('Probe bentNormalStrength must be in [0, 1].');
    }
    this.visibility[index] = visibility;
    this.bentNormals[index] = normal.normalize();
    this.bentNormalStrengths[index] = bentNormalStrength;
    this.updateOcclusionTexture();
  }

  /**
   * Estimates probe visibility and a bent normal from scene geometry.
   * Uniform Fibonacci-sphere directions reduce directional bias. Higher sample
   * counts improve thin-wall and corner visibility at additional bake-time cost.
   */
  estimateOcclusion(
    position: THREE.Vector3,
    occluders: THREE.Object3D[],
    maxDistance = this.captureRadius,
  ): GIProbeOcclusion {
    this.assertActive();
    if (![position.x, position.y, position.z, maxDistance].every(Number.isFinite) || maxDistance <= 0) {
      throw new RangeError('Occlusion estimation position and range must be finite and positive.');
    }
    if (occluders.length === 0) {
      return { visibility: 1, bentNormal: new THREE.Vector3(0, 1, 0), bentNormalStrength: 0 };
    }

    const raycaster = new THREE.Raycaster();
    raycaster.near = 0.01;
    raycaster.far = maxDistance;
    const intersections: THREE.Intersection[] = [];
    const originalSides: Array<{ material: THREE.Material; side: THREE.Side }> = [];
    // Probe rays represent visibility from both sides of a closed wall. Three.js
    // mesh raycasting respects material.side, so temporarily make opaque blocker
    // surfaces double-sided and restore every material before returning.
    for (const root of occluders) {
      root.traverse(object => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const material of materials) {
          if (material.transparent || material.side === THREE.DoubleSide) continue;
          originalSides.push({ material, side: material.side });
          material.side = THREE.DoubleSide;
        }
      });
    }

    let visibilitySum = 0;
    const bentNormal = new THREE.Vector3();
    try {
      for (const direction of this.occlusionSampleDirections) {
        raycaster.set(position, direction);
        const blocked = raycaster.intersectObjects(occluders, true, intersections).length > 0;
        intersections.length = 0;
        // Visibility is a first-hit test, not a normalized blocker distance.
        // Treating a close wall as fractionally visible was leaking GI through it.
        const openness = blocked ? 0 : 1;
        visibilitySum += openness;
        bentNormal.addScaledVector(direction, openness);
      }
    } finally {
      for (const entry of originalSides) entry.material.side = entry.side;
    }
    const bentNormalStrength = THREE.MathUtils.clamp(
      bentNormal.length() / Math.max(visibilitySum, 1e-6), 0, 1,
    );
    if (bentNormal.lengthSq() < 1e-8) bentNormal.set(0, 1, 0);
    else bentNormal.normalize();
    return {
      visibility: visibilitySum / this.occlusionSampleDirections.length,
      bentNormal,
      bentNormalStrength,
    };
  }

  getInterpolationWeights(position: THREE.Vector3): GIProbeInterpolationWeight[] {
    this.assertActive();
    if (!this.bounds.containsPoint(position)) return [];
    const size = this.bounds.getSize(new THREE.Vector3());
    const grid = new THREE.Vector3(
      (position.x - this.bounds.min.x) / size.x * (this.resolution.x - 1),
      (position.y - this.bounds.min.y) / size.y * (this.resolution.y - 1),
      (position.z - this.bounds.min.z) / size.z * (this.resolution.z - 1),
    );
    const baseX = Math.min(Math.floor(grid.x), this.resolution.x - 2);
    const baseY = Math.min(Math.floor(grid.y), this.resolution.y - 2);
    const baseZ = Math.min(Math.floor(grid.z), this.resolution.z - 2);
    const fx = THREE.MathUtils.clamp(grid.x - baseX, 0, 1);
    const fy = THREE.MathUtils.clamp(grid.y - baseY, 0, 1);
    const fz = THREE.MathUtils.clamp(grid.z - baseZ, 0, 1);
    const weights: GIProbeInterpolationWeight[] = [];
    for (let z = 0; z <= 1; z++) {
      for (let y = 0; y <= 1; y++) {
        for (let x = 0; x <= 1; x++) {
          const ix = baseX + x;
          const iy = baseY + y;
          const iz = baseZ + z;
          const weight = (x ? fx : 1 - fx) * (y ? fy : 1 - fy) * (z ? fz : 1 - fz);
          const index = ix + this.resolution.x * (iy + this.resolution.y * iz);
          weights.push({ index, weight });
        }
      }
    }
    return weights;
  }

  sampleIrradiance(position: THREE.Vector3, normal: THREE.Vector3): THREE.Vector3 {
    const weights = this.getInterpolationWeights(position);
    const result = new THREE.Vector3();
    let totalWeight = 0;
    const n = normal.clone().normalize();
    for (const entry of weights) {
      const probe = this.probes[entry.index];
      if (!probe) continue;
      const toSurface = position.clone().sub(this.probePositions[entry.index]);
      const direction = toSurface.lengthSq() > 1e-8
        ? toSurface.normalize()
        : this.bentNormals[entry.index];
      const directionalVisibility = THREE.MathUtils.lerp(
        1,
        Math.max(this.bentNormals[entry.index].dot(direction), 0.05),
        this.leakReduction * this.bentNormalStrengths[entry.index],
      );
      const weight = entry.weight * THREE.MathUtils.lerp(1, this.visibility[entry.index], this.leakReduction) *
        directionalVisibility;
      if (weight <= 1e-5) continue;
      const coefficients = probe.sh.coefficients;
      const x = n.x, y = n.y, z = n.z;
      const irradiance = new THREE.Vector3()
        .copy(coefficients[0]).multiplyScalar(0.886227)
        .addScaledVector(coefficients[1], 2 * 0.511664 * y)
        .addScaledVector(coefficients[2], 2 * 0.511664 * z)
        .addScaledVector(coefficients[3], 2 * 0.511664 * x)
        .addScaledVector(coefficients[4], 2 * 0.429043 * x * y)
        .addScaledVector(coefficients[5], 2 * 0.429043 * y * z)
        .addScaledVector(coefficients[6], 0.743125 * z * z - 0.247708)
        .addScaledVector(coefficients[7], 2 * 0.429043 * x * z)
        .addScaledVector(coefficients[8], 0.429043 * (x * x - y * y))
        .multiplyScalar(probe.intensity);
      result.addScaledVector(irradiance.max(new THREE.Vector3()), weight);
      totalWeight += weight;
    }
    if (totalWeight > 1e-5) result.multiplyScalar(1 / totalWeight);
    return result.max(new THREE.Vector3());
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.shTexture.dispose();
    this.occlusionTexture.dispose();
    this.probes.fill(null);
  }

  private updateOcclusionTexture(): void {
    const data = this.occlusionTexture.image.data as Float32Array;
    for (let i = 0; i < this.probeCount; i++) {
      const normal = this.bentNormals[i];
      const offset = i * 8;
      data[offset] = normal.x * 0.5 + 0.5;
      data[offset + 1] = normal.y * 0.5 + 0.5;
      data[offset + 2] = normal.z * 0.5 + 0.5;
      data[offset + 3] = this.visibility[i];
      data[offset + 4] = this.bentNormalStrengths[i];
      data[offset + 5] = 0;
      data[offset + 6] = 0;
      data[offset + 7] = this.probes[i] ? 1 : 0;
    }
    this.occlusionTexture.needsUpdate = true;
  }

  private assertIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.probeCount) {
      throw new RangeError('GI probe index is outside the volume.');
    }
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('GI probe volume has been disposed.');
  }
}
