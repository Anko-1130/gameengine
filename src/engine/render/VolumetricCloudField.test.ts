import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { VolumetricCloudField } from './VolumetricCloudField';

describe('VolumetricCloudField', () => {
  it('builds a packed 3D density atlas and projected cloud transmittance', () => {
    const field = new VolumetricCloudField({
      width: 16, height: 8, depth: 16, atlasColumns: 4, shadowResolution: 32,
    });
    try {
      expect(field.densityTexture.image.width).toBe(64);
      expect(field.densityTexture.image.height).toBe(32);
      expect(field.shadowTexture.image.width).toBe(32);
      const shadow = field.shadowTexture.image.data as Uint8Array;
      expect(shadow).toHaveLength(32 * 32);
      expect(shadow.some(value => value < 255)).toBe(true);
      expect(field.volumeSize).toEqual(new THREE.Vector3(16, 8, 16));
    } finally {
      field.dispose();
    }
  });

  it('updates cloud shadows for solar direction changes and disposes safely', () => {
    const field = new VolumetricCloudField({
      width: 16, height: 8, depth: 16, atlasColumns: 4, shadowResolution: 32,
    });
    const sun = new THREE.Vector3(-0.7, 0.6, 0.2);
    expect(() => field.updateSunDirection(sun, 0.1)).not.toThrow();
    const version = field.shadowTexture.version;
    field.updateSunDirection(sun, 0.8);
    expect(field.shadowTexture.version).toBeGreaterThan(version);
    expect(() => { field.dispose(); field.dispose(); }).not.toThrow();
  });

  it('rejects invalid volume dimensions', () => {
    expect(() => new VolumetricCloudField({ width: 8 })).toThrow(RangeError);
  });
});
