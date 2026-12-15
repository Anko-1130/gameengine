import * as THREE from 'three';

export interface TwoBoneIKOptions {
  root: THREE.Bone;
  middle: THREE.Bone;
  end: THREE.Bone;
  target: THREE.Object3D;
  pole: THREE.Object3D;
  weight?: number;
}

/** Stable law-of-cosines two-bone IK solver in world space. */
export class TwoBoneIKSolver {
  private readonly rootPosition = new THREE.Vector3();
  private readonly middlePosition = new THREE.Vector3();
  private readonly endPosition = new THREE.Vector3();
  private readonly targetPosition = new THREE.Vector3();
  private readonly polePosition = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly poleDirection = new THREE.Vector3();
  private readonly currentDirection = new THREE.Vector3();
  private readonly desiredDirection = new THREE.Vector3();
  private readonly desiredMiddle = new THREE.Vector3();
  private readonly rootWorldQuaternion = new THREE.Quaternion();
  private readonly middleWorldQuaternion = new THREE.Quaternion();
  private readonly parentWorldQuaternion = new THREE.Quaternion();
  private readonly deltaQuaternion = new THREE.Quaternion();
  private readonly desiredQuaternion = new THREE.Quaternion();

  solve(options: TwoBoneIKOptions): boolean {
    const weight = options.weight ?? 1;
    if (!Number.isFinite(weight) || weight < 0 || weight > 1) {
      throw new RangeError('IK weight must be in [0, 1].');
    }
    if (weight === 0) return true;

    const { root, middle, end, target, pole } = options;
    root.updateWorldMatrix(true, true);
    root.getWorldPosition(this.rootPosition);
    middle.getWorldPosition(this.middlePosition);
    end.getWorldPosition(this.endPosition);
    target.getWorldPosition(this.targetPosition);
    pole.getWorldPosition(this.polePosition);

    const upperLength = this.rootPosition.distanceTo(this.middlePosition);
    const lowerLength = this.middlePosition.distanceTo(this.endPosition);
    if (upperLength <= 1e-6 || lowerLength <= 1e-6) return false;

    this.direction.subVectors(this.targetPosition, this.rootPosition);
    const targetDistance = this.direction.length();
    if (targetDistance <= 1e-6) return false;
    this.direction.multiplyScalar(1 / targetDistance);

    this.poleDirection.subVectors(this.polePosition, this.rootPosition);
    this.poleDirection.addScaledVector(this.direction, -this.poleDirection.dot(this.direction));
    if (this.poleDirection.lengthSq() <= 1e-8) {
      this.poleDirection.set(0, 1, 0);
      this.poleDirection.addScaledVector(this.direction, -this.poleDirection.dot(this.direction));
      if (this.poleDirection.lengthSq() <= 1e-8) this.poleDirection.set(0, 0, 1);
    }
    this.poleDirection.normalize();

    const distance = THREE.MathUtils.clamp(
      targetDistance,
      Math.abs(upperLength - lowerLength) + 1e-5,
      upperLength + lowerLength - 1e-5,
    );
    const along = (upperLength * upperLength - lowerLength * lowerLength + distance * distance) / (2 * distance);
    const perpendicular = Math.sqrt(Math.max(0, upperLength * upperLength - along * along));
    this.desiredMiddle.copy(this.rootPosition)
      .addScaledVector(this.direction, along)
      .addScaledVector(this.poleDirection, perpendicular);

    this.currentDirection.subVectors(this.middlePosition, this.rootPosition).normalize();
    this.desiredDirection.subVectors(this.desiredMiddle, this.rootPosition).normalize();
    this.deltaQuaternion.setFromUnitVectors(this.currentDirection, this.desiredDirection);
    root.getWorldQuaternion(this.rootWorldQuaternion);
    this.desiredQuaternion.copy(this.deltaQuaternion).multiply(this.rootWorldQuaternion);
    this.applyWorldQuaternion(root, this.rootWorldQuaternion, this.desiredQuaternion, weight);

    root.updateWorldMatrix(true, true);
    middle.getWorldPosition(this.middlePosition);
    end.getWorldPosition(this.endPosition);
    this.currentDirection.subVectors(this.endPosition, this.middlePosition).normalize();
    this.desiredDirection.subVectors(this.targetPosition, this.middlePosition).normalize();
    if (this.currentDirection.lengthSq() <= 1e-8 || this.desiredDirection.lengthSq() <= 1e-8) return false;

    this.deltaQuaternion.setFromUnitVectors(this.currentDirection, this.desiredDirection);
    middle.getWorldQuaternion(this.middleWorldQuaternion);
    this.desiredQuaternion.copy(this.deltaQuaternion).multiply(this.middleWorldQuaternion);
    this.applyWorldQuaternion(middle, this.middleWorldQuaternion, this.desiredQuaternion, weight);
    return true;
  }

  private applyWorldQuaternion(
    bone: THREE.Bone,
    currentWorld: THREE.Quaternion,
    desiredWorld: THREE.Quaternion,
    weight: number,
  ): void {
    const blendedWorld = currentWorld.clone().slerp(desiredWorld, weight);
    if (bone.parent) {
      bone.parent.getWorldQuaternion(this.parentWorldQuaternion);
      bone.quaternion.copy(this.parentWorldQuaternion.invert().multiply(blendedWorld));
    } else {
      bone.quaternion.copy(blendedWorld);
    }
    bone.updateWorldMatrix(true, true);
  }
}

export class TwoBoneIKComponent {
  private readonly solver = new TwoBoneIKSolver();

  constructor(readonly options: TwoBoneIKOptions) {}

  update(): void {
    this.solver.solve(this.options);
  }
}
