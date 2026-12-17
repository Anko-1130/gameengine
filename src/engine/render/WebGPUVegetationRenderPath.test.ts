import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { packVegetationInstancedMesh, WebGPUVegetationRenderPath } from './WebGPUVegetationRenderPath';

function makeFakeDevice() {
  const writes: Array<{ buffer: unknown; offset: number; length: number; firstValue: number }> = [];
  const bindGroups: Array<{ entries: Array<{ binding: number }> }> = [];
  const shaderCodes: string[] = [];
  const textureUploads: string[] = [];
  const destroyedTextures: number[] = [];
  const calls: string[] = [];
  const buffer = () => ({ destroy: vi.fn() });
  const device = {
    queue: {
      writeBuffer: (target: unknown, offset: number, data: ArrayBufferView) => {
        writes.push({ buffer: target, offset, length: data.byteLength, firstValue: Number((data as unknown as { [index: number]: number })[0] ?? 0) });
      },
      submit: vi.fn(() => calls.push('submit')),
      writeTexture: () => textureUploads.push('data-texture'),
      copyExternalImageToTexture: () => textureUploads.push('external-image'),
    },
    createBuffer: vi.fn(() => buffer()),
    createTexture: vi.fn(({ label }: { label: string }) => ({
      label,
      createView: () => ({ label: label + '-view' }),
      destroy: () => destroyedTextures.push(1),
    })),
    createSampler: vi.fn(() => ({})),
    createShaderModule: vi.fn(({ code }: { code: string }) => {
      expect(code).toContain(code.includes('@vertex') ? '@vertex' : '@compute');
      shaderCodes.push(code);
      return { code };
    }),
    createComputePipeline: vi.fn(() => ({ getBindGroupLayout: () => ({ kind: 'compute-layout' }) })),
    createRenderPipeline: vi.fn(() => ({ getBindGroupLayout: () => ({ kind: 'render-layout' }) })),
    createBindGroup: vi.fn((descriptor: { entries: Array<{ binding: number }> }) => {
      bindGroups.push(descriptor);
      return {};
    }),
    createCommandEncoder: () => ({
      beginComputePass: () => ({
        setPipeline: () => calls.push('compute-pipeline'),
        setBindGroup: () => calls.push('compute-bind-group'),
        dispatchWorkgroups: (count: number) => calls.push(`dispatch:${count}`),
        end: () => calls.push('compute-end'),
      }),
      beginRenderPass: () => ({
        setPipeline: () => calls.push('render-pipeline'),
        setBindGroup: () => calls.push('render-bind-group'),
        setVertexBuffer: () => calls.push('vertex-buffer'),
        setIndexBuffer: () => calls.push('index-buffer'),
        drawIndexedIndirect: () => calls.push('draw-indexed-indirect'),
        end: () => calls.push('render-end'),
      }),
      finish: () => ({ commandBuffer: true }),
    }),
  };
  return { device, calls, writes, bindGroups, shaderCodes, textureUploads, destroyedTextures };
}

function makeMesh(): THREE.InstancedMesh {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), 4);
  mesh.count = 2;
  mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(1, 2, 3));
  mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(4, 5, 6));
  mesh.setColorAt(0, new THREE.Color(0.2, 0.4, 0.6));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.instanceColor!.needsUpdate = true;
  mesh.updateWorldMatrix(true, false);
  return mesh;
}

