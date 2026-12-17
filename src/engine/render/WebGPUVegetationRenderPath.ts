import * as THREE from 'three';

interface GPUBufferLike { destroy(): void; }
interface GPUTextureLike {
  createView(descriptor?: { baseMipLevel?: number; mipLevelCount?: number }): unknown;
  destroy(): void;
}
interface GPUQueueLike {
  writeBuffer(buffer: GPUBufferLike, offset: number, data: ArrayBufferView): void;
  writeTexture?(
    destination: { texture: GPUTextureLike },
    data: ArrayBufferView,
    layout: { offset?: number; bytesPerRow: number; rowsPerImage: number },
    size: { width: number; height: number; depthOrArrayLayers: number },
  ): void;
  copyExternalImageToTexture?(
    source: { source: unknown },
    destination: { texture: GPUTextureLike; flipY?: boolean; premultipliedAlpha?: boolean; colorSpace?: 'srgb' | 'display-p3' },
    size: { width: number; height: number; depthOrArrayLayers: number },
  ): void;
}
interface GPUDeviceLike {
  queue: GPUQueueLike;
  limits?: { maxBufferSize?: number; maxStorageBufferBindingSize?: number; maxTextureDimension2D?: number };
  lost?: Promise<{ reason?: string; message: string }>; 
  createBuffer(descriptor: { label?: string; size: number; usage: number }): GPUBufferLike;
  createTexture?(descriptor: { label?: string; size: { width: number; height: number; depthOrArrayLayers?: number }; format: string; usage: number; mipLevelCount?: number }): GPUTextureLike;
  createSampler?(descriptor: any): unknown;
  createCommandEncoder?(): GPUCommandEncoderLike;
  queue: GPUQueueLike & { submit?(commands: unknown[]): void };
  createShaderModule(descriptor: { label?: string; code: string }): unknown;
  createComputePipeline(descriptor: any): { getBindGroupLayout(index: number): unknown };
  createRenderPipeline(descriptor: any): { getBindGroupLayout(index: number): unknown };
  createBindGroup(descriptor: any): unknown;
}
interface GPUComputePassLike {
  setPipeline(pipeline: unknown): void;
  setBindGroup(index: number, group: unknown): void;
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
  end(): void;
}
export interface GPUVegetationRenderPassLike {
  setPipeline(pipeline: unknown): void;
  setBindGroup(index: number, group: unknown): void;
  setVertexBuffer(slot: number, buffer: GPUBufferLike): void;
  setIndexBuffer(buffer: GPUBufferLike, format: 'uint16' | 'uint32'): void;
  drawIndexedIndirect(buffer: GPUBufferLike, offset: number): void;
  end(): void;
}
export interface GPUCommandEncoderLike {
  beginComputePass(): GPUComputePassLike;
  beginRenderPass(descriptor: any): GPUVegetationRenderPassLike;
  finish(): unknown;
}
export interface GPUDeviceWithEncoder extends GPUDeviceLike {
  createCommandEncoder(): GPUCommandEncoderLike;
  queue: GPUQueueLike & { submit(commands: unknown[]): void };
}

const BUFFER = { COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256 } as const;
const WORKGROUP_SIZE = 128;
/** WGSL InstanceData: mat4 + color vec4 + three padded normal columns. */
const INSTANCE_FLOATS = 32;

export interface WebGPUVegetationMaterialData {
  baseColor: Float32Array;
  map: THREE.Texture | null;
  alphaMap: THREE.Texture | null;
  alphaTest: number;
  mapUvTransform: Float32Array;
  alphaUvTransform: Float32Array;
  roughness: number;
  metalness: number;
  unlit: boolean;
  doubleSided: boolean;
  backSided: boolean;
}

export interface WebGPUVegetationNativeMetadata {
  supported?: boolean;
  wind?: { amplitude: number; frequency: number; speed: number; gust: number; baseY: number; topY: number } | null;
  foliage?: {
    transmissionStrength: number;
    transmissionColor: number[];
    thickness: number;
    transmissionWrap: number;
    absorptionColor: number[];
    scatteringPower: number;
    thicknessMapUnsupported?: boolean;
  } | null;
}

export interface WebGPUVegetationFrameSettings {
  cameraPosition: THREE.Vector3;
  lightDirection: THREE.Vector3;
  lightColor: THREE.Color;
  lightIntensity: number;
  ambientColor: THREE.Color;
}

export interface WebGPUVegetationBatchData {
  vertices: Float32Array;
  indices: Uint16Array | Uint32Array;
  instances: Float32Array;
  bounds: Float32Array;
  indexFormat: 'uint16' | 'uint32';
  /** Allocated InstancedMesh capacity, not the active instance count. */
  capacity: number;
  instanceCount: number;
  material: WebGPUVegetationMaterialData;
  /** 20 floats of wind and foliage parameters, updated once per frame for wind time. */
  deformation: Float32Array;
}

const UNSUPPORTED_TEXTURE_SLOTS = [
  'aoMap', 'bumpMap', 'normalMap', 'roughnessMap',
  'metalnessMap', 'emissiveMap', 'displacementMap', 'lightMap', 'envMap',
] as const;

