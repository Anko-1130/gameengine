import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AnimatorComponent } from '../components/AnimatorComponent';
import { AnimationGraphComponent } from '../components/AnimationGraphComponent';
import { MotionMatchingDatabase } from '../components/MotionMatching';
import { TerrainComponent } from '../components/TerrainComponent';
import { TwoBoneIKSolver } from '../components/TwoBoneIK';
import { VegetationScatter } from '../components/VegetationScatter';
import { FrameProfiler } from './FrameProfiler';

describe('TerrainComponent', () => {
  it('builds multiple LOD meshes from a shared height function', () => {
    const terrain = new TerrainComponent({
      sizeX: 100,
      sizeZ: 80,
      segments: [32, 16, 8],
      lodDistances: [0, 40, 100],
      heightAt: (x, z) => Math.sin(x * 0.05) * Math.cos(z * 0.04) * 5,
      material: new THREE.MeshStandardMaterial(),
    });

    expect(terrain.createObject().levels).toHaveLength(3);
    expect(terrain.geometries[0].getAttribute('position').count).toBe(33 * 33);
    expect(terrain.geometries[2].getAttribute('position').count).toBe(9 * 9);
    const sample = terrain.sample(5, 6);
    expect(Number.isFinite(sample.height)).toBe(true);
    expect(sample.normal.length()).toBeCloseTo(1);
    terrain.dispose();
  });

  it('rejects unordered LOD settings and non-finite height samples', () => {
    const material = new THREE.MeshStandardMaterial();
    expect(() => new TerrainComponent({ sizeX: 10, sizeZ: 10, segments: [8, 16], lodDistances: [0, 20], material })).toThrow(RangeError);
    expect(() => new TerrainComponent({ sizeX: 10, sizeZ: 10, segments: [8], lodDistances: [0], material, heightAt: () => Number.NaN })).toThrow(RangeError);
  });
});

describe('VegetationScatter', () => {
  it('produces deterministic placement for a fixed seed', () => {
    const geometry = new THREE.ConeGeometry(0.2, 1, 5);
    const material = new THREE.MeshStandardMaterial();
    const options = { count: 100, areaX: 50, areaZ: 50, seed: 1234, heightAt: (x: number, z: number) => x * 0.01 + z * 0.02 };
    const a = VegetationScatter.create(geometry, material, options);
    const b = VegetationScatter.create(geometry, material, options);
    const ma = new THREE.Matrix4();
    const mb = new THREE.Matrix4();

    expect(a.mesh.count).toBe(100);
    expect(b.mesh.count).toBe(100);
    for (let i = 0; i < 100; i++) {
      a.mesh.getMatrixAt(i, ma);
      b.mesh.getMatrixAt(i, mb);
      expect(ma.elements).toEqual(mb.elements);
    }
  });

  it('supports deterministic density masks and rejects invalid density values', () => {
    const geometry = new THREE.ConeGeometry(0.2, 1, 5);
    const material = new THREE.MeshStandardMaterial();
    const empty = VegetationScatter.create(geometry, material, {
      count: 20, areaX: 10, areaZ: 10, heightAt: () => 0, densityAt: () => 0,
    });
    expect(empty.mesh.count).toBe(0);
    expect(() => VegetationScatter.create(geometry, material, {
      count: 2, areaX: 2, areaZ: 2, heightAt: () => 0, densityAt: () => 1.5,
    })).toThrow(RangeError);
  });

  it('creates an isolated wind material and injects vertex deformation', () => {
    const geometry = new THREE.ConeGeometry(0.2, 1, 5);
    const sourceMaterial = new THREE.MeshStandardMaterial();
    const batch = VegetationScatter.create(geometry, sourceMaterial, {
      count: 8, areaX: 4, areaZ: 4, heightAt: () => 0,
      wind: { amplitude: 0.2, frequency: 0.1, speed: 1.2 },
    });
    const windMaterial = batch.mesh.material as THREE.Material;
    expect(windMaterial).not.toBe(sourceMaterial);
    const shader = {
      uniforms: {},
      vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
      fragmentShader: '',
    } as unknown as Parameters<THREE.Material['onBeforeCompile']>[0];
    windMaterial.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    expect(shader.vertexShader).toContain('aetherWindTime');
    expect(shader.vertexShader).toContain('transformed.x +=');
    expect(shader.uniforms).toHaveProperty('aetherWindAmplitude');
    const shadowMaterial = batch.mesh.customDepthMaterial as THREE.MeshDepthMaterial;
    expect(shadowMaterial).toBeInstanceOf(THREE.MeshDepthMaterial);
    const shadowShader = {
      uniforms: {},
      vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
      fragmentShader: '',
    } as unknown as Parameters<THREE.Material['onBeforeCompile']>[0];
    shadowMaterial.onBeforeCompile(shadowShader, {} as THREE.WebGLRenderer);
    expect(shadowShader.vertexShader).toContain('aetherWindTime');
    expect(shadowShader.vertexShader).toContain('transformed.z +=');
    expect(batch.mesh.geometry).not.toBe(geometry);
    expect(batch.mesh.geometry.boundingBox?.max.x).toBeGreaterThan(0);
    batch.dispose();
  });

  it('filters steep surfaces and reports accepted count', () => {
    const batch = VegetationScatter.create(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), {
      count: 10, areaX: 10, areaZ: 10, heightAt: () => 0,
      normalAt: () => new THREE.Vector3(1, 0, 0), minUpDot: 0.8,
    });
    expect(batch.mesh.count).toBe(0);
  });
});