describe('WebGPUVegetationRenderPath', () => {
  it('packs existing InstancedMesh matrices, colors and local-space bounds', () => {
    const mesh = makeMesh();
    mesh.position.set(10, 0, 0);
    const packed = packVegetationInstancedMesh(mesh);
    expect(packed.instanceCount).toBe(2);
    expect(packed.capacity).toBe(4);
    expect(packed.instances).toHaveLength(4 * 32);
    expect(packed.instances[12]).toBeCloseTo(1);
    expect(packed.instances[16]).toBeCloseTo(0.2);
    expect(packed.bounds).toHaveLength(16);
    expect(packed.bounds[0]).toBeCloseTo(1);
    expect(packed.indices.length).toBeGreaterThan(0);
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  });

  it('encodes compute compaction, vertex indirection and indexed indirect draw in order', () => {
    const mesh = makeMesh();
    const packed = packVegetationInstancedMesh(mesh);
    const fake = makeFakeDevice();
    const path = new WebGPUVegetationRenderPath(fake.device as never, packed, 'bgra8unorm');
    const encoder = fake.device.createCommandEncoder();
    path.encode(
      encoder,
      new Float32Array([
        1, 0, 0, 100, -1, 0, 0, 100,
        0, 1, 0, 100, 0, -1, 0, 100,
        0, 0, 1, 100, 0, 0, -1, 100,
      ]),
      {},
      {},
      new THREE.Matrix4(),
      new THREE.Matrix4().makeTranslation(10, 0, 0),
      2,
      'clear',
      8.5,
    );
    expect(fake.calls).toEqual([
      'compute-pipeline', 'compute-bind-group', 'dispatch:1', 'compute-end',
      'render-pipeline', 'render-bind-group', 'vertex-buffer', 'index-buffer',
      'draw-indexed-indirect', 'render-end',
    ]);
    expect(fake.writes.some(write => write.length === 96)).toBe(true);
    expect(fake.writes.some(write => write.length === 256)).toBe(true);
    expect(fake.writes.some(write => write.length === 80)).toBe(true);
    expect(fake.writes.some(write => write.length === 4 && write.firstValue === 8.5)).toBe(true);
    expect(fake.bindGroups.at(-1)?.entries.map(entry => entry.binding)).toEqual([0, 1, 2, 3, 4]);
    expect(fake.shaderCodes.some(code => code.includes('workgroupBarrier') && code.includes('atomicCompareExchangeWeak'))).toBe(true);
    expect(fake.shaderCodes.some(code => code.includes('deformation.wind1.w') && code.includes('deformation.foliage2.z'))).toBe(true);
    expect(fake.shaderCodes.some(code => code.includes('fresnelSchlick') && code.includes('distribution') && code.includes('frame.cameraPosition.xyz'))).toBe(true);
    path.dispose();
    path.dispose();
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  });

  it('uploads sRGB base-color and green-channel alpha textures with alpha-cutout WGSL bindings', () => {
    const geometry = new THREE.PlaneGeometry(1, 1);
    const map = new THREE.Texture();
    map.image = { width: 2, height: 2 } as unknown as HTMLImageElement;
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.repeat.set(2, 2);
    const alphaMap = new THREE.DataTexture(new Uint8Array(2 * 2 * 4).fill(255), 2, 2);
    const material = new THREE.MeshBasicMaterial({ map, alphaMap, alphaTest: 0.5 });
    const mesh = new THREE.InstancedMesh(geometry, material, 2);
    mesh.count = 1;
    mesh.setMatrixAt(0, new THREE.Matrix4());
    const packed = packVegetationInstancedMesh(mesh);
    expect(packed.vertices.length).toBe(geometry.getAttribute('position').count * 8);
    expect(packed.material.alphaTest).toBe(0.5);

    const fake = makeFakeDevice();
    const path = new WebGPUVegetationRenderPath(fake.device as never, packed, 'bgra8unorm');
    expect(fake.textureUploads).toEqual(['external-image', 'data-texture']);
    expect(fake.bindGroups.at(-1)?.entries.map(entry => entry.binding)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(fake.shaderCodes.some(code => code.includes('textureSample(baseColorMap') &&
      code.includes('textureSample(alphaMaskMap') && code.includes('discard;'))).toBe(true);
    path.dispose();
    expect(fake.destroyedTextures).toHaveLength(2);
    map.dispose();
    alphaMap.dispose();
    geometry.dispose();
    material.dispose();
  });

  it('rejects grouped material geometry instead of silently drawing it with one material', () => {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), 2);
    expect(() => packVegetationInstancedMesh(mesh)).toThrow(/Grouped vegetation geometry/);
    geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  });

  it('rejects unsupported physical material features rather than silently flattening them', () => {
    const geometry = new THREE.PlaneGeometry(1, 1);
    const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshPhysicalMaterial({ clearcoat: 1 }), 2);
    expect(() => packVegetationInstancedMesh(mesh)).toThrow(/Advanced physical-material lobes/);
    geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  });

  it('rejects malformed frusta and out-of-capacity updates', () => {
    const mesh = makeMesh();
    const packed = packVegetationInstancedMesh(mesh);
    const fake = makeFakeDevice();
    const path = new WebGPUVegetationRenderPath(fake.device as never, packed, 'bgra8unorm');
    expect(() => path.encode(fake.device.createCommandEncoder(), new Float32Array(3), {}, {}, new THREE.Matrix4(), new THREE.Matrix4(), 2)).toThrow(RangeError);
    expect(() => path.updateInstances(new Float32Array(1), new Float32Array(1), 0)).toThrow(RangeError);
    expect(() => path.updateInstances(new Float32Array(4 * 32), new Float32Array(4 * 4), 5)).toThrow(RangeError);
    path.dispose();
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  });
});
