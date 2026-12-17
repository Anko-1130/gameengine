import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { InstancedMeshComponent, LODComponent } from '../components/RenderComponents';
import { Transform } from '../components/Transform';
import { Scene } from '../core/Scene';
import { WebGPUVegetationRenderSystem } from './WebGPUVegetationRenderSystem';

function makeFakeDevice() {
  const calls = { computePasses: 0, renderPasses: 0, indirectDraws: 0, submits: 0 };
  const writes: Array<{ label: string; values: Float32Array | Uint32Array }> = [];
  const device = {
    queue: {
      writeBuffer: (buffer: { label: string }, _offset: number, data: ArrayBufferView) => {
        const copy = data instanceof Float32Array
          ? new Float32Array(data)
          : data instanceof Uint32Array
            ? new Uint32Array(data)
            : new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        writes.push({ label: buffer.label, values: copy });
      },
      submit: vi.fn(() => { calls.submits++; }),
    },
    createBuffer: ({ label }: { label: string }) => ({ label, destroy: vi.fn() }),
    createShaderModule: ({ code }: { code: string }) => ({ code }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginComputePass: () => {
        calls.computePasses++;
        return {
          setPipeline: () => undefined,
          setBindGroup: () => undefined,
          dispatchWorkgroups: () => undefined,
          end: () => undefined,
        };
      },
      beginRenderPass: () => {
        calls.renderPasses++;
        return {
          setPipeline: () => undefined,
          setBindGroup: () => undefined,
          setVertexBuffer: () => undefined,
          setIndexBuffer: () => undefined,
          drawIndexedIndirect: () => { calls.indirectDraws++; },
          end: () => undefined,
        };
      },
      finish: () => ({}),
    }),
  };
  return { device, calls, writes };
}

function makeVegetationComponent(): InstancedMeshComponent {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const material = new THREE.MeshBasicMaterial({ color: '#557744' });
  const component = new InstancedMeshComponent(geometry, material, 8, 1);
  component.setTransformAt(0, new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1));
  component.mesh.userData.aetherVegetationBudget = { baseCount: 1, appliedScale: 1 };
  component.commit();
  return component;
}

