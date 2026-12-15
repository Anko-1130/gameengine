export type InputBindings = Record<string, string[]>;

const DEFAULT_BINDINGS: InputBindings = {
  moveForward: ['KeyW', 'ArrowUp'],
  moveBackward: ['KeyS', 'ArrowDown'],
  moveLeft: ['KeyA', 'ArrowLeft'],
  moveRight: ['KeyD', 'ArrowRight'],
  jump: ['Space'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  interact: ['KeyE'],
};

export class EngineInput {
  private readonly pressed = new Set<string>();
  private readonly virtualActions = new Set<string>();
  private readonly bindings = new Map<string, string[]>();
  private pointerDeltaX = 0;
  private pointerDeltaY = 0;
  private pointerDown = false;

  constructor(private readonly target: Window = window, initialBindings: InputBindings = DEFAULT_BINDINGS) {
    for (const [action, keys] of Object.entries(initialBindings)) this.bindings.set(action, [...keys]);
    target.addEventListener('keydown', this.onKeyDown);
    target.addEventListener('keyup', this.onKeyUp);
    target.addEventListener('blur', this.onBlur);
    target.addEventListener('pointermove', this.onPointerMove);
    target.addEventListener('pointerdown', this.onPointerDown);
    target.addEventListener('pointerup', this.onPointerUp);
  }

  private onKeyDown = (event: KeyboardEvent): void => { if (!event.repeat) this.pressed.add(event.code); };
  private onKeyUp = (event: KeyboardEvent): void => { this.pressed.delete(event.code); };
  private onBlur = (): void => { this.pressed.clear(); this.virtualActions.clear(); this.pointerDown = false; };
  private onPointerMove = (event: PointerEvent): void => {
    if (!this.pointerDown) return;
    this.pointerDeltaX += event.movementX;
    this.pointerDeltaY += event.movementY;
  };
  private onPointerDown = (): void => { this.pointerDown = true; };
  private onPointerUp = (): void => { this.pointerDown = false; };

  bindAction(action: string, keys: string[]): void { this.bindings.set(action, [...keys]); }
  setVirtualAction(action: string, pressed: boolean): void {
    if (pressed) this.virtualActions.add(action);
    else this.virtualActions.delete(action);
  }
  isActionPressed(action: string): boolean {
    return this.virtualActions.has(action) || (this.bindings.get(action) ?? []).some(key => this.pressed.has(key));
  }
  axis(positiveAction: string, negativeAction: string): number {
    return Number(this.isActionPressed(positiveAction)) - Number(this.isActionPressed(negativeAction));
  }
  consumePointerDelta(): { x: number; y: number } {
    const delta = { x: this.pointerDeltaX, y: this.pointerDeltaY };
    this.pointerDeltaX = 0;
    this.pointerDeltaY = 0;
    return delta;
  }
  dispose(): void {
    this.target.removeEventListener('keydown', this.onKeyDown);
    this.target.removeEventListener('keyup', this.onKeyUp);
    this.target.removeEventListener('blur', this.onBlur);
    this.target.removeEventListener('pointermove', this.onPointerMove);
    this.target.removeEventListener('pointerdown', this.onPointerDown);
    this.target.removeEventListener('pointerup', this.onPointerUp);
    this.pressed.clear();
    this.virtualActions.clear();
  }
}