function extractMaterial(mesh: THREE.InstancedMesh): WebGPUVegetationMaterialData {
  const nativeMetadata = mesh.userData.aetherNativeVegetation as WebGPUVegetationNativeMetadata | undefined;
  const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (!material || (Array.isArray(mesh.material) && mesh.material.some(candidate => candidate !== material))) {
    throw new Error('Native WebGPU vegetation currently requires one shared material for the entire batch.');
  }
  const hasCustomShader = material.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile ||
    material.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey;
  if (hasCustomShader && nativeMetadata?.supported !== true) {
    throw new Error('Custom onBeforeCompile shaders must be explicitly described by native WGSL vegetation metadata.');
  }
  if (nativeMetadata?.supported === false || nativeMetadata?.foliage?.thicknessMapUnsupported) {
    throw new Error('This vegetation batch uses custom material features that are not yet represented in WGSL.');
  }
  if (material.transparent || material.opacity !== 1) {
    throw new Error('Blended transparent vegetation is not supported by the native opaque/cutout pipeline.');
  }
  if (material.vertexColors) {
    throw new Error('Geometry vertex colors are not supported by this native vegetation pipeline; use instance colors instead.');
  }
  const renderFlags = material as THREE.MeshBasicMaterial & THREE.MeshStandardMaterial;
  if (renderFlags.wireframe || renderFlags.flatShading || material.alphaHash || material.alphaToCoverage ||
      material.clippingPlanes?.length || material.clipIntersection || material.clipShadows ||
      material.polygonOffset || material.depthWrite === false || material.colorWrite === false ||
      material.stencilWrite) {
    throw new Error('This vegetation material uses raster or depth features not yet represented by the native WebGPU pipeline.');
  }
  if (mesh.geometry.morphAttributes && Object.values(mesh.geometry.morphAttributes).some(attributes => attributes.length > 0)) {
    throw new Error('Morph-target vegetation geometry must be baked before native WebGPU rendering.');
  }
  if ('emissive' in material) {
    const emissiveMaterial = material as THREE.MeshStandardMaterial;
    if (emissiveMaterial.emissive.r !== 0 || emissiveMaterial.emissive.g !== 0 ||
        emissiveMaterial.emissive.b !== 0 || emissiveMaterial.emissiveIntensity !== 1) {
      throw new Error('Emissive vegetation materials must be explicitly ported to WGSL before native rendering.');
    }
  }
  const physical = material as THREE.MeshPhysicalMaterial;
  if (physical.isMeshPhysicalMaterial && (
      (physical.clearcoat ?? 0) > 0 || (physical.sheen ?? 0) > 0 ||
      (physical.transmission ?? 0) > 0 || (physical.ior ?? 1.5) !== 1.5 ||
      (physical.iridescence ?? 0) > 0 || (physical.anisotropy ?? 0) > 0 ||
      (physical.dispersion ?? 0) > 0
  )) {
    throw new Error('Advanced physical-material lobes are not yet represented by the native vegetation PBR shader.');
  }
  for (const slot of UNSUPPORTED_TEXTURE_SLOTS) {
    if (slot in material && (material as unknown as Record<string, unknown>)[slot]) {
      throw new Error(`Material texture ${slot} must be explicitly ported before using native WebGPU vegetation.`);
    }
  }
  const map = 'map' in material ? (material as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial).map : null;
  const alphaMap = 'alphaMap' in material ? (material as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial).alphaMap : null;
  for (const texture of [map, alphaMap]) {
    if (!texture) continue;
    if (!texture.isTexture || texture.channel !== 0 || texture.mapping !== THREE.UVMapping) {
      throw new Error('Native vegetation maps must use standard UV channel 0 mapping.');
    }
    const image = texture.image as { width?: number; height?: number; data?: unknown } | undefined;
    if (!image || !Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height) ||
        (image.width ?? 0) < 1 || (image.height ?? 0) < 1) {
      throw new Error('Vegetation textures must be fully loaded before native WebGPU registration.');
    }
    if ((texture as THREE.CompressedTexture).isCompressedTexture) {
      throw new Error('Compressed vegetation textures must be decompressed or kept on the WebGL compatibility path.');
    }
    if (texture.colorSpace && texture.colorSpace !== THREE.NoColorSpace &&
        texture.colorSpace !== THREE.SRGBColorSpace) {
      throw new Error('Only linear and sRGB vegetation texture color spaces are supported.');
    }
  }
  if (map || alphaMap) {
    const uv = mesh.geometry.getAttribute('uv');
    if (!uv || uv.itemSize < 2) throw new Error('Textured vegetation requires a vec2 UV attribute.');
  }
  const color = 'color' in material && (material as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial).color
    ? (material as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial).color
    : new THREE.Color(1, 1, 1);
  const standard = material as THREE.MeshStandardMaterial;
  const isBasic = (material as THREE.MeshBasicMaterial).isMeshBasicMaterial === true;
  const isStandard = standard.isMeshStandardMaterial === true || (material as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial === true;
  if (!isBasic && !isStandard) {
    throw new Error('Native WebGPU vegetation supports MeshBasicMaterial, MeshStandardMaterial and MeshPhysicalMaterial only.');
  }
  const uvTransform = (texture: THREE.Texture | null): Float32Array => {
    if (!texture) return new Float32Array(8);
    if (texture.matrixAutoUpdate) texture.updateMatrix();
    const e = texture.matrix.elements;
    return new Float32Array([e[0], e[3], e[6], 0, e[1], e[4], e[7], 0]);
  };
  return {
    baseColor: new Float32Array([color.r, color.g, color.b, 1]),
    map,
    alphaMap,
    alphaTest: material.alphaTest,
    mapUvTransform: uvTransform(map),
    alphaUvTransform: uvTransform(alphaMap),
    roughness: isBasic ? 1 : THREE.MathUtils.clamp(standard.roughness ?? 1, 0.04, 1),
    metalness: isBasic ? 0 : THREE.MathUtils.clamp(standard.metalness ?? 0, 0, 1),
    unlit: isBasic,
    doubleSided: material.side === THREE.DoubleSide,
    backSided: material.side === THREE.BackSide,
  };
}

/** Conservative upper bound for the largest singular value of a 3x3 matrix. */
function extractDeformation(mesh: THREE.InstancedMesh): Float32Array {
  const metadata = mesh.userData.aetherNativeVegetation as WebGPUVegetationNativeMetadata | undefined;
  if (metadata?.supported === false) {
    throw new Error('Vegetation material metadata marks this batch as incompatible with native WGSL.');
  }
  const wind = metadata?.wind;
  const foliage = metadata?.foliage;
  const transmission = foliage?.transmissionColor ?? [0, 0, 0];
  const absorption = foliage?.absorptionColor ?? [0, 0, 0];
  return new Float32Array([
    0, wind?.amplitude ?? 0, wind?.frequency ?? 0, wind?.speed ?? 0,
    wind?.gust ?? 0, wind?.baseY ?? 0, wind?.topY ?? 1, wind ? 1 : 0,
    foliage?.transmissionStrength ?? 0, transmission[0], transmission[1], transmission[2],
    foliage?.thickness ?? 0, foliage?.transmissionWrap ?? 0,
    absorption[0], absorption[1], absorption[2], foliage?.scatteringPower ?? 1.5,
    foliage ? 1 : 0, 0,
  ]);
}

interface GPUVegetationTextureResource {
  texture: GPUTextureLike;
  sampler: unknown;
}

function textureAddressMode(wrap: THREE.Wrapping): 'clamp-to-edge' | 'repeat' | 'mirror-repeat' {
  if (wrap === THREE.RepeatWrapping) return 'repeat';
  if (wrap === THREE.MirroredRepeatWrapping) return 'mirror-repeat';
  return 'clamp-to-edge';
}

function textureFilter(filter: number): 'nearest' | 'linear' {
  return filter === THREE.NearestFilter ||
    filter === THREE.NearestMipmapNearestFilter ||
    filter === THREE.NearestMipmapLinearFilter
    ? 'nearest'
    : 'linear';
}

function textureUsesMipmaps(filter: number): boolean {
  return filter !== THREE.NearestFilter && filter !== THREE.LinearFilter;
}

function createMipMapWGSL(srgb: boolean): string {
  const convertToLinear = srgb
    ? `fn srgbToLinearChannel(c: f32) -> f32 {
  return select(c / 12.92, pow((c + 0.055) / 1.055, 2.4), c > 0.04045);
}
fn linearToSrgbChannel(c: f32) -> f32 {
  return select(c * 12.92, 1.055 * pow(max(c, 0.0), 1.0 / 2.4) - 0.055, c > 0.0031308);
}
fn toLinear(pixel: vec4<f32>) -> vec4<f32> {
  return vec4<f32>(srgbToLinearChannel(pixel.r), srgbToLinearChannel(pixel.g),
    srgbToLinearChannel(pixel.b), pixel.a);
}
fn toEncoded(pixel: vec4<f32>) -> vec4<f32> {
  return vec4<f32>(linearToSrgbChannel(pixel.r), linearToSrgbChannel(pixel.g),
    linearToSrgbChannel(pixel.b), pixel.a);
}`
    : `fn toLinear(pixel: vec4<f32>) -> vec4<f32> { return pixel; }
fn toEncoded(pixel: vec4<f32>) -> vec4<f32> { return pixel; }`;
  return `
@group(0) @binding(0) var sourceMip: texture_2d<f32>;
@group(0) @binding(1) var destinationMip: texture_storage_2d<rgba8unorm, write>;
${convertToLinear}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let destinationSize = textureDimensions(destinationMip);
  if (gid.x >= destinationSize.x || gid.y >= destinationSize.y) { return; }
  let sourceSize = textureDimensions(sourceMip);
  let begin = (gid.xy * sourceSize) / destinationSize;
  let end = ((gid.xy + vec2<u32>(1u)) * sourceSize + destinationSize - vec2<u32>(1u)) / destinationSize;
  var sum = vec4<f32>(0.0);
  var sampleCount = 0u;
  for (var y = begin.y; y < end.y; y += 1u) {
    for (var x = begin.x; x < end.x; x += 1u) {
      let pixel = textureLoad(sourceMip, vec2<i32>(i32(x), i32(y)), 0);
      sum += toLinear(pixel);
      sampleCount += 1u;
    }
  }
  let average = sum / f32(max(sampleCount, 1u));
  textureStore(destinationMip, vec2<i32>(gid.xy), toEncoded(average));
}
`;
}

