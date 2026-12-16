import * as THREE from 'three';

export interface TerrainChunkStreamerOptions {
  chunkSize: number;
  renderDistance: number;
  segments: number[];
  lodDistances: number[];
  material: THREE.Material;
  heightAt: (worldX: number, worldZ: number) => number;
  maxChunks?: number;
  maxBuildsPerUpdate?: number;
  skirtDepth?: number;
  hysteresis?: number;
  uvScale?: number;
}

export interface TerrainStreamingStats {
  activeChunks: number;
  pendingChunks: number;
  buildsThisUpdate: number;
}

interface ChunkRequest {
  x: number;
  z: number;
  lod: number;
  distanceSquared: number;
}

interface ActiveChunk {
  mesh: THREE.Mesh;
  lod: number;
}

/**
 * Camera-centered terrain chunk streamer.
 *
 * All LODs sample the same world-space height function. Boundary skirts hide
 * T-junction gaps while neighboring chunks use different interior resolutions.
 * The system is deliberately backend-neutral and works with the existing
 * Three.js WebGL2 renderer.
 */
export class TerrainChunkStreamer {
  readonly root = new THREE.Group();
  private readonly active = new Map<string, ActiveChunk>();
  private readonly pending = new Map<string, ChunkRequest>();
  private disposed = false;

  private readonly chunkSize: number;
  private readonly renderDistance: number;
  private readonly segments: number[];
  private readonly lodDistances: number[];
  private readonly material: THREE.Material;
  private readonly heightAt: (x: number, z: number) => number;
  private readonly maxChunks: number;
  private readonly maxBuildsPerUpdate: number;
  private readonly skirtDepth: number;
  private readonly hysteresis: number;
  private readonly uvScale: number;

  constructor(options: TerrainChunkStreamerOptions) {
    this.chunkSize = options.chunkSize;
    this.renderDistance = options.renderDistance;
    this.segments = [...options.segments];
    this.lodDistances = [...options.lodDistances];
    this.material = options.material;
    this.heightAt = options.heightAt;
    this.maxChunks = options.maxChunks ?? 256;
    this.maxBuildsPerUpdate = options.maxBuildsPerUpdate ?? 8;
    this.skirtDepth = options.skirtDepth ?? 12;
    this.hysteresis = options.hysteresis ?? 0.12;
    this.uvScale = options.uvScale ?? 1;

    if (!Number.isFinite(this.chunkSize) || this.chunkSize <= 0 ||
        !Number.isFinite(this.renderDistance) || this.renderDistance <= 0) {
      throw new RangeError('Terrain chunk size and render distance must be positive.');
    }
    if (!this.segments.length || this.segments.length !== this.lodDistances.length ||
        this.segments.some((value, index) => !Number.isInteger(value) || value < 2 || value > 512 ||
          (index > 0 && value >= this.segments[index - 1]))) {
      throw new RangeError('Terrain chunk segments must descend and match the LOD distance count.');
    }
    if (this.lodDistances.some((value, index) => !Number.isFinite(value) || value < 0 ||
        (index === 0 ? value !== 0 : value <= this.lodDistances[index - 1]))) {
      throw new RangeError('Terrain chunk LOD distances must start at zero and strictly increase.');
    }
    if (typeof this.heightAt !== 'function') throw new TypeError('Terrain heightAt must be a function.');
    if (!Number.isInteger(this.maxChunks) || this.maxChunks < 1 || this.maxChunks > 4096 ||
        !Number.isInteger(this.maxBuildsPerUpdate) || this.maxBuildsPerUpdate < 1 ||
        this.maxBuildsPerUpdate > 64) {
      throw new RangeError('Terrain chunk budgets are outside supported ranges.');
    }
    if (!Number.isFinite(this.skirtDepth) || this.skirtDepth <= 0 ||
        !Number.isFinite(this.hysteresis) || this.hysteresis < 0 || this.hysteresis > 0.5 ||
        !Number.isFinite(this.uvScale) || this.uvScale <= 0) {
      throw new RangeError('Terrain skirt, hysteresis, or UV settings are invalid.');
    }
    this.root.name = 'Aether Terrain Chunk Stream';
  }

