import { AnimatorComponent } from './AnimatorComponent';

export interface MotionMatchingPose {
  clip: string;
  timeSeconds: number;
  /** Caller-defined feature vector: pose, velocity and trajectory samples. */
  features: ArrayLike<number>;
}

export interface MotionMatchResult {
  pose: MotionMatchingPose;
  index: number;
  distance: number;
}

export interface MotionMatchingQueryOptions {
  weights?: ArrayLike<number>;
  maxResults?: number;
}

/**
 * Deterministic weighted pose search. The database is stored in a contiguous
 * Float32Array to reduce per-candidate allocations; callers can partition
 * large databases by locomotion mode before querying.
 */
export class MotionMatchingDatabase {
  readonly featureCount: number;
  readonly poses: readonly MotionMatchingPose[];
  private readonly featureData: Float32Array;

  constructor(poses: MotionMatchingPose[]) {
    if (!poses.length) throw new Error('Motion matching database must contain at least one pose.');
    this.featureCount = poses[0].features.length;
    if (this.featureCount < 1) throw new RangeError('Motion matching features must not be empty.');

    for (const pose of poses) {
      if (!pose.clip || !Number.isFinite(pose.timeSeconds) || pose.timeSeconds < 0) {
        throw new Error('Every motion pose requires a clip and a non-negative finite time.');
      }
      if (pose.features.length !== this.featureCount) throw new RangeError('Motion pose feature dimensions must match.');
    }

    this.poses = poses.map(pose => ({
      clip: pose.clip,
      timeSeconds: pose.timeSeconds,
      features: Float32Array.from(pose.features),
    }));
    this.featureData = new Float32Array(this.poses.length * this.featureCount);
    this.poses.forEach((pose, index) => {
      for (let feature = 0; feature < this.featureCount; feature++) {
        const value = pose.features[feature];
        if (!Number.isFinite(value)) throw new RangeError('Motion pose features must be finite.');
        this.featureData[index * this.featureCount + feature] = value;
      }
    });
  }

  distanceFor(features: ArrayLike<number>, poseIndex: number, weights?: ArrayLike<number>): number {
    if (features.length !== this.featureCount) throw new RangeError('Query feature dimensions do not match the database.');
    if (!Number.isInteger(poseIndex) || poseIndex < 0 || poseIndex >= this.poses.length) {
      throw new RangeError('Motion pose index is out of range.');
    }
    if (weights && weights.length !== this.featureCount) throw new RangeError('Motion feature weights have an invalid dimension.');
    let distance = 0;
    const offset = poseIndex * this.featureCount;
    for (let feature = 0; feature < this.featureCount; feature++) {
      const queryValue = features[feature];
      const weight = weights?.[feature] ?? 1;
      if (!Number.isFinite(queryValue) || !Number.isFinite(weight) || weight < 0) {
        throw new RangeError('Motion query features and weights must be finite; weights must be non-negative.');
      }
      const delta = queryValue - this.featureData[offset + feature];
      distance += delta * delta * weight;
    }
    return distance;
  }

  query(features: ArrayLike<number>, options: MotionMatchingQueryOptions = {}): MotionMatchResult[] {
    if (features.length !== this.featureCount) throw new RangeError('Query feature dimensions do not match the database.');
    const weights = options.weights;
    if (weights && weights.length !== this.featureCount) throw new RangeError('Motion feature weights have an invalid dimension.');
    for (let i = 0; i < features.length; i++) {
      if (!Number.isFinite(features[i])) throw new RangeError('Query features must be finite.');
      if (weights && (!Number.isFinite(weights[i]) || weights[i] < 0)) throw new RangeError('Feature weights must be finite and non-negative.');
    }

    const maxResults = options.maxResults ?? 1;
    if (!Number.isInteger(maxResults) || maxResults < 1) throw new RangeError('maxResults must be a positive integer.');

    const results: MotionMatchResult[] = [];
    for (let poseIndex = 0; poseIndex < this.poses.length; poseIndex++) {
      const distance = this.distanceFor(features, poseIndex, weights);
      const result = { pose: this.poses[poseIndex], index: poseIndex, distance };
      let insertAt = results.findIndex(existing => distance < existing.distance);
      if (insertAt < 0) insertAt = results.length;
      results.splice(insertAt, 0, result);
      if (results.length > maxResults) results.pop();
    }
    return results;
  }
}

export class MotionMatchingController {
  current: MotionMatchResult | null = null;
  private lastSwitchTime = Number.NEGATIVE_INFINITY;

  constructor(
    readonly animator: AnimatorComponent,
    readonly database: MotionMatchingDatabase,
    readonly fadeSeconds = 0.12,
    readonly minimumSwitchIntervalSeconds = 0.08,
    readonly minimumImprovement = 0.0001,
  ) {
    if (!Number.isFinite(fadeSeconds) || fadeSeconds < 0 ||
        !Number.isFinite(minimumSwitchIntervalSeconds) || minimumSwitchIntervalSeconds < 0 ||
        !Number.isFinite(minimumImprovement) || minimumImprovement < 0) {
      throw new RangeError('Motion matching controller thresholds must be non-negative.');
    }
  }

  select(features: ArrayLike<number>, elapsedSeconds: number, weights?: ArrayLike<number>): MotionMatchResult | null {
    if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0) throw new RangeError('elapsedSeconds must be non-negative.');
    const best = this.database.query(features, { weights })[0];
    if (!best) return null;

    if (this.current) {
      const currentDistance = this.database.distanceFor(features, this.current.index, weights);
      if (best.index === this.current.index) {
        this.current = { ...best, distance: currentDistance };
        return this.current;
      }
      if (elapsedSeconds - this.lastSwitchTime < this.minimumSwitchIntervalSeconds) {
        this.current = { ...this.current, distance: currentDistance };
        return this.current;
      }
      if (best.distance + this.minimumImprovement >= currentDistance) {
        this.current = { ...this.current, distance: currentDistance };
        return this.current;
      }
    }

    if (!this.animator.play(best.pose.clip, this.fadeSeconds, true)) return null;
    const action = this.animator.actions.get(best.pose.clip);
    if (action) {
      action.time = best.pose.timeSeconds;
      action.paused = false;
      action.play();
    }
    this.current = best;
    this.lastSwitchTime = elapsedSeconds;
    return best;
  }
}