function generateVegetationMipmaps(
  device: GPUDeviceLike,
  texture: GPUTextureLike,
  width: number,
  height: number,
  mipLevelCount: number,
  srgb: boolean,
): void {
  if (mipLevelCount <= 1) return;
  if (!device.createShaderModule || !device.createComputePipeline ||
      !device.createBindGroup || !device.createCommandEncoder || !device.queue.submit) {
    throw new Error('This WebGPU device does not expose the compute operations required for texture mip generation.');
  }
  const module = device.createShaderModule({
    label: 'AETHER vegetation texture mip generation WGSL',
    code: createMipMapWGSL(srgb),
  });
  const pipeline = device.createComputePipeline({
    label: 'AETHER vegetation texture mip generation pipeline',
    layout: 'auto',
    compute: { module, entryPoint: 'main' },
  });
  const encoder = device.createCommandEncoder();
  for (let level = 1; level < mipLevelCount; level++) {
    const sourceView = texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 });
    const destinationView = texture.createView({ baseMipLevel: level, mipLevelCount: 1 });
    const bindGroup = device.createBindGroup({
      label: 'AETHER vegetation texture mip level ' + level,
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: sourceView },
        { binding: 1, resource: destinationView },
      ],
    });
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    const levelWidth = Math.max(1, width >> level);
    const levelHeight = Math.max(1, height >> level);
    pass.dispatchWorkgroups(Math.ceil(levelWidth / 8), Math.ceil(levelHeight / 8));
    pass.end();
  }
  device.queue.submit([encoder.finish()]);
}

/** Uploads image-backed or unsigned-byte RGBA textures and generates mips in linear-light space. */
function createVegetationTextureResource(
  device: GPUDeviceLike,
  source: THREE.Texture,
  label: string,
): GPUVegetationTextureResource {
  if (!device.createTexture || !device.createSampler) {
    throw new Error('This WebGPU device contract does not expose texture and sampler creation.');
  }
  const image = source.image as {
    width?: number;
    height?: number;
    data?: ArrayBufferView;
  } | undefined;
  const width = image?.width ?? 0;
  const height = image?.height ?? 0;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error('Vegetation texture image dimensions are invalid.');
  }
  const maxDimension = device.limits?.maxTextureDimension2D;
  if (maxDimension !== undefined && (width > maxDimension || height > maxDimension)) {
    throw new RangeError('Vegetation texture exceeds this WebGPU device texture-size limit.');
  }

  const srgb = source.colorSpace === THREE.SRGBColorSpace;
  const mipmapEnabled = source.generateMipmaps && textureUsesMipmaps(source.minFilter);
  const mipLevelCount = mipmapEnabled ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1;
  const texture = device.createTexture({
    label,
    size: { width, height, depthOrArrayLayers: 1 },
    format: 'rgba8unorm',
    usage: 14,
    mipLevelCount,
  });

  try {
    if (image?.data) {
      if (source.format !== THREE.RGBAFormat || source.type !== THREE.UnsignedByteType ||
          (!(image.data instanceof Uint8Array) && !(image.data instanceof Uint8ClampedArray))) {
        throw new Error('Native vegetation DataTextures currently require unsigned-byte RGBA pixels.');
      }
      const pixels = image.data as Uint8Array | Uint8ClampedArray;
      if (pixels.byteLength !== width * height * 4) {
        throw new Error('Vegetation DataTexture data length does not match its RGBA dimensions.');
      }
      const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
      const padded = new Uint8Array(bytesPerRow * height);
      for (let y = 0; y < height; y++) {
        const sourceY = source.flipY ? height - 1 - y : y;
        const sourceStart = sourceY * width * 4;
        padded.set(pixels.subarray(sourceStart, sourceStart + width * 4), y * bytesPerRow);
      }
      if (!device.queue.writeTexture) {
        throw new Error('WebGPU queue.writeTexture is required for DataTexture vegetation maps.');
      }
      device.queue.writeTexture(
        { texture },
        padded,
        { offset: 0, bytesPerRow, rowsPerImage: height },
        { width, height, depthOrArrayLayers: 1 },
      );
    } else {
      if (!device.queue.copyExternalImageToTexture) {
        throw new Error('WebGPU queue.copyExternalImageToTexture is required for image-backed vegetation maps.');
      }
      device.queue.copyExternalImageToTexture(
        { source: image },
        {
          texture,
          flipY: source.flipY,
          premultipliedAlpha: source.premultiplyAlpha,
          ...(srgb ? { colorSpace: 'srgb' as const } : {}),
        },
        { width, height, depthOrArrayLayers: 1 },
      );
    }

    generateVegetationMipmaps(device, texture, width, height, mipLevelCount, srgb);
    const mipmapFilter = source.minFilter === THREE.NearestMipmapNearestFilter ||
      source.minFilter === THREE.LinearMipmapNearestFilter
      ? 'nearest'
      : 'linear';
    const sampler = device.createSampler({
      addressModeU: textureAddressMode(source.wrapS),
      addressModeV: textureAddressMode(source.wrapT),
      magFilter: textureFilter(source.magFilter),
      minFilter: textureFilter(source.minFilter),
      mipmapFilter,
      lodMinClamp: 0,
      lodMaxClamp: mipLevelCount - 1,
    });
    return { texture, sampler };
  } catch (error) {
    texture.destroy();
    throw error;
  }
}


function conservativeMaxScale(matrix: THREE.Matrix4): number {
  const e = matrix.elements;
  const c0 = new THREE.Vector3(e[0], e[1], e[2]);
  const c1 = new THREE.Vector3(e[4], e[5], e[6]);
  const c2 = new THREE.Vector3(e[8], e[9], e[10]);
  const g00 = c0.dot(c0), g11 = c1.dot(c1), g22 = c2.dot(c2);
  const g01 = Math.abs(c0.dot(c1)), g02 = Math.abs(c0.dot(c2)), g12 = Math.abs(c1.dot(c2));
  return Math.sqrt(Math.max(g00 + g01 + g02, g11 + g01 + g12, g22 + g02 + g12));
}

/**
 * Packs existing InstancedMesh records into stable GPU storage. The mesh's
 * object transform remains separate, so moving its parent does not require
 * rebuilding every instance record or its local bounds.
 */
