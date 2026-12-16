import * as THREE from 'three';

const EARTH_RADIUS_KM = 6360;
const ATMOSPHERE_HEIGHT_KM = 80;
const RAYLEIGH_SCALE_HEIGHT_KM = 8;
const MIE_SCALE_HEIGHT_KM = 1.2;
const BETA_R = [5.8e-3, 13.5e-3, 33.1e-3] as const;
const BETA_M = 21e-3;

export interface AtmosphereLutOptions {
  width?: number;
  height?: number;
  integrationSteps?: number;
}

function raySphereDistance(originRadius: number, cosine: number, sphereRadius: number): number {
  const discriminant = originRadius * originRadius * (cosine * cosine - 1) +
    sphereRadius * sphereRadius;
  if (discriminant <= 0) return 0;
  return Math.max(-originRadius * cosine + Math.sqrt(discriminant), 0);
}

/**
 * CPU-precomputed spherical-atmosphere transmittance / multiple-scattering
 * lookup. The compact LUT is shared by the sky and environment capture; the
 * shader performs manual bilinear filtering so float-linear extensions are not
 * required on WebGL2 devices.
 */
export class AtmosphereLut {
  readonly texture: THREE.DataTexture;
  readonly width: number;
  readonly height: number;
  private disposed = false;

  constructor(options: AtmosphereLutOptions = {}) {
    this.width = options.width ?? 128;
    this.height = options.height ?? 32;
    const steps = options.integrationSteps ?? 24;
    if (!Number.isInteger(this.width) || this.width < 16 || this.width > 512 ||
        !Number.isInteger(this.height) || this.height < 8 || this.height > 128 ||
        !Number.isInteger(steps) || steps < 8 || steps > 64) {
      throw new RangeError('Atmosphere LUT dimensions or integration steps are outside supported ranges.');
    }

    const data = new Float32Array(this.width * this.height * 4);
    for (let y = 0; y < this.height; y++) {
      const altitudeKm = Math.pow(y / (this.height - 1), 2) * ATMOSPHERE_HEIGHT_KM;
      const originRadius = EARTH_RADIUS_KM + altitudeKm;
      for (let x = 0; x < this.width; x++) {
        const mu = x / (this.width - 1) * 2 - 1;
        const atmosphereDistance = raySphereDistance(
          originRadius, mu, EARTH_RADIUS_KM + ATMOSPHERE_HEIGHT_KM,
        );
        const groundDiscriminant = originRadius * originRadius * (mu * mu - 1) +
          EARTH_RADIUS_KM * EARTH_RADIUS_KM;
        const groundDistance = mu < 0 && groundDiscriminant >= 0
          ? -originRadius * mu - Math.sqrt(groundDiscriminant)
          : Number.POSITIVE_INFINITY;
        const distance = Math.min(atmosphereDistance, groundDistance);
        let opticalR = 0, opticalM = 0;
        const stepLength = distance / steps;
        for (let step = 0; step < steps; step++) {
          const t = (step + 0.5) * stepLength;
          const radius = Math.sqrt(Math.max(
            originRadius * originRadius + t * t + 2 * originRadius * mu * t, 0,
          ));
          const height = Math.max(radius - EARTH_RADIUS_KM, 0);
          opticalR += Math.exp(-height / RAYLEIGH_SCALE_HEIGHT_KM) * stepLength;
          opticalM += Math.exp(-height / MIE_SCALE_HEIGHT_KM) * stepLength;
        }
        const tr = Math.exp(-BETA_R[0] * opticalR - BETA_M * opticalM);
        const tg = Math.exp(-BETA_R[1] * opticalR - BETA_M * opticalM);
        const tb = Math.exp(-BETA_R[2] * opticalR - BETA_M * opticalM);
        // Low-order multiple scattering energy compensation. It is bounded to
        // avoid runaway energy near the horizon and represents higher orders
        // that would otherwise require a much larger 3D precomputation.
        const meanTransmittance = (tr + tg + tb) / 3;
        const singleScatter = Math.max(0, 1 - meanTransmittance);
        const multiScatter = Math.min(singleScatter * 0.22 /
          Math.max(1 - singleScatter * 0.62, 0.18), 0.85);
        const index = (y * this.width + x) * 4;
        data[index] = tr;
        data[index + 1] = tg;
        data[index + 2] = tb;
        data[index + 3] = multiScatter;
      }
    }
    this.texture = new THREE.DataTexture(data, this.width, this.height, THREE.RGBAFormat, THREE.FloatType);
    this.texture.name = 'AETHER Atmosphere Transmittance + MultiScatter LUT';
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.texture.dispose();
  }
}