  get stats(): TerrainStreamingStats {
    return {
      activeChunks: this.active.size,
      pendingChunks: this.pending.size,
      buildsThisUpdate: 0,
    };
  }

  update(cameraPosition: THREE.Vector3): TerrainStreamingStats {
    this.assertActive();
    if (![cameraPosition.x, cameraPosition.y, cameraPosition.z].every(Number.isFinite)) {
      throw new RangeError('Terrain streaming camera position must be finite.');
    }

    const centerX = Math.floor(cameraPosition.x / this.chunkSize);
    const centerZ = Math.floor(cameraPosition.z / this.chunkSize);
    const radius = Math.ceil(this.renderDistance / this.chunkSize) + 1;
    const requests: ChunkRequest[] = [];
    const maxDistanceSquared = this.renderDistance * this.renderDistance +
      this.chunkSize * this.chunkSize * 0.5;

    for (let z = centerZ - radius; z <= centerZ + radius; z++) {
      for (let x = centerX - radius; x <= centerX + radius; x++) {
        const worldX = (x + 0.5) * this.chunkSize;
        const worldZ = (z + 0.5) * this.chunkSize;
        const dx = worldX - cameraPosition.x;
        const dz = worldZ - cameraPosition.z;
        const distanceSquared = dx * dx + dz * dz;
        if (distanceSquared > maxDistanceSquared) continue;
        const key = this.key(x, z);
        const distance = Math.sqrt(distanceSquared);
        const current = this.active.get(key);
        const lod = this.selectLOD(distance, current?.lod);
        requests.push({ x, z, lod, distanceSquared });
      }
    }

    requests.sort((a, b) => a.distanceSquared - b.distanceSquared);
    requests.length = Math.min(requests.length, this.maxChunks);
    const desired = new Set(requests.map(request => this.key(request.x, request.z)));

    for (const [key, chunk] of this.active) {
      if (desired.has(key)) continue;
      this.root.remove(chunk.mesh);
      chunk.mesh.geometry.dispose();
      this.active.delete(key);
    }
    for (const key of this.pending.keys()) {
      if (!desired.has(key)) this.pending.delete(key);
    }
    for (const request of requests) {
      const key = this.key(request.x, request.z);
      const current = this.active.get(key);
      if (!current || current.lod !== request.lod) this.pending.set(key, request);
    }

    const queue = [...this.pending.entries()].sort((a, b) =>
      a[1].distanceSquared - b[1].distanceSquared);
    let buildsThisUpdate = 0;
    for (const [key, request] of queue) {
      if (buildsThisUpdate >= this.maxBuildsPerUpdate) break;
      const next = this.buildChunk(request);
      const previous = this.active.get(key);
      if (previous) {
        this.root.remove(previous.mesh);
        previous.mesh.geometry.dispose();
      }
      this.root.add(next.mesh);
      this.active.set(key, next);
      this.pending.delete(key);
      buildsThisUpdate++;
    }

    return {
      activeChunks: this.active.size,
      pendingChunks: this.pending.size,
      buildsThisUpdate,
    };
  }

