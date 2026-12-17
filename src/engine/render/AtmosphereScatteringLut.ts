import * as THREE from 'three';

const PLANET_RADIUS_KM = 6360;
const ATMOSPHERE_HEIGHT_KM = 80;
const RAYLEIGH_SCALE_HEIGHT_KM = 8;
const MIE_SCALE_HEIGHT_KM = 1.2;
const BETA_R = [5.8e-3, 13.5e-3, 33.1e-3] as const;
const BETA_M = 21e-3;

export interface AtmosphereScatteringLutOptions {
  width?: number;
  height?: number;
  sunSlices?: number;
  viewSteps?: number;
  sunSteps?: number;
}

function raySphereDistance(radius: number, cosine: number, sphereRadius: number): number {
  const discriminant = radius * radius * (cosine * cosine - 1) + sphereRadius * sphereRadius;
  if (discriminant <= 0) return 0;
  return Math.max(-radius * cosine + Math.sqrt(discriminant), 0);
}

function groundIntersection(radius: number, cosine: number): number {
  const discriminant = radius * radius * (cosine * cosine - 1) +
    PLANET_RADIUS_KM * PLANET_RADIUS_KM;
  if (cosine >= 0 || discriminant < 0) return Number.POSITIVE_INFINITY;
  return Math.max(-radius * cosine - Math.sqrt(discriminant), 0);
}

function opticalDepth(radius: number, cosine: number, distance: number, steps: number): [number, number] {
  const dt = distance / steps;
  let rayleigh = 0;
  let mie = 0;
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) * dt;
    const sampleRadius = Math.sqrt(Math.max(radius * radius + t * t + 2 * radius * cosine * t, 0));
    const altitude = Math.max(sampleRadius - PLANET_RADIUS_KM, 0);
    rayleigh += Math.exp(-altitude / RAYLEIGH_SCALE_HEIGHT_KM) * dt;
    mie += Math.exp(-altitude / MIE_SCALE_HEIGHT_KM) * dt;
  }
  return [rayleigh, mie];
}

function rayleighPhase(nu: number): number {
  return 3 * (1 + nu * nu) / (16 * Math.PI);
}

function miePhase(nu: number): number {
  const g = 0.76;
  const denominator = Math.max(1 + g * g - 2 * g * nu, 0.001);
  return (1 - g * g) / (4 * Math.PI * Math.pow(denominator, 1.5));
}

/**
 * Three-dimensional single/multiple-scattering approximation packed into a
 * 2D atlas: X=view zenith cosine, Y=altitude, Z=sun zenith cosine slice.
 * This is a real angular/altitude LUT rather than a per-pixel analytic tint.
 */
export class AtmosphereScatteringLut {
  readonly texture: THREE.DataTexture;
  readonly width: number;
  readonly height: number;
  readonly sunSlices: number;
  private disposed = false;

