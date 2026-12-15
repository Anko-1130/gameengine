import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { MaterialFactory } from './MaterialFactory';

describe('MaterialFactory PBR', () => {
  it('preserves the physical material parameter surface', () => {
    const material = MaterialFactory.pbr({
      color: '#b0c0d0',
      metalness: 0.82,
      roughness: 0.18,
      clearcoat: 0.7,
      sheen: 0.35,
      transmission: 0.2,
      ior: 1.42,
    });

    expect(material).toBeInstanceOf(THREE.MeshPhysicalMaterial);
    expect(material.metalness).toBe(0.82);
    expect(material.roughness).toBe(0.18);
    expect(material.clearcoat).toBe(0.7);
    expect(material.sheen).toBe(0.35);
    expect(material.transmission).toBe(0.2);
    expect(material.ior).toBe(1.42);
  });

  it('sets color and data texture color spaces explicitly', () => {
    const color = new THREE.Texture();
    const data = new THREE.Texture();

    expect(MaterialFactory.prepareColorTexture(color).colorSpace).toBe(THREE.SRGBColorSpace);
    expect(MaterialFactory.prepareDataTexture(data).colorSpace).toBe(THREE.NoColorSpace);
  });
});
