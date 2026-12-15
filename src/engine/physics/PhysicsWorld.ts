import { Vector3 } from 'three';
export interface RigidBody { position: Vector3; velocity: Vector3; inverseMass: number; }
export class PhysicsWorld {
  gravity = new Vector3(0,-9.81,0);
  readonly bodies: RigidBody[] = [];
  addBody(body: RigidBody): void { this.bodies.push(body); }
  step(dt: number): void { for (const body of this.bodies) { if (body.inverseMass<=0) continue; body.velocity.addScaledVector(this.gravity,dt); body.position.addScaledVector(body.velocity,dt); } }
}
