import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { VegetationScatter } from './VegetationScatter';

describe('VegetationScatter foliage shading', () => {
  it('creates an owned double-sided foliage material without mutating the source material', () => {
    const geometry = new THREE.PlaneGeometry(1, 1);
    const sourceMaterial = new THREE.MeshStandardMaterial({ color: 0x4b8b36 });
    const batch = VegetationScatter.create(geometry, sourceMaterial, {
      count: 4,
      areaX: 4,
      areaZ: 4,
      heightAt: () => 0,
      foliage: { transmissionStrength: 0.8, transmissionColor: '#b7e58a', thickness: 0.4, transmissionWrap: 0.35, thicknessMap: new THREE.DataTexture(new Uint8Array([128]), 1, 1), absorptionColor: '#789b55', scatteringPower: 2.2 },
    });
    const material = batch.mesh.material as THREE.MeshStandardMaterial;
    expect(material).not.toBe(sourceMaterial);
    expect(material.side).toBe(THREE.DoubleSide);
    expect(material.defines?.AETHER_FOLIAGE_SSS).toBe('');
    expect(sourceMaterial.side).toBe(THREE.FrontSide);
    expect(batch.mesh.customDepthMaterial?.side).toBe(THREE.DoubleSide);

    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\n#include <uv_vertex>\n#include <begin_vertex>',
      fragmentShader: '#include <common>\n#include <lights_fragment_end>',
    };
    material.onBeforeCompile(shader as never, {} as never);
    expect(shader.uniforms.aetherFoliageTransmissionStrength.value).toBe(0.8);
    expect(shader.uniforms.aetherFoliageScatteringPower.value).toBe(2.2);
    expect(shader.uniforms.aetherFoliageUseThicknessMap.value).toBe(1);
    expect(shader.vertexShader).toContain('vAetherFoliageUv = uv');
    expect(shader.fragmentShader).toContain('aetherFoliageTransmissionColor');
    expect(shader.fragmentShader).toContain('aetherFoliageScatterProfile');
    expect(shader.fragmentShader).toContain('aetherFoliageSurfaceThickness');
    expect(shader.fragmentShader).toContain('if (aetherFoliageUseThicknessMap > 0.5)');
    expect(shader.fragmentShader).not.toContain('mix(1.0, texture2D(aetherFoliageThicknessMap');
    expect(shader.fragmentShader).toContain('directionalLights[aetherLightIndex].color');
    expect(shader.fragmentShader).toContain('pointLights[aetherLightIndex].color');
    expect(shader.fragmentShader).toContain('spotLights[aetherLightIndex].color');
    batch.dispose();
    geometry.dispose();
    sourceMaterial.dispose();
  });

  it('rejects invalid foliage transmission settings', () => {
    const geometry = new THREE.PlaneGeometry(1, 1);
    const material = new THREE.MeshStandardMaterial();
    expect(() => VegetationScatter.create(geometry, material, {
      count: 1, areaX: 1, areaZ: 1, heightAt: () => 0,
      foliage: { transmissionStrength: 3 },
    })).toThrow(RangeError);
    geometry.dispose();
    material.dispose();
  });
});