export function packVegetationInstancedMesh(mesh: THREE.InstancedMesh): WebGPUVegetationBatchData {
  const material = extractMaterial(mesh);
  const sourceGeometry = mesh.geometry;
  const geometry = sourceGeometry.clone();
  try {
    const position = geometry.getAttribute('position');
    if (!position || position.itemSize < 3) throw new Error('Vegetation geometry requires a vec3 position attribute.');
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    const normal = geometry.getAttribute('normal');
    if (!normal || normal.itemSize < 3) throw new Error('Vegetation geometry requires a vec3 normal attribute.');

    const uv = geometry.getAttribute('uv');
    const vertices = new Float32Array(position.count * 8);
    for (let i = 0; i < position.count; i++) {
      const offset = i * 8;
      vertices[offset] = position.getX(i);
      vertices[offset + 1] = position.getY(i);
      vertices[offset + 2] = position.getZ(i);
      vertices[offset + 3] = normal.getX(i);
      vertices[offset + 4] = normal.getY(i);
      vertices[offset + 5] = normal.getZ(i);
      vertices[offset + 6] = uv?.itemSize >= 2 ? uv.getX(i) : 0;
      vertices[offset + 7] = uv?.itemSize >= 2 ? uv.getY(i) : 0;
    }

    if (geometry.groups.length > 0) {
      throw new Error('Grouped vegetation geometry requires separate material batches before native GPU rendering.');
    }

    const sourceIndex = geometry.index;
    const sourceCount = sourceIndex ? sourceIndex.count : position.count;
    const drawStart = geometry.drawRange.start;
    const drawCount = geometry.drawRange.count;
    if (!Number.isSafeInteger(drawStart) || drawStart < 0 ||
        !(drawCount === Infinity || (Number.isSafeInteger(drawCount) && drawCount >= 0))) {
      throw new RangeError('Vegetation geometry drawRange is invalid.');
    }
    const start = Math.min(drawStart, sourceCount);
    const count = Math.min(drawCount === Infinity ? sourceCount - start : drawCount, sourceCount - start);
    if (count < 1) throw new Error('Vegetation geometry has an empty draw range.');
    let indices: Uint16Array | Uint32Array;
    if (sourceIndex) {
      const slice = sourceIndex.array.slice(start, start + count) as ArrayLike<number>;
      indices = sourceIndex.array instanceof Uint32Array
        ? new Uint32Array(slice)
        : new Uint16Array(slice);
    } else {
      const maxIndex = start + count - 1;
      const IndexArray = maxIndex > 65535 ? Uint32Array : Uint16Array;
      indices = new IndexArray(count);
      for (let i = 0; i < count; i++) indices[i] = start + i;
    }

    const capacity = mesh.instanceMatrix.count;
    const instanceCount = mesh.count;
    if (!Number.isSafeInteger(capacity) || capacity < 1 ||
        !Number.isSafeInteger(instanceCount) || instanceCount < 0 || instanceCount > capacity) {
      throw new RangeError('InstancedMesh capacity or active count is invalid.');
    }

    const instances = new Float32Array(capacity * INSTANCE_FLOATS);
    const bounds = new Float32Array(capacity * 4);
    const localSphere = geometry.boundingSphere ?? (geometry.computeBoundingSphere(), geometry.boundingSphere);
    if (!localSphere) throw new Error('Vegetation geometry has no finite bounding sphere.');
    const center = localSphere.center;
    const instanceMatrix = new THREE.Matrix4();
    const normalMatrix = new THREE.Matrix3();
    const color = new THREE.Color();

    for (let i = 0; i < capacity; i++) {
      const sourceOffset = i * 16;
      const targetOffset = i * INSTANCE_FLOATS;
      instanceMatrix.fromArray(mesh.instanceMatrix.array, sourceOffset);
      if (Math.abs(instanceMatrix.determinant()) < 1e-10) {
        throw new RangeError(`Instance ${i} has a singular transform and cannot be lit correctly.`);
      }
      for (let j = 0; j < 16; j++) instances[targetOffset + j] = instanceMatrix.elements[j];

      if (mesh.instanceColor && i < instanceCount) color.fromArray(mesh.instanceColor.array, i * 3);
      else color.setRGB(1, 1, 1);
      instances[targetOffset + 16] = color.r;
      instances[targetOffset + 17] = color.g;
      instances[targetOffset + 18] = color.b;
      instances[targetOffset + 19] = 1;

      normalMatrix.getNormalMatrix(instanceMatrix);
      const normalElements = normalMatrix.elements;
      instances[targetOffset + 20] = normalElements[0];
      instances[targetOffset + 21] = normalElements[1];
      instances[targetOffset + 22] = normalElements[2];
      instances[targetOffset + 24] = normalElements[3];
      instances[targetOffset + 25] = normalElements[4];
      instances[targetOffset + 26] = normalElements[5];
      instances[targetOffset + 28] = normalElements[6];
      instances[targetOffset + 29] = normalElements[7];
      instances[targetOffset + 30] = normalElements[8];

      const localCenter = center.clone().applyMatrix4(instanceMatrix);
      const radius = localSphere.radius * conservativeMaxScale(instanceMatrix);
      const boundsOffset = i * 4;
      bounds[boundsOffset] = localCenter.x;
      bounds[boundsOffset + 1] = localCenter.y;
      bounds[boundsOffset + 2] = localCenter.z;
      bounds[boundsOffset + 3] = radius;
    }

    for (const value of vertices) if (!Number.isFinite(value)) throw new RangeError('Vegetation vertex data must be finite.');
    for (const value of indices) if (!Number.isSafeInteger(value) || value < 0 || value >= position.count) {
      throw new RangeError('Vegetation index data references a vertex outside the geometry.');
    }
    for (const value of instances) if (!Number.isFinite(value)) throw new RangeError('Vegetation instance data must be finite.');
    for (const value of bounds) if (!Number.isFinite(value)) throw new RangeError('Vegetation bounds must be finite.');

    return {
      vertices,
      indices,
      instances,
      bounds,
      indexFormat: indices instanceof Uint32Array ? 'uint32' : 'uint16',
      capacity,
      instanceCount,
      material,
      deformation: extractDeformation(mesh),
    };
  } finally {
    geometry.dispose();
  }
}

function createComputeWGSL(): string {
  return `
struct Frustum { planes: array<vec4<f32>, 6>, };
struct DrawArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};
struct FrameData {
  viewProjection: mat4x4<f32>,
  objectModel: mat4x4<f32>,
  objectNormal: mat4x4<f32>,
};
@group(0) @binding(0) var<storage, read> bounds: array<vec4<f32>>;
@group(0) @binding(1) var<uniform> frustum: Frustum;
@group(0) @binding(2) var<storage, read_write> visible: array<u32>;
@group(0) @binding(3) var<storage, read_write> args: DrawArgs;
@group(0) @binding(4) var<uniform> params: vec4<u32>;
@group(0) @binding(5) var<uniform> frame: FrameData;
var<workgroup> scanValues: array<u32, ${WORKGROUP_SIZE}>;
var<workgroup> groupStart: u32;
var<workgroup> groupReserve: u32;

@compute @workgroup_size(${WORKGROUP_SIZE})
fn main(
  @builtin(global_invocation_id) globalId: vec3<u32>,
  @builtin(local_invocation_index) localId: u32
) {
  let instanceIndex = globalId.x;
  var visibleFlag = 0u;
  if (instanceIndex < params.x) {
    let sphere = bounds[instanceIndex];
    let worldCenter = (frame.objectModel * vec4<f32>(sphere.xyz, 1.0)).xyz;
    let c0 = frame.objectModel[0].xyz;
    let c1 = frame.objectModel[1].xyz;
    let c2 = frame.objectModel[2].xyz;
    let g00 = dot(c0, c0);
    let g11 = dot(c1, c1);
    let g22 = dot(c2, c2);
    let g01 = abs(dot(c0, c1));
    let g02 = abs(dot(c0, c2));
    let g12 = abs(dot(c1, c2));
    let scaleUpperBound = sqrt(max(g00 + g01 + g02, max(g11 + g01 + g12, g22 + g02 + g12)));
    let worldRadius = sphere.w * scaleUpperBound;
    var inside = true;
    for (var planeIndex = 0u; planeIndex < 6u; planeIndex += 1u) {
      let plane = frustum.planes[planeIndex];
      if (dot(plane.xyz, worldCenter) + plane.w < -worldRadius * length(plane.xyz)) {
        inside = false;
        break;
      }
    }
    if (inside) { visibleFlag = 1u; }
  }

  scanValues[localId] = visibleFlag;
  workgroupBarrier();
  for (var offset = 1u; offset < ${WORKGROUP_SIZE}u; offset *= 2u) {
    var addend = 0u;
    if (localId >= offset) { addend = scanValues[localId - offset]; }
    workgroupBarrier();
    scanValues[localId] += addend;
    workgroupBarrier();
  }

  let localExclusive = scanValues[localId] - visibleFlag;
  if (localId == ${WORKGROUP_SIZE - 1}u) {
    let totalVisible = scanValues[localId];
    var current = atomicLoad(&args.instanceCount);
    loop {
      let remaining = select(0u, params.y - current, current < params.y);
      let reserve = min(totalVisible, remaining);
      if (reserve == 0u) {
        groupStart = current;
        groupReserve = 0u;
        break;
      }
      let result = atomicCompareExchangeWeak(&args.instanceCount, current, current + reserve);
      if (result.exchanged) {
        groupStart = current;
        groupReserve = reserve;
        break;
      }
      current = result.old_value;
    }
  }
  workgroupBarrier();
  if (visibleFlag == 1u && localExclusive < groupReserve) {
    visible[groupStart + localExclusive] = instanceIndex;
  }
}
`;
}