describe('AnimationGraphComponent', () => {
  it('transitions deterministically and consumes trigger parameters', () => {
    const root = new THREE.Group();
    const idle = new THREE.AnimationClip('Idle', 1, []);
    const run = new THREE.AnimationClip('Run', 1, []);
    const animator = new AnimatorComponent(root, [idle, run]);
    const graph = new AnimationGraphComponent(
      animator,
      [{ name: 'idle', clip: 'Idle' }, { name: 'run', clip: 'Run' }],
      [{ from: 'idle', to: 'run', fadeSeconds: 0, conditions: [{ parameter: 'run', mode: 'trigger' }] }],
      'idle',
    );
    graph.setTrigger('run');
    graph.update(1 / 60);
    expect(graph.currentState).toBe('run');
    expect(graph.parameters.get('run')).toBe(false);
    animator.dispose();
  });

  it('rejects unknown clip references', () => {
    const animator = new AnimatorComponent(new THREE.Group(), []);
    expect(() => new AnimationGraphComponent(animator, [{ name: 'idle', clip: 'Missing' }], [], 'idle')).toThrow();
    animator.dispose();
  });
});

describe('TwoBoneIKSolver', () => {
  it('preserves the rig when weight is zero and solves a reachable target', () => {
    const root = new THREE.Bone();
    const middle = new THREE.Bone();
    const end = new THREE.Bone();
    root.add(middle);
    middle.position.x = 1;
    middle.add(end);
    end.position.x = 1;
    root.updateWorldMatrix(true, true);
    const target = new THREE.Object3D();
    target.position.set(1, 1, 0);
    const pole = new THREE.Object3D();
    pole.position.set(0, 0, 1);
    const solver = new TwoBoneIKSolver();

    const initial = root.quaternion.clone();
    expect(solver.solve({ root, middle, end, target, pole, weight: 0 })).toBe(true);
    expect(root.quaternion.equals(initial)).toBe(true);
    expect(solver.solve({ root, middle, end, target, pole })).toBe(true);
  });
});

describe('MotionMatchingDatabase', () => {
  it('returns nearest poses using weighted feature distance', () => {
    const database = new MotionMatchingDatabase([
      { clip: 'Idle', timeSeconds: 0, features: [0, 0] },
      { clip: 'Walk', timeSeconds: 0.5, features: [1, 0] },
      { clip: 'Run', timeSeconds: 0.25, features: [1, 1] },
    ]);
    const result = database.query([0.9, 0.1], { weights: [2, 1], maxResults: 2 });
    expect(result[0].pose.clip).toBe('Walk');
    expect(result[1].pose.clip).toBe('Run');
  });

  it('rejects mismatched feature dimensions', () => {
    expect(() => new MotionMatchingDatabase([
      { clip: 'Walk', timeSeconds: 0, features: [0, 1] },
      { clip: 'Run', timeSeconds: 0, features: [1] },
    ])).toThrow(RangeError);
  });
});

describe('FrameProfiler', () => {
  it('calculates rolling percentiles and overwrites oldest samples', () => {
    const profiler = new FrameProfiler(3);
    profiler.record({ cpuFrameMs: 10, drawCalls: 1, triangles: 100, geometries: 1, textures: 1 });
    profiler.record({ cpuFrameMs: 20, gpuFrameMs: 8, drawCalls: 2, triangles: 200, geometries: 2, textures: 1 });
    profiler.record({ cpuFrameMs: 30, gpuFrameMs: 12, drawCalls: 3, triangles: 300, geometries: 3, textures: 2 });
    profiler.record({ cpuFrameMs: 40, drawCalls: 4, triangles: 400, geometries: 4, textures: 2 });
    const snapshot = profiler.snapshot();
    expect(snapshot.frameCount).toBe(3);
    expect(snapshot.cpuFrameMs.average).toBe(30);
    expect(snapshot.cpuFrameMs.p95).toBe(40);
    expect(snapshot.gpuFrameMs?.average).toBe(10);
    expect(snapshot.averageDrawCalls).toBe(3);
  });
});
