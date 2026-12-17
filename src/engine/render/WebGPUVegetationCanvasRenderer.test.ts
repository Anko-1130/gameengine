import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { Scene } from '../core/Scene';
import { WebGPUVegetationCanvasRenderer, type WebGPUCanvasHostLike } from './WebGPUVegetationCanvasRenderer';

function makeHost() {
  const calls = {
    configured: [] as unknown[],
    unconfigure: 0,
    textureCreates: 0,
    textureDestroys: 0,
    textureViews: 0,
    renderPasses: 0,
    submits: 0,
    deviceDestroyed: 0,
  };
  const device = {
    limits: {},
    queue: { writeBuffer: vi.fn(), submit: vi.fn(() => { calls.submits++; }) },
    createBuffer: () => ({ destroy: vi.fn() }),
    createTexture: () => {
      calls.textureCreates++;
      return {
        createView: () => { calls.textureViews++; return {}; },
        destroy: () => { calls.textureDestroys++; },
      };
    },
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginComputePass: () => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        dispatchWorkgroups: vi.fn(),
        end: vi.fn(),
      }),
      beginRenderPass: () => {
        calls.renderPasses++;
        return {
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexedIndirect: vi.fn(),
          end: vi.fn(),
        };
      },
      finish: () => ({}),
    }),
    destroy: () => { calls.deviceDestroyed++; },
  };
  const context = {
    configure: (configuration: unknown) => { calls.configured.push(configuration); },
    getCurrentTexture: () => ({ createView: () => ({}) }),
    unconfigure: () => { calls.unconfigure++; },
  };
  const gpu: WebGPUCanvasHostLike = {
    requestAdapter: async () => ({ requestDevice: async () => device as never }),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  };
  const canvas = {
    width: 640,
    height: 360,
    getContext: vi.fn((kind: string) => kind === 'webgpu' ? context : null),
  } as unknown as HTMLCanvasElement;
  return { gpu, canvas, calls, device };
}

describe('WebGPUVegetationCanvasRenderer', () => {
  it('creates a configured WebGPU surface, clears empty scenes, resizes depth and disposes resources', async () => {
    const fake = makeHost();
    const renderer = await WebGPUVegetationCanvasRenderer.create(fake.canvas, { gpu: fake.gpu });
    expect(fake.canvas.getContext).toHaveBeenCalledWith('webgpu');
    expect(fake.calls.configured).toHaveLength(1);
    expect(fake.calls.textureCreates).toBe(1);

    const scene = new Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    expect(renderer.render(scene, camera, 1)).toBe(0);
    expect(camera.aspect).toBeCloseTo(640 / 360);
    expect(fake.calls.renderPasses).toBe(1);
    expect(fake.calls.submits).toBe(1);

    (fake.canvas as unknown as { height: number }).height = 720;
    renderer.render(scene, camera, 2);
    expect(fake.calls.textureCreates).toBe(2);
    expect(fake.calls.textureDestroys).toBe(1);

    renderer.dispose();
    expect(fake.calls.textureDestroys).toBe(2);
    expect(fake.calls.unconfigure).toBe(1);
    expect(fake.calls.deviceDestroyed).toBe(1);
    scene.dispose();
  });

  it('rejects canvases whose context was already acquired by WebGL', async () => {
    const fake = makeHost();
    (fake.canvas.getContext as unknown as ReturnType<typeof vi.fn>).mockReturnValue(null);
    await expect(WebGPUVegetationCanvasRenderer.create(fake.canvas, { gpu: fake.gpu }))
      .rejects.toThrow(/fresh canvas that has not acquired WebGL/);
    expect(fake.calls.deviceDestroyed).toBe(1);
  });

  it('rejects canvas dimensions above the adapter texture limit', async () => {
    const fake = makeHost();
    fake.device.limits = { maxTextureDimension2D: 512 };
    await expect(WebGPUVegetationCanvasRenderer.create(fake.canvas, { gpu: fake.gpu }))
      .rejects.toThrow(/exceed the device texture limit/);
    expect(fake.calls.unconfigure).toBe(1);
    expect(fake.calls.deviceDestroyed).toBe(1);
  });

  it('rejects environments without WebGPU', async () => {
    const fake = makeHost();
    await expect(WebGPUVegetationCanvasRenderer.create(fake.canvas, { gpu: undefined as never }))
      .rejects.toThrow(/WebGPU is unavailable/);
  });
});
