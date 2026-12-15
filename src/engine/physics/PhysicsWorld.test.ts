import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PhysicsWorld } from './PhysicsWorld';
import { Transform } from '../components/Transform';

describe('PhysicsWorld (Rapier 3D)', () => {
  it('integrates gravity for a dynamic body and syncs its transform', async () => {
    const world = await PhysicsWorld.create();
    const transform = new Transform();
    transform.position.set(0, 5, 0);
    world.createBody(transform, { shape: { type: 'ball', radius: 0.5 } });
    for (let i = 0; i < 60; i++) world.step(1 / 60);
    expect(transform.position.y).toBeLessThan(5);
    world.dispose();
  });

  it('keeps a fixed body at its initial transform', async () => {
    const world = await PhysicsWorld.create();
    const transform = new Transform();
    transform.position.set(0, 2, 0);
    world.createBody(transform, {
      type: 'fixed',
      shape: { type: 'cuboid', halfExtents: new THREE.Vector3(1, 1, 1) },
    });
    world.step(1 / 60);
    expect(transform.position.y).toBe(2);
    world.dispose();
  });
});
