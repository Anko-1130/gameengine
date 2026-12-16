import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { TerrainChunkStreamer } from './TerrainChunkStreamer';

const material = new THREE.MeshStandardMaterial();
const baseOptions = {
  chunkSize: 16,
  renderDistance: 24,
  segments: [16, 8, 4],
  lodDistances: [0, 16, 32],
  material,
  heightAt: (x: number, z: number) => Math.sin(x * 0.03) * Math.cos(z * 0.03) * 3,
  maxBuildsPerUpdate: 4,
};

describe('TerrainChunkStreamer', () => {
  it('streams chunks incrementally and keeps a bounded active set', () => {
    const streamer = new TerrainChunkStreamer({ ...baseOptions, maxChunks: 12 });
    const first = streamer.update(new THREE.Vector3(0, 5, 0));
    expect(first.activeChunks).toBe(4);
    expect(first.pendingChunks).toBeGreaterThan(0);
    expect(first.buildsThisUpdate).toBe(4);
    const second = streamer.update(new THREE.Vector3(0, 5, 0));
    expect(second.activeChunks).toBeGreaterThan(first.activeChunks);
    expect(second.activeChunks).toBeLessThanOrEqual(12);
    expect(streamer.root.children.length).toBe(second.activeChunks);
    streamer.dispose();
    expect(streamer.root.children).toHaveLength(0);
  });

  it('builds skirt geometry around each chunk to conceal LOD T-junctions', () => {
    const streamer = new TerrainChunkStreamer({
      ...baseOptions,
      renderDistance: 1,
      maxChunks: 1,
      maxBuildsPerUpdate: 1,
    });
    streamer.update(new THREE.Vector3(8, 0, 8));
    const mesh = streamer.root.children[0] as THREE.Mesh;
    const segments = 16;
    const expectedVertices = (segments + 1) * (segments + 1) + (segments + 1) * 4;
    expect(mesh.geometry.getAttribute('position').count).toBe(expectedVertices);
    expect(mesh.geometry.index?.count).toBe(segments * segments * 6 + segments * 4 * 6);
    const positions = mesh.geometry.getAttribute('position');
    const baseBottom = positions.getY(0);
    const skirtBottom = positions.getY((segments + 1) * (segments + 1));
    expect(skirtBottom).toBeLessThan(baseBottom);
    streamer.dispose();
  });

  it('releases chunks outside the streaming radius and rejects invalid height data', () => {
    const streamer = new TerrainChunkStreamer({ ...baseOptions, maxChunks: 16 });
    streamer.update(new THREE.Vector3(0, 0, 0));
    const previousChunkNames = streamer.root.children.map(child => child.name);
    streamer.update(new THREE.Vector3(1000, 0, 1000));
    expect(streamer.root.children.some(child => previousChunkNames.includes(child.name))).toBe(false);
    streamer.dispose();

    const invalid = new TerrainChunkStreamer({
      ...baseOptions,
      heightAt: () => Number.NaN,
      maxBuildsPerUpdate: 1,
    });
    expect(() => invalid.update(new THREE.Vector3(8, 0, 8))).toThrow(RangeError);
    invalid.dispose();
  });

  it('validates streaming budgets and LOD definitions', () => {
    expect(() => new TerrainChunkStreamer({ ...baseOptions, maxChunks: 0 })).toThrow(RangeError);
    expect(() => new TerrainChunkStreamer({ ...baseOptions, segments: [8, 16, 4] })).toThrow(RangeError);
    expect(() => new TerrainChunkStreamer({ ...baseOptions, lodDistances: [0, 0, 32] })).toThrow(RangeError);
  });
});