function createRenderWGSL(materialData: WebGPUVegetationMaterialData): string {
  let nextBinding = 5;
  let textureBindings = '';
  let mapSampleCode = 'let baseMapSample = vec4<f32>(1.0);';
  let alphaSampleCode = 'let alphaMask = 1.0;';
  if (materialData.map) {
    const textureBinding = nextBinding++;
    const samplerBinding = nextBinding++;
    textureBindings += `@group(0) @binding(${textureBinding}) var baseColorMap: texture_2d<f32>;
@group(0) @binding(${samplerBinding}) var baseColorSampler: sampler;
`;
    mapSampleCode = `let mapUv = vec2<f32>(
    dot(material.mapUvRow0.xy, input.uv) + material.mapUvRow0.z,
    dot(material.mapUvRow1.xy, input.uv) + material.mapUvRow1.z
  );
  let baseMapSample = textureSample(baseColorMap, baseColorSampler, mapUv);`;
  }
  if (materialData.alphaMap) {
    const textureBinding = nextBinding++;
    const samplerBinding = nextBinding++;
    textureBindings += `@group(0) @binding(${textureBinding}) var alphaMaskMap: texture_2d<f32>;
@group(0) @binding(${samplerBinding}) var alphaMaskSampler: sampler;
`;
    alphaSampleCode = `let alphaUv = vec2<f32>(
    dot(material.alphaUvRow0.xy, input.uv) + material.alphaUvRow0.z,
    dot(material.alphaUvRow1.xy, input.uv) + material.alphaUvRow1.z
  );
  let alphaMask = textureSample(alphaMaskMap, alphaMaskSampler, alphaUv).g;`;
  }

  return `
struct InstanceData {
  model: mat4x4<f32>,
  color: vec4<f32>,
  normal0: vec4<f32>,
  normal1: vec4<f32>,
  normal2: vec4<f32>,
};
struct FrameData {
  viewProjection: mat4x4<f32>,
  objectModel: mat4x4<f32>,
  objectNormal: mat4x4<f32>,
  cameraPosition: vec4<f32>,
  lightDirectionIntensity: vec4<f32>,
  lightColor: vec4<f32>,
  ambientColor: vec4<f32>,
};
struct MaterialData {
  baseColor: vec4<f32>,
  parameters: vec4<f32>,
  alphaSettings: vec4<f32>,
  mapUvRow0: vec4<f32>,
  mapUvRow1: vec4<f32>,
  alphaUvRow0: vec4<f32>,
  alphaUvRow1: vec4<f32>,
};
struct DeformationData {
  wind0: vec4<f32>,
  wind1: vec4<f32>,
  foliage0: vec4<f32>,
  foliage1: vec4<f32>,
  foliage2: vec4<f32>,
};
@group(0) @binding(0) var<storage, read> instances: array<InstanceData>;
@group(0) @binding(1) var<storage, read> visible: array<u32>;
@group(0) @binding(2) var<uniform> frame: FrameData;
@group(0) @binding(3) var<uniform> material: MaterialData;
@group(0) @binding(4) var<uniform> deformation: DeformationData;
${textureBindings}
struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};
struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) color: vec4<f32>,
  @location(2) worldPosition: vec3<f32>,
  @location(3) uv: vec2<f32>,
};
@vertex
fn vsMain(input: VertexInput, @builtin(instance_index) compactedId: u32) -> VertexOutput {
  let sourceId = visible[compactedId];
  let instance = instances[sourceId];
  var localPosition = input.position;
  var localNormal = input.normal;
  if (deformation.wind1.w > 0.5) {
    let origin = (frame.objectModel * instance.model * vec4<f32>(0.0, 0.0, 0.0, 1.0)).xyz;
    let amplitude = deformation.wind0.y;
    let frequency = deformation.wind0.z;
    let speed = deformation.wind0.w;
    let phase = deformation.wind0.x * speed +
      dot(origin.xz, vec2<f32>(frequency, frequency * 0.73));
    let heightT = clamp(
      (input.position.y - deformation.wind1.y) /
      max(deformation.wind1.z - deformation.wind1.y, 0.001), 0.0, 1.0
    );
    let height = heightT * heightT * (3.0 - 2.0 * heightT);
    let heightDerivative = 6.0 * heightT * (1.0 - heightT) /
      max(deformation.wind1.z - deformation.wind1.y, 0.001);
    let wavePhase = phase + input.position.y * 0.45;
    let wave = sin(wavePhase) * amplitude;
    let waveDerivative = cos(wavePhase) * 0.45 * amplitude;
    let detailPhase = phase * 1.37 + input.position.y * 1.13 +
      dot(input.position.xz, vec2<f32>(0.17, -0.13));
    let detail = sin(detailPhase) * amplitude * 0.22;
    let detailDerivative = cos(detailPhase) * 1.13 * amplitude * 0.22;
    let gustWave = sin(deformation.wind0.x * speed * 0.31 +
      dot(origin.xz, vec2<f32>(0.031, -0.047))) * amplitude * deformation.wind1.x;
    let combined = wave + detail + gustWave;
    let slopeX = (waveDerivative + detailDerivative) * height +
      combined * heightDerivative;
    let slopeZ = (waveDerivative * 0.38 + detailDerivative * 0.62) * height +
      (wave * 0.38 + detail * 0.62 + gustWave * 0.25) * heightDerivative;
    localPosition.x += combined * height;
    localPosition.z += (wave * 0.38 + detail * 0.62 + gustWave * 0.25) * height;
    localNormal.x -= slopeX * localNormal.y;
    localNormal.z -= slopeZ * localNormal.y;
  }
  let worldPosition = frame.objectModel * instance.model * vec4<f32>(localPosition, 1.0);
  let instanceNormal = mat3x3<f32>(instance.normal0.xyz, instance.normal1.xyz, instance.normal2.xyz);
  let worldNormal = mat3x3<f32>(
    frame.objectNormal[0].xyz,
    frame.objectNormal[1].xyz,
    frame.objectNormal[2].xyz
  ) * instanceNormal * localNormal;
  var output: VertexOutput;
  output.position = frame.viewProjection * worldPosition;
  output.normal = normalize(worldNormal);
  output.color = instance.color;
  output.worldPosition = worldPosition.xyz;
  output.uv = input.uv;
  return output;
}
const PI = 3.141592653589793;
fn fresnelSchlick(cosTheta: f32, f0: vec3<f32>) -> vec3<f32> {
  return f0 + (vec3<f32>(1.0) - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}
@fragment
fn fsMain(input: VertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  ${mapSampleCode}
  ${alphaSampleCode}
  let finalAlpha = baseMapSample.a * alphaMask;
  if (finalAlpha < material.alphaSettings.x) { discard; }
  let base = material.baseColor.rgb * input.color.rgb * baseMapSample.rgb;
  if (material.parameters.z > 0.5) {
    return vec4<f32>(base, material.baseColor.a * finalAlpha);
  }
  var n = normalize(input.normal);
  if (material.parameters.w > 1.5 || (material.parameters.w > 0.5 && !frontFacing)) {
    n = -n;
  }
  let lightDirection = normalize(frame.lightDirectionIntensity.xyz);
  let viewDirection = normalize(frame.cameraPosition.xyz - input.worldPosition);
  let halfDirection = normalize(lightDirection + viewDirection);
  let ndotl = max(dot(n, lightDirection), 0.0);
  let ndotv = max(dot(n, viewDirection), 0.0001);
  let ndoth = max(dot(n, halfDirection), 0.0);
  let vdoth = max(dot(viewDirection, halfDirection), 0.0);
  let roughness = clamp(material.parameters.x, 0.04, 1.0);
  let metalness = clamp(material.parameters.y, 0.0, 1.0);
  let alpha = roughness * roughness;
  let alphaSquared = alpha * alpha;
  let denominator = ndoth * ndoth * (alphaSquared - 1.0) + 1.0;
  let distribution = alphaSquared / max(PI * denominator * denominator, 0.000001);
  let k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
  let geometryV = ndotv / (ndotv * (1.0 - k) + k);
  let geometryL = ndotl / (ndotl * (1.0 - k) + k);
  let f0 = mix(vec3<f32>(0.04), base, metalness);
  let fresnel = fresnelSchlick(vdoth, f0);
  let specular = distribution * geometryV * geometryL * fresnel /
    max(4.0 * ndotv * max(ndotl, 0.0001), 0.0001);
  let diffuseColor = (vec3<f32>(1.0) - fresnel) * base * (1.0 - metalness);
  let diffuse = diffuseColor / PI;
  let directRadiance = frame.lightColor.rgb * frame.lightDirectionIntensity.w;
  var lighting = base * frame.ambientColor.rgb * (1.0 - metalness);
  lighting += (diffuse + specular) * directRadiance * ndotl;

  if (deformation.foliage2.z > 0.5) {
    let thickness = clamp(deformation.foliage1.x, 0.0, 1.0);
    let absorption = vec3<f32>(deformation.foliage1.z, deformation.foliage1.w, deformation.foliage2.x);
    let scatterProfile = exp(-absorption * thickness * 4.0);
    let backFaceNdotL = max(dot(-n, lightDirection), 0.0);
    let wrapped = clamp(
      (backFaceNdotL + deformation.foliage1.y) /
      (1.0 + deformation.foliage1.y), 0.0, 1.0
    );
    let directionalLobe = pow(backFaceNdotL, max(deformation.foliage2.y, 0.25));
    let transmittance = (directionalLobe + wrapped * 0.25) * exp(-thickness * 2.0);
    let transmissionColor = deformation.foliage0.yzw;
    lighting += base * transmissionColor * scatterProfile * directRadiance *
      deformation.foliage0.x * transmittance;
  }
  return vec4<f32>(lighting, material.baseColor.a * finalAlpha);
}
`;
}