describe('WebGPUVegetationRenderSystem', () => {
  it('submits multiple direct vegetation batches in one render pass and resolves ECS parent transforms', () => {
    const scene = new Scene();
    const parent = scene.createEntity('Parent');
    parent.add(new Transform()).position.x = 10;
    const directEntity = scene.createEntity('Grass');
    directEntity.add(new Transform()).position.x = 1;
    scene.setParent(directEntity.id, parent.id);
    directEntity.add(makeVegetationComponent());

    const other = scene.createEntity('Ferns');
    other.add(new Transform()).position.x = -2;
    other.add(makeVegetationComponent());

    const fake = makeFakeDevice();
    const system = new WebGPUVegetationRenderSystem(fake.device as never, 'rgba8unorm');
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.set(0, 0, 15);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();

    const batchCount = system.render(scene, camera, {}, {}, 'clear', 12.25);
    expect(batchCount).toBe(2);
    expect(fake.calls.computePasses).toBe(2);
    expect(fake.calls.renderPasses).toBe(1);
    expect(fake.calls.indirectDraws).toBe(2);
    expect(fake.calls.submits).toBe(1);

    const objectMatrices = fake.writes
      .filter(write => write.label === 'AETHER vegetation frame and lighting constants')
      .map(write => (write.values as Float32Array)[28])
      .sort((a, b) => a - b);
    expect(objectMatrices).toEqual([-2, 11]);
    expect(fake.writes.some(write => write.label === 'AETHER vegetation wind and foliage constants' &&
      (write.values as Float32Array)[0] === 12.25)).toBe(true);
    const direct = directEntity.get(InstancedMeshComponent)!;
    direct.mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(7, 0, 0));
    direct.mesh.instanceMatrix.needsUpdate = true;
    const instanceWriteCount = fake.writes.filter(write => write.label === 'AETHER vegetation instance storage').length;
    system.render(scene, camera, {}, {}, 'load', 12.5);
    expect(fake.writes.filter(write => write.label === 'AETHER vegetation instance storage').length).toBe(instanceWriteCount + 1);
    const uploadsBeforeCountChange = fake.writes.filter(write => write.label === 'AETHER vegetation instance storage').length;
    direct.setCount(0);
    system.render(scene, camera, {}, {}, 'load', 12.75);
    expect(fake.writes.filter(write => write.label === 'AETHER vegetation instance storage').length).toBe(uploadsBeforeCountChange);
    expect(fake.writes.some(write => write.label === 'AETHER vegetation culling parameters' &&
      (write.values as Uint32Array)[0] === 0)).toBe(true);
    const frameUniform = fake.writes.find(write => write.label === 'AETHER vegetation frame and lighting constants')?.values as Float32Array;
    expect(frameUniform[48]).toBeCloseTo(0);
    expect(frameUniform[49]).toBeCloseTo(0);
    expect(frameUniform[50]).toBeCloseTo(15);
    expect(frameUniform[52]).toBeCloseTo(-0.4 / Math.sqrt(0.89));
    expect(frameUniform[55]).toBeCloseTo(1);

    system.dispose();
    scene.dispose();
  });

  it('finds foliage inside LOD clusters and respects cluster-local transforms', () => {
    const scene = new Scene();
    const entity = scene.createEntity('Vegetation LOD');
    entity.add(new Transform()).position.x = 2;

    const lodComponent = new LODComponent();
    const cluster = new THREE.Group();
    cluster.position.x = 3;
    const geometry = new THREE.PlaneGeometry(1, 1);
    const material = new THREE.MeshBasicMaterial({ color: '#668855' });
    const mesh = new THREE.InstancedMesh(geometry, material, 4);
    mesh.count = 1;
    mesh.setMatrixAt(0, new THREE.Matrix4());
    mesh.instanceMatrix.needsUpdate = true;
    mesh.userData.aetherVegetationBudget = { baseCount: 1, appliedScale: 1 };
    cluster.add(mesh);
    lodComponent.addLevel(cluster, 0);
    entity.add(lodComponent);

    const fake = makeFakeDevice();
    const system = new WebGPUVegetationRenderSystem(fake.device as never, 'rgba8unorm');
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.set(0, 0, 15);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();

    expect(system.render(scene, camera, {}, {}, 'clear', 2)).toBe(1);
    const frame = fake.writes.find(write => write.label === 'AETHER vegetation frame and lighting constants')?.values as Float32Array;
    expect(frame[28]).toBeCloseTo(5);
    expect(fake.calls.indirectDraws).toBe(1);

    system.dispose();
    scene.dispose();
    geometry.dispose();
    material.dispose();
  });

  it('records unsupported custom material batches rather than interrupting other render work', () => {
    const scene = new Scene();
    const entity = scene.createEntity('Unsupported Grass');
    entity.add(new Transform());
    const component = makeVegetationComponent();
    component.mesh.userData.aetherNativeVegetation = { supported: false };
    entity.add(component);

    const fake = makeFakeDevice();
    const system = new WebGPUVegetationRenderSystem(fake.device as never, 'rgba8unorm');
    system.sync(scene);
    expect(system.unsupportedReasons.get(String(entity.id))).toMatch(/custom material features.*not yet represented in WGSL/);
    expect(() => system.render(scene, new THREE.PerspectiveCamera(), {}, {}, 'clear', 0)).not.toThrow();
    expect(fake.calls.renderPasses).toBe(1);
    expect(fake.calls.submits).toBe(1);
    expect(fake.calls.indirectDraws).toBe(0);

    component.mesh.userData.aetherNativeVegetation = { supported: true };
    system.retryUnsupportedBatches();
    system.sync(scene);
    expect(system.unsupportedReasons.has(String(entity.id))).toBe(false);
    expect(fake.calls.renderPasses).toBe(1);

    system.dispose();
    scene.dispose();
  });
});
