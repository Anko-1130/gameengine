import * as THREE from 'three';
import { GIProbeVolume } from './GIProbeVolume';

export interface GIBakeAsset {
  format: 'aether-gi-bake';
  version: 1;
  bounds: [number, number, number, number, number, number];
  resolution: [number, number, number];
  spacing: [number, number, number];
  sh: number[];
  occlusion: number[];
  checksum: string;
}

function checksum(values: readonly number[]): string {
  let hash = 0x811c9dc5;
  const view = new DataView(new ArrayBuffer(4));
  for (const value of values) {
    view.setFloat32(0, value, true);
    for (let byte = 0; byte < 4; byte++) {
      hash ^= view.getUint8(byte);
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function finiteArray(values: readonly number[], expectedLength: number, label: string): void {
  if (values.length !== expectedLength || values.some(value => !Number.isFinite(value))) {
    throw new RangeError(`GI bake ${label} must contain ${expectedLength} finite values.`);
  }
}

/** Creates a portable, versioned asset from a fully captured probe volume. */
export function createGIBakeAsset(volume: GIProbeVolume): GIBakeAsset {
  if (volume.isDisposed) throw new Error('Cannot bake a disposed GI probe volume.');
  if (!volume.isComplete) throw new Error('GI bake requires every probe to be captured.');
  const sh = Array.from(volume.shTexture.image.data as Float32Array);
  const occlusion = Array.from(volume.occlusionTexture.image.data as Float32Array);
  const values = [...sh, ...occlusion];
  return {
    format: 'aether-gi-bake',
    version: 1,
    bounds: [
      volume.bounds.min.x, volume.bounds.min.y, volume.bounds.min.z,
      volume.bounds.max.x, volume.bounds.max.y, volume.bounds.max.z,
    ],
    resolution: [volume.resolution.x, volume.resolution.y, volume.resolution.z],
    spacing: [volume.spacing.x, volume.spacing.y, volume.spacing.z],
    sh,
    occlusion,
    checksum: checksum(values),
  };
}

/** Validates and applies a bake. The destination volume must have identical grid geometry. */
export function applyGIBakeAsset(volume: GIProbeVolume, asset: GIBakeAsset): void {
  if (volume.isDisposed) throw new Error('Cannot restore into a disposed GI probe volume.');
  if (!asset || asset.format !== 'aether-gi-bake' || asset.version !== 1) {
    throw new TypeError('Unsupported GI bake format or version.');
  }
  finiteArray(asset.bounds, 6, 'bounds');
  finiteArray(asset.resolution, 3, 'resolution');
  finiteArray(asset.spacing, 3, 'spacing');
  const bounds = [
    volume.bounds.min.x, volume.bounds.min.y, volume.bounds.min.z,
    volume.bounds.max.x, volume.bounds.max.y, volume.bounds.max.z,
  ];
  const resolution = [volume.resolution.x, volume.resolution.y, volume.resolution.z];
  const spacing = [volume.spacing.x, volume.spacing.y, volume.spacing.z];
  if (asset.bounds.length !== 6 || asset.resolution.length !== 3 || asset.spacing.length !== 3 ||
      bounds.some((value, index) => Math.abs(value - asset.bounds[index]) > 1e-5) ||
      resolution.some((value, index) => value !== asset.resolution[index]) ||
      spacing.some((value, index) => Math.abs(value - asset.spacing[index]) > 1e-5)) {
    throw new RangeError('GI bake grid does not match the destination probe volume.');
  }
  const count = volume.probeCount;
  finiteArray(asset.sh, count * 36, 'SH data');
  finiteArray(asset.occlusion, count * 8, 'occlusion data');
  if (asset.resolution.some(value => !Number.isInteger(value) || value < 2) ||
      asset.spacing.some(value => value <= 0) ||
      asset.occlusion.some((value, index) => index % 8 === 3 && (value < 0 || value > 1)) ||
      asset.occlusion.some((value, index) => index % 8 === 4 && (value < 0 || value > 1)) ||
      asset.occlusion.some((value, index) => index % 8 === 7 && value !== 1) ||
      asset.occlusion.some((value, index) => index % 8 === 0 &&
        Math.hypot(value * 2 - 1, asset.occlusion[index + 1] * 2 - 1,
          asset.occlusion[index + 2] * 2 - 1) < 1e-4)) {
    throw new RangeError('GI bake contains invalid visibility, bent-normal strength, or missing probes.');
  }
  if (checksum([...asset.sh, ...asset.occlusion]) !== asset.checksum) {
    throw new Error('GI bake checksum mismatch; asset data may be corrupted.');
  }

  for (let index = 0; index < count; index++) {
    const probe = new THREE.LightProbe();
    const shOffset = index * 36;
    for (let coefficient = 0; coefficient < 9; coefficient++) {
      const offset = shOffset + coefficient * 4;
      probe.sh.coefficients[coefficient].set(
        asset.sh[offset], asset.sh[offset + 1], asset.sh[offset + 2],
      );
    }
    const occlusionOffset = index * 8;
    const encodedNormal = new THREE.Vector3(
      asset.occlusion[occlusionOffset] * 2 - 1,
      asset.occlusion[occlusionOffset + 1] * 2 - 1,
      asset.occlusion[occlusionOffset + 2] * 2 - 1,
    );
    volume.setProbe(index, probe, {
      visibility: asset.occlusion[occlusionOffset + 3],
      bentNormal: encodedNormal,
      bentNormalStrength: asset.occlusion[occlusionOffset + 4],
    });
  }
}