/**
 * Native WebGPU vegetation pipeline. It owns GPU buffers and encodes bounded
 * workgroup compaction, source-instance indirection, and indexed indirect draw.
 * The caller owns the WebGPU canvas/context and supplies matching attachments.
 */
export class WebGPUVegetationRenderPath {
  readonly capacity: number;
  private activeInstanceCount: number;
  private readonly boundsBuffer: GPUBufferLike;
  private readonly frustumBuffer: GPUBufferLike;
  private readonly visibleBuffer: GPUBufferLike;
  private readonly indirectBuffer: GPUBufferLike;
  private readonly paramsBuffer: GPUBufferLike;
  private readonly frameBuffer: GPUBufferLike;
  private readonly materialBuffer: GPUBufferLike;
  private readonly deformationBuffer: GPUBufferLike;
  private readonly instanceBuffer: GPUBufferLike;
  private readonly vertexBuffer: GPUBufferLike;
  private readonly indexBuffer: GPUBufferLike;
  private readonly computePipeline: { getBindGroupLayout(index: number): unknown };
  private readonly computeGroup: unknown;
  private readonly renderPipeline: { getBindGroupLayout(index: number): unknown };
  private readonly renderGroup: unknown;
  private readonly indexFormat: 'uint16' | 'uint32';
  private readonly indexCount: number;
  private readonly ownedTextures: GPUTextureLike[] = [];
  private disposed = false;

