import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { VegetationImpostor, createVegetationLOD } from './VegetationImpostor';

describe('VegetationImpostor', () => {
  it('creates a multi-view atlas billboard with validated dimensions', () => {
    const texture = new THREE.DataTexture(new Uint8Array(4 * 4 * 4), 4, 4);
    const impostor = new VegetationImpostor(texture, {
      columns: 8, rows: 4, width: 3, height: 8, alphaTest: 0.4, pivotY: 0.1,
    });
    expect(impostor.mesh.isMesh).toBe(true);
    expect(impostor.material.uniforms.uAtlasGrid.value.toArray()).toEqual([8, 4]);
    expect(impostor.material.depthWrite).toBe(false);
    expect(impostor.material.fragmentShader).toContain('uAtlasFrame');
    expect(impostor.material.fragmentShader).toContain('discard');
    impostor.dispose();
    impostor.dispose();
    texture.dispose();
  });

  it('rejects invalid atlas and dimensions', () => {
    const texture = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    expect(() => new VegetationImpostor(texture, {
      columns: 0, rows: 4, width: 2, height: 5,
    })).toThrow(RangeError);
    expect(() => new VegetationImpostor(texture, {
      columns: 4, rows: 2, width: -2, height: 5,
    })).toThrow(RangeError);
    expect(() => new VegetationImpostor(texture, {
      columns: 4, rows: 2, width: 2, height: 5, alphaTest: 2,
    })).toThrow(RangeError);
    texture.dispose();
  });

  it('assembles near, mid, and impostor LODs with hysteresis', () => {
    const texture = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const impostor = new VegetationImpostor(texture, {
      columns: 8, rows: 1, width: 2, height: 4,
    });
    const near = new THREE.Group();
    const mid = new THREE.Group();
    const lod = createVegetationLOD(near, mid, impostor, {
      nearDistance: 0, midDistance: 18, farDistance: 65, hysteresis: 0.1,
    });
    expect(lod.levels).toHaveLength(3);
    expect(lod.levels.map(level => level.distance)).toEqual([0, 18, 65]);
    expect(lod.levels[2].object).toBe(impostor.mesh);
    expect(() => createVegetationLOD(near, mid, impostor, {
      nearDistance: 20, midDistance: 10, farDistance: 65,
    })).toThrow(RangeError);
    impostor.dispose();
    texture.dispose();
  });
});
