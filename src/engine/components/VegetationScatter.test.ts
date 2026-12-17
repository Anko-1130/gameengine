import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { applyVegetationDensityScale, VegetationClusterScatter, VegetationScatter } from './VegetationScatter';

describe('VegetationScatter foliage shading', () => {
  it('creates an owned double-sided foliage material without mutating the source material', () => {
    const geometry = new THREE.PlaneGeometry(1, 1);
    const sourceMaterial = new THREE.MeshStandardMaterial({ color: 0x4b8b36 });
    const thicknessMap = new THREE.DataTexture(new Uint8Array([128]), 1, 1);
    const batch = VegetationScatter.create(geometry, sourceMaterial, {
      count: 4,
      areaX: 4,
      areaZ: 4,
      heightAt: () => 0,
      gpuCulling: true,
      foliage: { transmissionStrength: 0.8, transmissionColor: '#b7e58a', thickness: 0.4, transmissionWrap: 0.35, thicknessMap, absorptionColor: '#789b55', scatteringPower: 2.2 },
    });
    const material = batch.mesh.material as THREE.MeshStandardMaterial;
    expect(material).not.toBe(sourceMaterial);
    expect(material.side).toBe(THREE.DoubleSide);
    expect(material.defines?.AETHER_FOLIAGE_SSS).toBe('');
    expect(sourceMaterial.side).toBe(THREE.FrontSide);
    expect(batch.mesh.customDepthMaterial?.side).toBe(THREE.DoubleSide);
    const nativeMetadata = batch.mesh.userData.aetherNativeVegetation as {
      supported: boolean;
      foliage?: { thicknessMap: THREE.Texture | null; thicknessMapUnsupported: boolean };
    };
    expect(nativeMetadata.supported).toBe(true);
    expect(nativeMetadata.foliage?.thicknessMap).toBe(thicknessMap);
    expect(nativeMetadata.foliage?.thicknessMapUnsupported).toBe(false);

    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\n#include <uv_vertex>\n#include <begin_vertex>\n#include <project_vertex>',
      fragmentShader: '#include <common>\n#include <lights_fragment_end>',
    };
    material.onBeforeCompile(shader as never, {} as never);
    expect(shader.uniforms.aetherFoliageTransmissionStrength.value).toBe(0.8);
    expect(shader.uniforms.aetherFoliageScatteringPower.value).toBe(2.2);
    expect(shader.uniforms.aetherFoliageUseThicknessMap.value).toBe(1);
    expect(shader.vertexShader).toContain('vAetherFoliageUv = uv');
    expect(shader.vertexShader).toContain('aetherInstanceVisible');
    expect(shader.fragmentShader).toContain('aetherFoliageTransmissionColor');
    expect(shader.fragmentShader).toContain('aetherFoliageScatterProfile');
    expect(shader.fragmentShader).toContain('aetherFoliageSurfaceThickness');
    expect(shader.fragmentShader).toContain('if (aetherFoliageUseThicknessMap > 0.5)');
    expect(shader.fragmentShader).not.toContain('mix(1.0, texture2D(aetherFoliageThicknessMap');
    expect(shader.fragmentShader).toContain('directionalLights[aetherLightIndex].color');
    expect(shader.fragmentShader).toContain('pointLights[aetherLightIndex].color');
    expect(shader.fragmentShader).toContain('spotLights[aetherLightIndex].color');
    expect(shader.vertexShader).toContain('aetherInstanceVisible');
    expect(shader.uniforms.aetherFrustumPlanes.value).toHaveLength(6);
    batch.dispose();
    geometry.dispose();
    sourceMaterial.dispose();
    thicknessMap.dispose();
  });

  it('keeps wind deformation, shadow deformation, and foliage scattering composed together', () => {
    const geometry = new THREE.ConeGeometry(0.2, 1, 5);
    const sourceMaterial = new THREE.MeshStandardMaterial({ color: 0x4b8b36 });
    const batch = VegetationScatter.create(geometry, sourceMaterial, {
      count: 6,
      areaX: 8,
      areaZ: 8,
      heightAt: () => 0,
      gpuCulling: true,
      wind: { amplitude: 0.18, frequency: 0.12, speed: 1.1, gustStrength: 0.25 },
      foliage: { transmissionStrength: 0.7, thickness: 0.3, scatteringPower: 1.8 },
    });

    const material = batch.mesh.material as THREE.Material;
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\n#include <uv_vertex>\n#include <defaultnormal_vertex>\n#include <begin_vertex>\n#include <project_vertex>',
      fragmentShader: '#include <common>\n#include <lights_fragment_end>',
    };
    material.onBeforeCompile(shader as never, {} as never);
    expect(shader.vertexShader).toContain('aetherWindTime');
    expect(shader.vertexShader).toContain('aetherWindNormalSlopeX');
    expect(shader.vertexShader).toContain('objectNormal.x -= aetherWindNormalSlopeX');
    expect(shader.vertexShader).toContain('vAetherFoliageUv = uv');
    expect(shader.fragmentShader).toContain('aetherFoliageBackLighting');
    expect(shader.fragmentShader).toContain('aetherFoliageSurfaceThicknessForLighting = aetherFoliageSurfaceThickness()');
    expect(shader.fragmentShader).toContain('aetherFoliageScatterProfileForLighting');

    const shadowMaterial = batch.mesh.customDepthMaterial;
    expect(shadowMaterial).toBeDefined();
    expect(shadowMaterial?.side).toBe(THREE.DoubleSide);
    const shadowShader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\n#include <begin_vertex>\n#include <project_vertex>',
      fragmentShader: '',
    };
    shadowMaterial?.onBeforeCompile(shadowShader as never, {} as never);
    expect(shadowShader.vertexShader).toContain('aetherWindTime');
    expect(shadowShader.vertexShader).toContain('aetherInstanceVisible');

    batch.dispose();
    geometry.dispose();
    sourceMaterial.dispose();
  });

  it('applies reversible density tiers without rebuilding instance transforms', () => {
    const geometry = new THREE.ConeGeometry(0.2, 1, 5);
    const material = new THREE.MeshStandardMaterial();
    const batch = VegetationScatter.create(geometry, material, {
      count: 16,
      areaX: 8,
      areaZ: 8,
      heightAt: () => 0,
    });
    const root = new THREE.Group();
    root.add(batch.createObject());

    applyVegetationDensityScale(root, 0.5);
    expect(batch.mesh.count).toBe(8);
    applyVegetationDensityScale(root, 0.25);
    expect(batch.mesh.count).toBe(4);
    applyVegetationDensityScale(root, 1);
    expect(batch.mesh.count).toBe(16);
    expect(() => applyVegetationDensityScale(root, 1.5)).toThrow(RangeError);

    batch.dispose();
    geometry.dispose();
    material.dispose();
  });

  it('partitions vegetation into bounded high/low detail clusters', () => {
    const highGeometry = new THREE.ConeGeometry(0.2, 1, 8);
    const lowGeometry = new THREE.ConeGeometry(0.2, 1, 3);
    const highMaterial = new THREE.MeshStandardMaterial();
    const lowMaterial = new THREE.MeshStandardMaterial();
    const clusters = VegetationClusterScatter.create(highGeometry, highMaterial, {
      count: 20,
      areaX: 64,
      areaZ: 64,
      clusterSize: 32,
      lodDistance: 80,
      lowDetailGeometry: lowGeometry,
      lowDetailMaterial: lowMaterial,
      lowDetailDensity: 0.4,
      heightAt: () => 0,
    });
    expect(clusters.lod.children).toHaveLength(4);
    const totalHigh = clusters.lod.children.reduce((sum, cluster) => {
      const lod = cluster.children[0] as THREE.LOD;
      expect(lod.levels).toHaveLength(2);
      expect(lod.levels[0].distance).toBe(0);
      expect(lod.levels[1].distance).toBe(80);
      return sum + (lod.levels[0].object as THREE.InstancedMesh).count;
    }, 0);
    expect(totalHigh).toBe(20);
    expect(() => clusters.dispose()).not.toThrow();
    clusters.dispose();
    highGeometry.dispose();
    lowGeometry.dispose();
    highMaterial.dispose();
    lowMaterial.dispose();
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