  constructor(options: AtmosphereScatteringLutOptions = {}) {
    this.width = options.width ?? 96;
    this.height = options.height ?? 32;
    this.sunSlices = options.sunSlices ?? 16;
    const viewSteps = options.viewSteps ?? 24;
    const sunSteps = options.sunSteps ?? 16;
    if (!Number.isInteger(this.width) || this.width < 16 || this.width > 256 ||
        !Number.isInteger(this.height) || this.height < 8 || this.height > 96 ||
        !Number.isInteger(this.sunSlices) || this.sunSlices < 4 || this.sunSlices > 32 ||
        !Number.isInteger(viewSteps) || viewSteps < 8 || viewSteps > 48 ||
        !Number.isInteger(sunSteps) || sunSteps < 8 || sunSteps > 32) {
      throw new RangeError('Atmosphere scattering LUT dimensions or integration budgets are invalid.');
    }

    const data = new Float32Array(this.width * this.height * this.sunSlices * 4);
    const outerRadius = PLANET_RADIUS_KM + ATMOSPHERE_HEIGHT_KM;
    for (let sunIndex = 0; sunIndex < this.sunSlices; sunIndex++) {
      const sunMu = sunIndex / (this.sunSlices - 1) * 2 - 1;
      for (let y = 0; y < this.height; y++) {
        const altitude = Math.pow(y / (this.height - 1), 2) * ATMOSPHERE_HEIGHT_KM;
        const originRadius = PLANET_RADIUS_KM + altitude;
        const sunDistance = Math.min(
          raySphereDistance(originRadius, sunMu, outerRadius),
          groundIntersection(originRadius, sunMu),
        );
        const sunHitsGround = Number.isFinite(groundIntersection(originRadius, sunMu));
        const [sunOpticalR, sunOpticalM] = sunHitsGround
          ? [0, 0]
          : opticalDepth(originRadius, sunMu, sunDistance, sunSteps);
        const sunTransmittance = sunHitsGround ? [0, 0, 0] : [
          Math.exp(-BETA_R[0] * sunOpticalR - BETA_M * sunOpticalM),
          Math.exp(-BETA_R[1] * sunOpticalR - BETA_M * sunOpticalM),
          Math.exp(-BETA_R[2] * sunOpticalR - BETA_M * sunOpticalM),
        ];

        for (let x = 0; x < this.width; x++) {
          const viewMu = x / (this.width - 1) * 2 - 1;
          const viewDistance = Math.min(
            raySphereDistance(originRadius, viewMu, outerRadius),
            groundIntersection(originRadius, viewMu),
          );
          const dt = viewDistance / viewSteps;
          const nu = THREE.MathUtils.clamp(
            viewMu * sunMu + 0.5 * Math.sqrt(Math.max(1 - viewMu * viewMu, 0)) *
              Math.sqrt(Math.max(1 - sunMu * sunMu, 0)),
            -1, 1,
          );
          const phaseR = rayleighPhase(nu);
          const phaseM = miePhase(nu);
          let opticalR = 0;
          let opticalM = 0;
          const radiance = [0, 0, 0];
          for (let step = 0; step < viewSteps; step++) {
            const t = (step + 0.5) * dt;
            const sampleRadius = Math.sqrt(Math.max(
              originRadius * originRadius + t * t + 2 * originRadius * viewMu * t, 0,
            ));
            const sampleAltitude = Math.max(sampleRadius - PLANET_RADIUS_KM, 0);
            const densityR = Math.exp(-sampleAltitude / RAYLEIGH_SCALE_HEIGHT_KM);
            const densityM = Math.exp(-sampleAltitude / MIE_SCALE_HEIGHT_KM);
            opticalR += densityR * dt;
            opticalM += densityM * dt;
            for (let channel = 0; channel < 3; channel++) {
              const viewTransmittance = Math.exp(
                -BETA_R[channel] * opticalR - BETA_M * opticalM,
              );
              const source = BETA_R[channel] * densityR * phaseR +
                BETA_M * densityM * phaseM;
              radiance[channel] += viewTransmittance * sunTransmittance[channel] * source * dt;
            }
          }
          const meanTransmittance = (
            Math.exp(-BETA_R[0] * opticalR - BETA_M * opticalM) +
            Math.exp(-BETA_R[1] * opticalR - BETA_M * opticalM) +
            Math.exp(-BETA_R[2] * opticalR - BETA_M * opticalM)
          ) / 3;
          const multiScatter = THREE.MathUtils.clamp(
            (1 - meanTransmittance) * 0.18 / Math.max(1 - (1 - meanTransmittance) * 0.55, 0.2),
            0, 0.65,
          );
          const offset = ((sunIndex * this.height + y) * this.width + x) * 4;
          data[offset] = radiance[0];
          data[offset + 1] = radiance[1];
          data[offset + 2] = radiance[2];
          data[offset + 3] = multiScatter;
        }
      }
    }

    this.texture = new THREE.DataTexture(
      data, this.width, this.height * this.sunSlices, THREE.RGBAFormat, THREE.FloatType,
    );
    this.texture.name = 'AETHER 3D Atmosphere Scattering LUT Atlas';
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
