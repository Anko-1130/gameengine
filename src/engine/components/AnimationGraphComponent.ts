import { AnimatorComponent } from './AnimatorComponent';

export type AnimationParameter = boolean | number;
export type AnimationConditionMode = 'equals' | 'greater-than' | 'less-than' | 'trigger';

export interface AnimationStateDefinition {
  name: string;
  clip: string;
  loop?: boolean;
  playbackRate?: number;
}

export interface AnimationCondition {
  parameter: string;
  mode: AnimationConditionMode;
  value?: AnimationParameter;
}

export interface AnimationTransition {
  from: string;
  to: string;
  conditions: AnimationCondition[];
  fadeSeconds?: number;
  exitTimeSeconds?: number;
  priority?: number;
}

/**
 * Small deterministic state-machine graph layered on top of the existing
 * AnimatorComponent. The graph owns parameters/transitions; the mixer remains
 * owned and updated by AnimatorComponent.
 */
export class AnimationGraphComponent {
  readonly parameters = new Map<string, AnimationParameter>();
  private readonly states = new Map<string, AnimationStateDefinition>();
  private readonly transitions: AnimationTransition[];
  private current: AnimationStateDefinition;
  private stateElapsed = 0;

  constructor(
    readonly animator: AnimatorComponent,
    states: AnimationStateDefinition[],
    transitions: AnimationTransition[],
    initialState: string,
    initialParameters: Record<string, AnimationParameter> = {},
  ) {
    for (const state of states) {
      if (!state.name || !state.clip || this.states.has(state.name)) {
        throw new Error('Animation graph state names and clips must be unique and non-empty.');
      }
      if (!animator.actions.has(state.clip)) throw new Error(`Animation clip "${state.clip}" is not available.`);
      if (!Number.isFinite(state.playbackRate ?? 1) || (state.playbackRate ?? 1) <= 0) {
        throw new RangeError('Animation playbackRate must be positive.');
      }
      this.states.set(state.name, { loop: true, playbackRate: 1, ...state });
    }

    const initial = this.states.get(initialState);
    if (!initial) throw new Error(`Initial animation state "${initialState}" does not exist.`);
    this.current = initial;

    this.transitions = [...transitions].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    for (const transition of this.transitions) {
      if (!this.states.has(transition.from) || !this.states.has(transition.to)) {
        throw new Error('Animation transition references an unknown state.');
      }
      if (!Number.isFinite(transition.fadeSeconds ?? 0.18) || (transition.fadeSeconds ?? 0.18) < 0) {
        throw new RangeError('Animation transition fadeSeconds must be non-negative.');
      }
      if (!Number.isFinite(transition.exitTimeSeconds ?? 0) || (transition.exitTimeSeconds ?? 0) < 0) {
        throw new RangeError('Animation transition exitTimeSeconds must be non-negative.');
      }
    }

    for (const [name, value] of Object.entries(initialParameters)) this.parameters.set(name, value);
    this.playState(initial, 0);
  }

  get currentState(): string {
    return this.current.name;
  }

  get currentStateTime(): number {
    return this.stateElapsed;
  }

  setParameter(name: string, value: AnimationParameter): void {
    if (!name) throw new Error('Animation parameter name must not be empty.');
    if (typeof value === 'number' && !Number.isFinite(value)) throw new RangeError('Animation numeric parameters must be finite.');
    this.parameters.set(name, value);
  }

  setTrigger(name: string): void {
    this.parameters.set(name, true);
  }

  resetTrigger(name: string): void {
    this.parameters.set(name, false);
  }

  update(deltaSeconds: number): void {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) return;
    this.stateElapsed += deltaSeconds;

    const transition = this.transitions.find(candidate =>
      candidate.from === this.current.name &&
      this.stateElapsed >= (candidate.exitTimeSeconds ?? 0) &&
      candidate.conditions.every(condition => this.evaluate(condition)),
    );
    if (!transition) return;

    const next = this.states.get(transition.to);
    if (!next) return;
    this.playState(next, transition.fadeSeconds ?? 0.18);
    for (const condition of transition.conditions) {
      if (condition.mode === 'trigger') this.resetTrigger(condition.parameter);
    }
  }

  private evaluate(condition: AnimationCondition): boolean {
    const actual = this.parameters.get(condition.parameter);
    if (condition.mode === 'trigger') return actual === true;
    if (actual === undefined) return false;
    if (condition.mode === 'equals') return actual === condition.value;
    if (typeof actual !== 'number' || typeof condition.value !== 'number') return false;
    if (condition.mode === 'greater-than') return actual > condition.value;
    return actual < condition.value;
  }

  private playState(state: AnimationStateDefinition, fadeSeconds: number): void {
    if (!this.animator.play(state.clip, fadeSeconds, state.loop ?? true)) {
      throw new Error(`Unable to play animation clip "${state.clip}".`);
    }
    const action = this.animator.actions.get(state.clip);
    if (action) action.timeScale = state.playbackRate ?? 1;
    this.current = state;
    this.stateElapsed = 0;
  }
}