  getChunkLOD(chunkX: number, chunkZ: number): number | null {
    return this.active.get(this.key(chunkX, chunkZ))?.lod ?? null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const chunk of this.active.values()) chunk.mesh.geometry.dispose();
    this.active.clear();
    this.pending.clear();
    this.root.clear();
  }

  private selectLOD(distance: number, previousLOD?: number): number {
    let target = 0;
    for (let level = 1; level < this.lodDistances.length; level++) {
      if (distance >= this.lodDistances[level]) target = level;
    }
    if (previousLOD === undefined || target === previousLOD) return target;
    if (target > previousLOD) {
      const threshold = this.lodDistances[target] * (1 + this.hysteresis);
      return distance < threshold ? previousLOD : target;
    }
    const threshold = this.lodDistances[previousLOD] * (1 - this.hysteresis);
    return distance > threshold ? previousLOD : target;
  }

  private buildChunk(request: ChunkRequest): ActiveChunk {
    const segments = this.segments[request.lod];
    const row = segments + 1;
    const baseVertexCount = row * row;
    const skirtVertexCount = row * 4;
    const positions = new Float32Array((baseVertexCount + skirtVertexCount) * 3);
    const normals = new Float32Array((baseVertexCount + skirtVertexCount) * 3);
    const uvs = new Float32Array((baseVertexCount + skirtVertexCount) * 2);
    const regularIndexCount = segments * segments * 6;
    const skirtIndexCount = segments * 4 * 6;
    const indices = new Uint32Array(regularIndexCount + skirtIndexCount);
    const originX = request.x * this.chunkSize;
    const originZ = request.z * this.chunkSize;
    const step = this.chunkSize / segments;
    const sampleStep = Math.max(0.01, step * 0.5);

    for (let z = 0; z <= segments; z++) {
      for (let x = 0; x <= segments; x++) {
        const localX = x * step;
        const localZ = z * step;
        const worldX = originX + localX;
        const worldZ = originZ + localZ;
        const height = this.heightAt(worldX, worldZ);
        const left = this.heightAt(worldX - sampleStep, worldZ);
        const right = this.heightAt(worldX + sampleStep, worldZ);
        const back = this.heightAt(worldX, worldZ - sampleStep);
        const front = this.heightAt(worldX, worldZ + sampleStep);
        if (![height, left, right, back, front].every(Number.isFinite)) {
          throw new RangeError('Terrain chunk height source returned a non-finite value.');
        }
        const vertex = z * row + x;
        positions.set([localX, height, localZ], vertex * 3);
        const normal = new THREE.Vector3(left - right, 2 * sampleStep, back - front).normalize();
        normals.set([normal.x, normal.y, normal.z], vertex * 3);
        uvs.set([x / segments * this.uvScale, z / segments * this.uvScale], vertex * 2);
      }
    }

    let indexOffset = 0;
    for (let z = 0; z < segments; z++) {
      for (let x = 0; x < segments; x++) {
        const a = z * row + x;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        indices.set([a, c, b, b, c, d], indexOffset);
        indexOffset += 6;
      }
    }

    const edges: number[][] = [
      Array.from({ length: row }, (_, index) => index),
      Array.from({ length: row }, (_, index) => segments * row + index),
      Array.from({ length: row }, (_, index) => index * row),
      Array.from({ length: row }, (_, index) => index * row + segments),
    ];
    let skirtVertex = baseVertexCount;
    for (const edge of edges) {
      const start = skirtVertex;
      for (const topIndex of edge) {
        const offset = topIndex * 3;
        const vertex = skirtVertex++;
        positions.set([
          positions[offset],
          positions[offset + 1] - this.skirtDepth,
          positions[offset + 2],
        ], vertex * 3);
        normals.set([
          normals[offset], normals[offset + 1], normals[offset + 2],
        ], vertex * 3);
        uvs.set([
          uvs[topIndex * 2], uvs[topIndex * 2 + 1],
        ], vertex * 2);
      }
      for (let edgeIndex = 0; edgeIndex < segments; edgeIndex++) {
        const topA = edge[edgeIndex];
        const topB = edge[edgeIndex + 1];
        const bottomA = start + edgeIndex;
        const bottomB = start + edgeIndex + 1;
        indices.set([topA, bottomA, topB, topB, bottomA, bottomB], indexOffset);
        indexOffset += 6;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.name = `Terrain Chunk ${request.x},${request.z} LOD ${request.lod}`;
    mesh.position.set(originX, 0, originZ);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = true;
    return { mesh, lod: request.lod };
  }

  private key(x: number, z: number): string {
    return `${x},${z}`;
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('Terrain chunk streamer has been disposed.');
  }
}
