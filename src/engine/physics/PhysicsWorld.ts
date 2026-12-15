import RAPIER, { type Collider, type ColliderDesc, type RigidBody } from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { Transform } from '../components/Transform';

export type PhysicsShape =
  | { type: 'cuboid'; halfExtents: THREE.Vector3 }
  | { type: 'ball'; radius: number }
  | { type: 'capsule'; halfHeight: number; radius: number };

export interface PhysicsBodyOptions {
  type?: 'dynamic' | 'fixed' | 'kinematic';
  shape?: PhysicsShape;
  density?: number;
  friction?: number;
  restitution?: number;
  linearDamping?: number;
  angularDamping?: number;
  ccd?: boolean;
}

export interface PhysicsBodyBinding {
  body: RigidBody;
  collider: Collider;
  transform: Transform;
}

export class PhysicsWorld {
  private readonly bindings = new Map<number, PhysicsBodyBinding>();

  private constructor(readonly world: RAPIER.World) {}

  static async create(gravity = new THREE.Vector3(0, -9.81, 0)): Promise<PhysicsWorld> {
    await RAPIER.init();
    return new PhysicsWorld(new RAPIER.World({ x: gravity.x, y: gravity.y, z: gravity.z }));
  }

  createBody(transform: Transform, options: PhysicsBodyOptions = {}): PhysicsBodyBinding {
    const bodyType = options.type ?? 'dynamic';
    const descriptor = bodyType === 'fixed'
      ? RAPIER.RigidBodyDesc.fixed()
      : bodyType === 'kinematic'
        ? RAPIER.RigidBodyDesc.kinematicPositionBased()
        : RAPIER.RigidBodyDesc.dynamic();
    const p = transform.position;
    const q = transform.quaternion;
    descriptor.setTranslation(p.x, p.y, p.z);
    descriptor.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
    descriptor.setLinearDamping(options.linearDamping ?? 0.08);
    descriptor.setAngularDamping(options.angularDamping ?? 0.12);
    descriptor.setCcdEnabled(options.ccd ?? false);
    const body = this.world.createRigidBody(descriptor);

    const shape = options.shape ?? { type: 'cuboid', halfExtents: new THREE.Vector3(0.5, 0.5, 0.5) };
    let colliderDescriptor: ColliderDesc;
    if (shape.type === 'ball') colliderDescriptor = RAPIER.ColliderDesc.ball(shape.radius);
    else if (shape.type === 'capsule') colliderDescriptor = RAPIER.ColliderDesc.capsule(shape.halfHeight, shape.radius);
    else colliderDescriptor = RAPIER.ColliderDesc.cuboid(shape.halfExtents.x, shape.halfExtents.y, shape.halfExtents.z);

    colliderDescriptor
      .setDensity(options.density ?? 1)
      .setFriction(options.friction ?? 0.72)
      .setRestitution(options.restitution ?? 0.05);
    const collider = this.world.createCollider(colliderDescriptor, body);
    const binding = { body, collider, transform };
    this.bindings.set(body.handle, binding);
    return binding;
  }

  removeBody(binding: PhysicsBodyBinding): void {
    const handle = binding.body.handle;
    this.world.removeRigidBody(binding.body);
    this.bindings.delete(handle);
  }

  step(deltaSeconds: number): void {
    this.world.timestep = Math.min(Math.max(deltaSeconds, 1 / 240), 1 / 20);
    this.world.step();
    for (const binding of this.bindings.values()) {
      const position = binding.body.translation();
      const rotation = binding.body.rotation();
      binding.transform.position.set(position.x, position.y, position.z);
      binding.transform.rotation.setFromQuaternion(new THREE.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w));
    }
  }

  dispose(): void {
    this.bindings.clear();
    this.world.free();
  }
}
