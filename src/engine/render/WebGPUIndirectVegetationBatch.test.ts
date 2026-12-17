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

    const computeNodes: unknown[] = [];
    const renderer = { compute: (node: unknown) => {
      computeNodes.push(node);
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
    expect(computeNodes).toHaveLength(1);
    expect(computeNodes[0]).toBe(batch.computeNode);
    // The first visible frame must be completed before source transforms are
    // copied into the previous-frame buffer used by Three.js velocity nodes.
    batch.finishFrame(renderer);
    expect(computeNodes).toHaveLength(2);
    expect(computeNodes[1]).not.toBe(batch.computeNode);
    batch.finishFrame(renderer);
    expect(computeNodes).toHaveLength(2);
    expect(source.geometry.indirect).toBeNull();

    let previousHistoryDisposed = false;
    batch.mesh.instanceMatrix.clone().addEventListener('dispose', () => { previousHistoryDisposed = true; });
    batch.dispose();
    expect(previousHistoryDisposed).toBe(true);
    expect(() => batch.update(camera, renderer)).toThrow(/disposed/);
    batch.dispose();
    displaySource.geometry.dispose();
    source.geometry.dispose();
    material.dispose();
  });

  it('rejects multi-material batches that cannot be represented by one indirect draw', () => {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshStandardMaterial();
    const source = new THREE.InstancedMesh(geometry, [material, material], 1);
    expect(() => new WebGPUIndirectVegetationBatch(source, [material, material] as unknown as THREE.Material))
      .toThrow(/one converted material/);
    source.geometry.dispose();
    material.dispose();
  });
});
