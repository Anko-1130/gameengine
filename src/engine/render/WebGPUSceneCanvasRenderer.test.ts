import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { InstancedMeshComponent, MeshComponent, Object3DComponent } from '../components/RenderComponents';
import { TerrainComponent } from '../components/TerrainComponent';
import { Transform } from '../components/Transform';
import { Scene } from '../core/Scene';
import { WebGPUSceneCanvasRenderer } from './WebGPUSceneCanvasRenderer';
import type { WebGPUCanvasHostLike } from './WebGPUVegetationCanvasRenderer';

function makeHost() {
  const calls = { renderPasses: 0, indirectDraws: 0, submits: 0, destroyedBuffers: 0 };
  const device = {
    limits: {},
    queue: { writeBuffer: vi.fn(), submit: vi.fn(() => { calls.submits++; }) },
    createBuffer: () => ({ destroy: () => { calls.destroyedBuffers++; } }),
    createTexture: () => ({ createView: () => ({}), destroy: vi.fn() }),
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginComputePass: () => ({
        setPipeline: vi.fn(), setBindGroup: vi.fn(), dispatchWorkgroups: vi.fn(), end: vi.fn(),
      }),
      beginRenderPass: () => {
        calls.renderPasses++;
        return {
          setPipeline: vi.fn(), setBindGroup: vi.fn(), setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexedIndirect: () => { calls.indirectDraws++; },
          end: vi.fn(),
        };
      },
      finish: () => ({}),
    }),
    destroy: vi.fn(),
  };
  const context = {
    configure: vi.fn(),
    getCurrentTexture: () => ({ createView: () => ({}) }),
    unconfigure: vi.fn(),
  };
  const gpu: WebGPUCanvasHostLike = {
    requestAdapter: async () => ({ requestDevice: async () => device as never }),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  };
  const canvas = {
    width: 640, height: 360,
    getContext: vi.fn((kind: string) => kind === 'webgpu' ? context : null),
  } as unknown as HTMLCanvasElement;
  return { gpu, canvas, calls };
}

describe('WebGPUSceneCanvasRenderer', () => {
  it('bridges ECS opaque meshes and terrain LOD into native indirect WebGPU draws', async () => {
    const fake = makeHost();
    const renderer = await WebGPUSceneCanvasRenderer.create(fake.canvas, { gpu: fake.gpu });
    const scene = new Scene();

    const parent = scene.createEntity('Parent');
    parent.add(new Transform()).position.set(3, 0, 0);
    const opaque = scene.createEntity('Opaque mesh');
    opaque.add(new Transform()).position.set(1, 0, 0);
    scene.setParent(opaque.id, parent.id);
    const geometry = new THREE.PlaneGeometry(2, 2);
    const material = new THREE.MeshStandardMaterial({ color: '#8b9a75', roughness: 0.72 });
    opaque.add(new MeshComponent(geometry, material));

    const terrainEntity = scene.createEntity('Terrain');
    terrainEntity.add(new Transform()).position.set(0, -2, 0);
    const terrainGeometryMaterial = new THREE.MeshBasicMaterial({ color: '#687b55' });
    const terrain = new TerrainComponent({
      sizeX: 40, sizeZ: 40, segments: [8, 4], lodDistances: [0, 50],
      heightAt: (x, z) => Math.sin(x * 0.1) * Math.cos(z * 0.1),
      material: terrainGeometryMaterial,
    });
    terrainEntity.add(terrain);

    const camera = new THREE.PerspectiveCamera(60, 640 / 360, 0.1, 500);
    camera.position.set(0, 12, 28);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();

    const draws = renderer.render(scene, camera, 1);
    expect(draws).toBeGreaterThanOrEqual(2);
    expect(fake.calls.renderPasses).toBe(1);
    expect(fake.calls.indirectDraws).toBeGreaterThanOrEqual(2);
    expect(fake.calls.submits).toBe(1);
    expect(renderer.capabilities.opaqueMeshes).toBe(true);
    expect(renderer.capabilities.terrainLod).toBe(true);

    renderer.dispose();
    scene.dispose();
    geometry.dispose();
    material.dispose();
    terrainGeometryMaterial.dispose();
  });

  it('bridges instanced ECS batches and nested Object3D transforms', async () => {
    const fake = makeHost();
    const renderer = await WebGPUSceneCanvasRenderer.create(fake.canvas, { gpu: fake.gpu });
    const scene = new Scene();

    const instancedEntity = scene.createEntity('Instanced props');
    instancedEntity.add(new Transform()).position.x = -3;
    const instancedGeometry = new THREE.PlaneGeometry(1, 1);
    const instancedMaterial = new THREE.MeshBasicMaterial({ color: '#9a8866' });
    const instances = new InstancedMeshComponent(instancedGeometry, instancedMaterial, 3, 2);
    instances.setMatrixAt(0, new THREE.Matrix4());
    instances.setMatrixAt(1, new THREE.Matrix4().makeTranslation(2, 0, 0));
    instancedEntity.add(instances);

    const objectEntity = scene.createEntity('Static object hierarchy');
    objectEntity.add(new Transform()).position.x = 4;
    const root = new THREE.Group();
    root.position.y = 1;
    const childGeometry = new THREE.PlaneGeometry(1, 1);
    const childMaterial = new THREE.MeshStandardMaterial({ color: '#6688aa', roughness: 0.8 });
    const child = new THREE.Mesh(childGeometry, childMaterial);
    child.position.x = 2;
    root.add(child);
    objectEntity.add(new Object3DComponent(root));

    const camera = new THREE.PerspectiveCamera(60, 640 / 360, 0.1, 100);
    camera.position.set(0, 8, 20);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();

    const draws = renderer.render(scene, camera, 2);
    expect(draws).toBeGreaterThanOrEqual(2);
    expect(fake.calls.indirectDraws).toBeGreaterThanOrEqual(2);
    expect([...renderer.unsupportedReasons.values()]).toHaveLength(0);

    renderer.dispose();
    scene.dispose();
    instancedGeometry.dispose();
    instancedMaterial.dispose();
    childGeometry.dispose();
    childMaterial.dispose();
  });

  it('keeps unsupported transparent materials visible as diagnostics rather than crashing the frame', async () => {
    const fake = makeHost();
    const renderer = await WebGPUSceneCanvasRenderer.create(fake.canvas, { gpu: fake.gpu });
    const scene = new Scene();
    const entity = scene.createEntity('Transparent');
    entity.add(new Transform());
    const geometry = new THREE.PlaneGeometry(1, 1);
    const material = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.5 });
    entity.add(new MeshComponent(geometry, material));
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.z = 5;
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();

    expect(() => renderer.render(scene, camera, 0)).not.toThrow();
    expect([...renderer.unsupportedReasons.values()].some(reason => /transparent/.test(reason))).toBe(true);
    expect(fake.calls.submits).toBe(1);

    renderer.dispose();
    scene.dispose();
    geometry.dispose();
    material.dispose();
  });
});
