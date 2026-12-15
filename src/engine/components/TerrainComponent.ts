import * as THREE from 'three';

export interface TerrainOptions {
  sizeX: number;
  sizeZ: number;
  /** Cell counts, ordered from highest to lowest detail. */
  segments: number[];
  /** LOD switch distances in world units, one per segment level. */
  lodDistances: number[];
  heightAt?: (x: number, z: number) => number;
  material: THREE.Material;
  uvScaleX?: number;
  uvScaleZ?: number;
  hysteresis?: number;
}

export interface TerrainSample {
  height: number;
  normal: THREE.Vector3;
}

/**
 * Height-field terrain represented by a THREE.LOD hierarchy. Vertices use
 * world-consistent sampling and analytic finite-difference normals so adjacent
 * chunks can share a height source without relying on per-patch normal seams.
 */
export class TerrainComponent {
  readonly lod = new THREE.LOD();
  readonly geometries: THREE.BufferGeometry[] = [];
  readonly meshes: THREE.Mesh[] = [];
  readonly sizeX: number;
  readonly sizeZ: number;
  private readonly heightAt: (x: number, z: number) => number;

  constructor(options: TerrainOptions) {
    this.sizeX = options.sizeX;
    this.sizeZ = options.sizeZ;
    this.heightAt = options.heightAt ?? (() => 0);

    if (!Number.isFinite(options.sizeX) || options.sizeX <= 0) throw new RangeError('Terrain sizeX must be positive.');
    if (!Number.isFinite(options.sizeZ) || options.sizeZ <= 0) throw new RangeError('Terrain sizeZ must be positive.');
    if (!options.segments.length || options.segments.length !== options.lodDistances.length) {
      throw new RangeError('Terrain segments and LOD distances must have the same non-zero length.');
    }
    if (options.segments.some((value, i) => !Number.isInteger(value) || value < 2 || value > 512 ||
      (i > 0 && value >= options.segments[i - 1]))) {
      throw new RangeError('Terrain segment counts must descend from 512 to 2.');
    }
    if (options.lodDistances.some((value, i) => !Number.isFinite(value) || value < 0 ||
      (i === 0 ? value !== 0 : value <= options.lodDistances[i - 1]))) {
      throw new RangeError('Terrain LOD distances must start at zero and strictly increase.');
    }
    if (!Number.isFinite(options.hysteresis ?? 0.08) || (options.hysteresis ?? 0.08) < 0) {
      throw new RangeError('Terrain LOD hysteresis must be non-negative.');
    }

    const uvScaleX = options.uvScaleX ?? 1;
    const uvScaleZ = options.uvScaleZ ?? 1;
    for (let i = 0; i < options.segments.length; i++) {
      const geometry = this.buildGeometry(options.segments[i], uvScaleX, uvScaleZ);
      const mesh = new THREE.Mesh(geometry, options.material);
      mesh.name = 'Terrain LOD ' + i;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      this.geometries.push(geometry);
      this.meshes.push(mesh);
      this.lod.addLevel(mesh, options.lodDistances[i], options.hysteresis ?? 0.08);
    }
    this.lod.autoUpdate = true;
  }

  sample(x: number, z: number): TerrainSample {
    const epsilon = Math.max(0.01, Math.min(this.sizeX, this.sizeZ) / 4096);
    const height = this.heightAt(x, z);
    const left = this.heightAt(x - epsilon, z);
    const right = this.heightAt(x + epsilon, z);
    const back = this.heightAt(x, z - epsilon);
    const front = this.heightAt(x, z + epsilon);
    if (![height, left, right, back, front].every(Number.isFinite)) {
      throw new RangeError('Terrain height source returned a non-finite value.');
    }

    const normal = new THREE.Vector3(
      left - right,
      2 * epsilon,
      back - front,
    ).normalize();
    return { height, normal };
  }

  createObject(): THREE.LOD {
    return this.lod;
  }

  dispose(): void {
    for (const geometry of this.geometries) geometry.dispose();
    this.geometries.length = 0;
    this.meshes.length = 0;
  }

  private buildGeometry(segments: number, uvScaleX: number, uvScaleZ: number): THREE.BufferGeometry {
    const vertexCount = (segments + 1) * (segments + 1);
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const indices = new Uint32Array(segments * segments * 6);
    const dx = this.sizeX / segments;
    const dz = this.sizeZ / segments;
    let vertex = 0;

    for (let zIndex = 0; zIndex <= segments; zIndex++) {
      const z = (zIndex / segments - 0.5) * this.sizeZ;
      for (let xIndex = 0; xIndex <= segments; xIndex++) {
        const x = (xIndex / segments - 0.5) * this.sizeX;
        const height = this.heightAt(x, z);
        if (!Number.isFinite(height)) throw new RangeError('Terrain height source returned a non-finite value.');

        const sampleX = Math.max(0.01, Math.min(dx, dz) * 0.5);
        const hLeft = this.heightAt(x - sampleX, z);
        const hRight = this.heightAt(x + sampleX, z);
        const hBack = this.heightAt(x, z - sampleX);
        const hFront = this.heightAt(x, z + sampleX);
        if (![hLeft, hRight, hBack, hFront].every(Number.isFinite)) {
          throw new RangeError('Terrain height source returned a non-finite value.');
        }

        positions[vertex * 3] = x;
        positions[vertex * 3 + 1] = height;
        positions[vertex * 3 + 2] = z;
        const normal = new THREE.Vector3(hLeft - hRight, 2 * sampleX, hBack - hFront).normalize();
        normals[vertex * 3] = normal.x;
        normals[vertex * 3 + 1] = normal.y;
        normals[vertex * 3 + 2] = normal.z;
        uvs[vertex * 2] = xIndex / segments * uvScaleX;
        uvs[vertex * 2 + 1] = zIndex / segments * uvScaleZ;
        vertex++;
      }
    }

    let index = 0;
    const row = segments + 1;
    for (let z = 0; z < segments; z++) {
      for (let x = 0; x < segments; x++) {
        const a = z * row + x;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        indices[index++] = a;
        indices[index++] = c;
        indices[index++] = b;
        indices[index++] = b;
        indices[index++] = c;
        indices[index++] = d;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }
}