  constructor(
    private readonly device: GPUDeviceWithEncoder,
    data: WebGPUVegetationBatchData,
    colorFormat: string,
    depthFormat = 'depth24plus',
  ) {
    this.capacity = data.capacity;
    this.activeInstanceCount = data.instanceCount;
    if (!colorFormat.trim() || !depthFormat.trim()) {
      throw new RangeError('Vegetation color and depth formats must be non-empty.');
    }
    if (!Number.isSafeInteger(this.capacity) || this.capacity < 1 || this.capacity > 1_000_000 ||
        !Number.isSafeInteger(this.activeInstanceCount) ||
        this.activeInstanceCount < 0 || this.activeInstanceCount > this.capacity) {
      throw new RangeError('Vegetation GPU instance capacity or active count is invalid.');
    }
    if (data.bounds.length !== this.capacity * 4 ||
        data.instances.length !== this.capacity * INSTANCE_FLOATS) {
      throw new RangeError('Vegetation instance and bounds buffers do not match allocated capacity.');
    }
    if (data.indices.length < 1 || data.vertices.length < 6 || data.vertices.length % 8 !== 0 ||
        data.deformation.length !== 20 || data.material.baseColor.length !== 4 ||
        data.material.mapUvTransform.length !== 8 || data.material.alphaUvTransform.length !== 8) {
      throw new RangeError('Vegetation mesh, material, or deformation data is empty or malformed.');
    }
    if (data.indexFormat !== (data.indices instanceof Uint32Array ? 'uint32' : 'uint16')) {
      throw new RangeError('Vegetation index format does not match the typed index buffer.');
    }
    for (const value of data.vertices) if (!Number.isFinite(value)) throw new RangeError('Vegetation vertex data must be finite.');
    for (const value of data.instances) if (!Number.isFinite(value)) throw new RangeError('Vegetation instance data must be finite.');
    for (const value of data.bounds) if (!Number.isFinite(value)) throw new RangeError('Vegetation bounds must be finite.');
    for (let i = 0; i < data.indices.length; i++) {
      if (data.indices[i] >= data.vertices.length / 8) throw new RangeError('Vegetation indices must reference an existing vertex.');
    }
    for (const value of data.material.baseColor) if (!Number.isFinite(value)) throw new RangeError('Vegetation material color must be finite.');
    for (const value of data.deformation) if (!Number.isFinite(value)) throw new RangeError('Vegetation deformation data must be finite.');
    this.indexFormat = data.indexFormat;
    this.indexCount = data.indices.length;
    const instanceStorageBytes = this.capacity * INSTANCE_FLOATS * 4;
    const boundsStorageBytes = this.capacity * 16;
    const visibleStorageBytes = this.capacity * 4;
    const maxStorageBindingSize = device.limits?.maxStorageBufferBindingSize;
    const maxBufferSize = device.limits?.maxBufferSize;
    if (maxStorageBindingSize !== undefined &&
        Math.max(instanceStorageBytes, boundsStorageBytes, visibleStorageBytes) > maxStorageBindingSize) {
      throw new RangeError('Vegetation instance capacity exceeds this WebGPU device storage-binding limit.');
    }
    if (maxBufferSize !== undefined && Math.max(
      instanceStorageBytes, boundsStorageBytes, visibleStorageBytes,
      data.vertices.byteLength, data.indices.byteLength, 256, 112, 96, 80, 20, 16,
    ) > maxBufferSize) {
      throw new RangeError('Vegetation instance capacity exceeds this WebGPU device buffer-size limit.');
    }

    const allocatedBuffers: GPUBufferLike[] = [];
    const allocateBuffer = (descriptor: { label?: string; size: number; usage: number }): GPUBufferLike => {
      const buffer = device.createBuffer(descriptor);
      allocatedBuffers.push(buffer);
      return buffer;
    };
    try {
    this.boundsBuffer = allocateBuffer({ label: 'AETHER vegetation local bounds', size: this.capacity * 16, usage: BUFFER.STORAGE | BUFFER.COPY_DST });
    this.frustumBuffer = allocateBuffer({ label: 'AETHER vegetation frustum planes', size: 96, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.visibleBuffer = allocateBuffer({ label: 'AETHER compacted visible source IDs', size: this.capacity * 4, usage: BUFFER.STORAGE });
    this.indirectBuffer = allocateBuffer({ label: 'AETHER indexed indirect arguments', size: 20, usage: BUFFER.STORAGE | BUFFER.INDIRECT | BUFFER.COPY_DST });
    this.paramsBuffer = allocateBuffer({ label: 'AETHER vegetation culling parameters', size: 16, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.frameBuffer = allocateBuffer({ label: 'AETHER vegetation frame and lighting constants', size: 256, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.materialBuffer = allocateBuffer({ label: 'AETHER vegetation material constants', size: 112, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.deformationBuffer = allocateBuffer({ label: 'AETHER vegetation wind and foliage constants', size: 80, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.instanceBuffer = allocateBuffer({ label: 'AETHER vegetation instance storage', size: this.capacity * INSTANCE_FLOATS * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST });
    this.vertexBuffer = allocateBuffer({ label: 'AETHER vegetation vertex buffer', size: data.vertices.byteLength, usage: BUFFER.VERTEX | BUFFER.COPY_DST });
    this.indexBuffer = allocateBuffer({ label: 'AETHER vegetation index buffer', size: data.indices.byteLength, usage: BUFFER.INDEX | BUFFER.COPY_DST });

    device.queue.writeBuffer(this.boundsBuffer, 0, data.bounds);
    device.queue.writeBuffer(this.instanceBuffer, 0, data.instances);
    device.queue.writeBuffer(this.vertexBuffer, 0, data.vertices);
    device.queue.writeBuffer(this.indexBuffer, 0, data.indices);
    device.queue.writeBuffer(this.materialBuffer, 0, new Float32Array([
      ...data.material.baseColor,
      data.material.roughness,
      data.material.metalness,
      data.material.unlit ? 1 : 0,
      data.material.doubleSided ? 1 : (data.material.backSided ? 2 : 0),
      data.material.alphaTest,
      data.material.map ? 1 : 0,
      data.material.alphaMap ? 1 : 0,
      0,
      ...data.material.mapUvTransform,
      ...data.material.alphaUvTransform,
    ]));
    device.queue.writeBuffer(this.deformationBuffer, 0, data.deformation);

    const computeModule = device.createShaderModule({ label: 'AETHER vegetation compaction WGSL', code: createComputeWGSL() });
    this.computePipeline = device.createComputePipeline({
      label: 'AETHER vegetation compaction pipeline',
      layout: 'auto',
      compute: { module: computeModule, entryPoint: 'main' },
    });
    this.computeGroup = device.createBindGroup({
      label: 'AETHER vegetation compute bindings',
      layout: this.computePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.boundsBuffer } },
        { binding: 1, resource: { buffer: this.frustumBuffer } },
        { binding: 2, resource: { buffer: this.visibleBuffer } },
        { binding: 3, resource: { buffer: this.indirectBuffer } },
        { binding: 4, resource: { buffer: this.paramsBuffer } },
        { binding: 5, resource: { buffer: this.frameBuffer } },
      ],
    });

    const textureEntries: Array<{ binding: number; resource: unknown }> = [];
    let nextTextureBinding = 5;
    if (data.material.map) {
      const resource = createVegetationTextureResource(device, data.material.map, 'AETHER vegetation base-color map');
      this.ownedTextures.push(resource.texture);
      textureEntries.push({ binding: nextTextureBinding++, resource: resource.texture.createView() });
      textureEntries.push({ binding: nextTextureBinding++, resource: resource.sampler });
    }
    if (data.material.alphaMap) {
      const resource = createVegetationTextureResource(device, data.material.alphaMap, 'AETHER vegetation alpha map');
      this.ownedTextures.push(resource.texture);
      textureEntries.push({ binding: nextTextureBinding++, resource: resource.texture.createView() });
      textureEntries.push({ binding: nextTextureBinding++, resource: resource.sampler });
    }

    const renderModule = device.createShaderModule({
      label: 'AETHER vegetation indirect render WGSL',
      code: createRenderWGSL(data.material),
    });
    this.renderPipeline = device.createRenderPipeline({
      label: 'AETHER compacted vegetation graphics pipeline',
      layout: 'auto',
      vertex: {
        module: renderModule,
        entryPoint: 'vsMain',
        buffers: [{
          arrayStride: 32,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x2' },
          ],
        }],
      },
      fragment: {
        module: renderModule,
        entryPoint: 'fsMain',
        targets: [{ format: colorFormat }],
      },
      primitive: {
        topology: 'triangle-list',
        frontFace: 'ccw',
        cullMode: data.material.doubleSided ? 'none' : (data.material.backSided ? 'front' : 'back'),
      },
      depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'less' },
    });
    this.renderGroup = device.createBindGroup({
      label: 'AETHER vegetation vertex storage bindings',
      layout: this.renderPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.instanceBuffer } },
        { binding: 1, resource: { buffer: this.visibleBuffer } },
        { binding: 2, resource: { buffer: this.frameBuffer } },
        { binding: 3, resource: { buffer: this.materialBuffer } },
        { binding: 4, resource: { buffer: this.deformationBuffer } },
        ...textureEntries,
      ],
    });
    } catch (error) {
      for (const texture of this.ownedTextures) {
        try { texture.destroy(); } catch { /* Preserve the original initialization failure. */ }
      }
      this.ownedTextures.length = 0;
      for (const buffer of allocatedBuffers) {
        try { buffer.destroy(); } catch { /* Preserve the original initialization failure. */ }
      }
      throw error;
    }
  }

  /** Changes only the active draw prefix without re-uploading unchanged instance data. */
  setActiveInstanceCount(activeInstanceCount: number): void {
    this.assertLive();
    if (!Number.isSafeInteger(activeInstanceCount) || activeInstanceCount < 0 || activeInstanceCount > this.capacity) {
      throw new RangeError('Active vegetation instance count must be within capacity.');
    }
    this.activeInstanceCount = activeInstanceCount;
  }

  /** Updates the full fixed-capacity instance storage and the active draw prefix. */
  updateInstances(instances: Float32Array, bounds: Float32Array, activeInstanceCount: number): void {
    this.assertLive();
    if (instances.length !== this.capacity * INSTANCE_FLOATS || bounds.length !== this.capacity * 4) {
      throw new RangeError('Updated vegetation data must match the allocated instance capacity.');
    }
    if (!Number.isSafeInteger(activeInstanceCount) || activeInstanceCount < 0 || activeInstanceCount > this.capacity) {
      throw new RangeError('Active vegetation instance count must be within capacity.');
    }
    for (const value of instances) if (!Number.isFinite(value)) throw new RangeError('Instance data must be finite.');
    for (let i = 0; i < bounds.length; i++) {
      const value = bounds[i];
      if (!Number.isFinite(value) || (i % 4 === 3 && value < 0)) {
        throw new RangeError('Instance bounds must be finite with non-negative radii.');
      }
    }
    this.device.queue.writeBuffer(this.instanceBuffer, 0, instances);
    this.device.queue.writeBuffer(this.boundsBuffer, 0, bounds);
    this.activeInstanceCount = activeInstanceCount;
  }

  /** Encodes visibility compaction and the per-batch frame constants. */
  encodeCompaction(
    encoder: GPUCommandEncoderLike,
    frustumPlanes: Float32Array,
    viewProjection: THREE.Matrix4,
    objectWorldMatrix: THREE.Matrix4,
    instanceCount = this.activeInstanceCount,
    timeSeconds = 0,
    frameSettings?: WebGPUVegetationFrameSettings,
  ): void {
    this.assertLive();
    if (frustumPlanes.length !== 24 || !Array.from(frustumPlanes).every(Number.isFinite)) {
      throw new RangeError('Exactly six finite frustum planes are required.');
    }
    if (!Number.isSafeInteger(instanceCount) || instanceCount < 0 || instanceCount > this.capacity) {
      throw new RangeError('Visible source instance count exceeds GPU capacity.');
    }
    if (instanceCount > this.activeInstanceCount) {
      throw new RangeError('Draw count cannot exceed the number of uploaded active instances.');
    }
    if (!Number.isFinite(timeSeconds) || timeSeconds < 0) {
      throw new RangeError('Vegetation wind time must be a finite non-negative value.');
    }
    this.device.queue.writeBuffer(this.deformationBuffer, 0, new Float32Array([timeSeconds]));
    const viewProjectionElements = viewProjection.elements;
    const objectElements = objectWorldMatrix.elements;
    if (![...viewProjectionElements, ...objectElements].every(Number.isFinite)) {
      throw new RangeError('Frame matrices must contain finite values.');
    }
    if (Math.abs(objectWorldMatrix.determinant()) < 1e-10) {
      throw new RangeError('Vegetation object world transform must be invertible.');
    }
    const objectNormalMatrix = new THREE.Matrix4().copy(objectWorldMatrix).invert().transpose();
    const settings = frameSettings ?? {
      cameraPosition: new THREE.Vector3(0, 0, 0),
      lightDirection: new THREE.Vector3(-0.4, 0.8, 0.3),
      lightColor: new THREE.Color(1, 1, 1),
      lightIntensity: 1,
      ambientColor: new THREE.Color(0.16, 0.18, 0.2),
    };
    const direction = settings.lightDirection.clone();
    if (!Number.isFinite(settings.cameraPosition.x + settings.cameraPosition.y + settings.cameraPosition.z) ||
        !Number.isFinite(settings.lightColor.r + settings.lightColor.g + settings.lightColor.b) ||
        !Number.isFinite(settings.ambientColor.r + settings.ambientColor.g + settings.ambientColor.b) ||
        !Number.isFinite(settings.lightIntensity) || settings.lightIntensity < 0 ||
        !Number.isFinite(direction.x + direction.y + direction.z) || direction.lengthSq() < 1e-10) {
      throw new RangeError('Vegetation camera and lighting settings must be finite and contain a non-zero light direction.');
    }
    direction.normalize();
    const frameData = new Float32Array(64);
    frameData.set(viewProjectionElements, 0);
    frameData.set(objectElements, 16);
    frameData.set(objectNormalMatrix.elements, 32);
    frameData.set([settings.cameraPosition.x, settings.cameraPosition.y, settings.cameraPosition.z, 1], 48);
    frameData.set([direction.x, direction.y, direction.z, settings.lightIntensity], 52);
    frameData.set([settings.lightColor.r, settings.lightColor.g, settings.lightColor.b, 1], 56);
    frameData.set([settings.ambientColor.r, settings.ambientColor.g, settings.ambientColor.b, 1], 60);
    this.device.queue.writeBuffer(this.frameBuffer, 0, frameData);
    this.device.queue.writeBuffer(this.frustumBuffer, 0, frustumPlanes);
    this.device.queue.writeBuffer(this.paramsBuffer, 0, new Uint32Array([instanceCount, this.capacity, 0, 0]));
    this.device.queue.writeBuffer(this.indirectBuffer, 0, new Uint32Array([this.indexCount, 0, 0, 0, 0]));

    const compute = encoder.beginComputePass();
    compute.setPipeline(this.computePipeline);
    compute.setBindGroup(0, this.computeGroup);
    if (instanceCount > 0) compute.dispatchWorkgroups(Math.ceil(instanceCount / WORKGROUP_SIZE));
    compute.end();
  }

  /** Draws this compacted batch into a render pass shared by other batches. */
  draw(render: GPUVegetationRenderPassLike): void {
    this.assertLive();
    render.setPipeline(this.renderPipeline);
    render.setBindGroup(0, this.renderGroup);
    render.setVertexBuffer(0, this.vertexBuffer);
    render.setIndexBuffer(this.indexBuffer, this.indexFormat);
    render.drawIndexedIndirect(this.indirectBuffer, 0);
  }

  /** Convenience path for a single batch; multi-batch systems should share one render pass. */
  encode(
    encoder: GPUCommandEncoderLike,
    frustumPlanes: Float32Array,
    colorView: unknown,
    depthView: unknown,
    viewProjection: THREE.Matrix4,
    objectWorldMatrix: THREE.Matrix4,
    instanceCount = this.activeInstanceCount,
    loadOp: 'load' | 'clear' = 'load',
    timeSeconds = 0,
    frameSettings?: WebGPUVegetationFrameSettings,
  ): void {
    this.encodeCompaction(encoder, frustumPlanes, viewProjection, objectWorldMatrix, instanceCount, timeSeconds, frameSettings);
    const render = encoder.beginRenderPass({
      colorAttachments: [{
        view: colorView,
        loadOp,
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 1,
        depthLoadOp: loadOp,
        depthStoreOp: 'store',
      },
    });
    this.draw(render);
    render.end();
  }

  submit(encoder: GPUCommandEncoderLike): void {
    this.assertLive();
    this.device.queue.submit([encoder.finish()]);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const buffer of [
      this.boundsBuffer, this.frustumBuffer, this.visibleBuffer, this.indirectBuffer,
      this.paramsBuffer, this.frameBuffer, this.materialBuffer, this.deformationBuffer, this.instanceBuffer,
      this.vertexBuffer, this.indexBuffer,
    ]) buffer.destroy();
    for (const texture of this.ownedTextures) texture.destroy();
    this.ownedTextures.length = 0;
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('WebGPU vegetation render path has been disposed.');
  }
}
