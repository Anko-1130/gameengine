import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { WebGPUIndirectVegetationBatch } from './WebGPUIndirectVegetationBatch';

describe('WebGPUIndirectVegetationBatch', () => {
  it('attaches a native indirect draw to a renderer-owned storage-instanced clone', () => {
    const geometry = new THREE.BoxGeometry(0.5, 1, 0.5);
    const material = new THREE.MeshStandardMaterial();
    const source = new THREE.InstancedMesh(geometry, material, 4);
    source.count = 3;
    for (let index = 0; index < source.count; index++) {
      source.setMatrixAt(index, new THREE.Matrix4().makeTranslation(index * 1.25, 0, 0));
    }
    source.instanceMatrix.needsUpdate = true;
    source.computeBoundingSphere();

    const displaySource = source.clone();
    displaySource.geometry = geometry.clone();
    const scene = new THREE.Scene();
    const batch = new WebGPUIndirectVegetationBatch(source, material, displaySource);
    scene.add(batch.mesh);
    scene.updateMatrixWorld(true);

    let computeCalls = 0;
    const renderer = { compute: (node: unknown) => {
      expect(node).toBe(batch.computeNode);
      computeCalls++;
    } };

    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.set(0, 2, 8);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    batch.update(camera, renderer);

    expect(batch.computeNode.isComputeNode).toBe(true);
    expect(batch.mesh.geometry.indirect).toBe(batch.indirectArguments);
    expect((batch.mesh.instanceMatrix as THREE.StorageInstancedBufferAttribute).isStorageInstancedBufferAttribute).toBe(true);
    expect(batch.mesh.count).toBe(source.instanceMatrix.count);
    expect(batch.indirectArguments.array[0]).toBe(batch.mesh.geometry.index?.count);
    expect(batch.indirectArguments.array[1]).toBe(0);
    expect(computeCalls).toBe(1);
    // The first visible frame must be completed before source transforms are
    // copied into the previous-frame buffer used by Three.js velocity nodes.
    batch.finishFrame(renderer);
    expect(computeCalls).toBe(2);
    batch.finishFrame(renderer);
    expect(computeCalls).toBe(2);
    expect(source.geometry.indirect).toBeNull();

    batch.dispose();
    displaySource.geometry.dispose();
    source.geometry.dispose();
    material.dispose();
  });

  it('rejects geometry that cannot be represented by a single indexed indirect draw', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0, 1, 0, 0, 0, 1, 0,
    ], 3));
    geometry.addGroup(0, 3, 0);
    const source = new THREE.InstancedMesh(geometry, new THREE.MeshStandardMaterial(), 1);
    expect(() => new WebGPUIndirectVegetationBatch(source, source.material as THREE.Material))
      .toThrow(/geometry groups/);
    source.material.dispose();
    geometry.dispose();
  });
});
