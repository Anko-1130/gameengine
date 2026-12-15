import * as THREE from 'three';
import { InstancedMeshComponent } from './RenderComponents';

export interface VegetationScatterOptions {
  count: number;
  areaX: number;
  areaZ: number;
  seed?: number;
  minScale?: number;
  maxScale?: number;
  heightAt: (x: number, z: number) => number;
  normalAt?: (x: number, z: number) => THREE.Vector3;
  minUpDot?: number;
  alignToNormal?: boolean;
  colorJitter?: number;
}

/** Deterministic, seeded vegetation placement using one GPU instanced batch. */
export class VegetationScatter {
  static create(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    options: VegetationScatterOptions,
  ): InstancedMeshComponent {
    const count = options.count;
    if (!Number.isSafeInteger(count) || count < 0 || count > 1_000_000) {
      throw new RangeError('Vegetation count must be an integer from 0 to 1000000.');
    }
    if (!Number.isFinite(options.areaX) || options.areaX <= 0 ||
        !Number.isFinite(options.areaZ) || options.areaZ <= 0) {
      throw new RangeError('Vegetation area dimensions must be positive.');
    }
    const minScale = options.minScale ?? 0.8;
    const maxScale = options.maxScale ?? 1.25;
    const minUpDot = options.minUpDot ?? 0.75;
    const colorJitter = options.colorJitter ?? 0.06;
    if (!Number.isFinite(minScale) || !Number.isFinite(maxScale) || minScale <= 0 || maxScale < minScale) {
      throw new RangeError('Vegetation scale range is invalid.');
    }
    if (!Number.isFinite(minUpDot) || minUpDot < -1 || minUpDot > 1) {
      throw new RangeError('minUpDot must be in [-1, 1].');
    }
    if (!Number.isFinite(colorJitter) || colorJitter < 0 || colorJitter > 1) {
      throw new RangeError('colorJitter must be in [0, 1].');
    }

    let state = (options.seed ?? 0x6d2b79f5) >>> 0;
    const random = (): number => {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };

    const batch = new InstancedMeshComponent(geometry, material, Math.max(1, count), 0);
    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const matrix = new THREE.Matrix4();
    let accepted = 0;

    for (let attempt = 0; attempt < Math.max(count * 4, count); attempt++) {
      if (accepted >= count) break;
      const x = (random() - 0.5) * options.areaX;
      const z = (random() - 0.5) * options.areaZ;
      const y = options.heightAt(x, z);
      if (!Number.isFinite(y)) throw new RangeError('Vegetation heightAt returned a non-finite value.');

      const normal = options.normalAt?.(x, z).clone().normalize() ?? up;
      if (!Number.isFinite(normal.x + normal.y + normal.z)) throw new RangeError('Vegetation normalAt returned an invalid normal.');
      if (normal.y < minUpDot) continue;

      position.set(x, y, z);
      const yaw = random() * Math.PI * 2;
      rotation.setFromAxisAngle(up, yaw);
      if (options.alignToNormal) {
        const align = new THREE.Quaternion().setFromUnitVectors(up, normal);
        rotation.premultiply(align);
      }
      const uniformScale = THREE.MathUtils.lerp(minScale, maxScale, random());
      scale.setScalar(uniformScale);
      matrix.compose(position, rotation, scale);
      batch.setMatrixAt(accepted, matrix);

      if (colorJitter > 0) {
        const tint = 1 - colorJitter + random() * colorJitter * 2;
        batch.setColorAt(accepted, new THREE.Color(tint, tint, tint));
      }
      accepted++;
    }

    batch.setCount(accepted);
    batch.commit();
    return batch;
  }
}
