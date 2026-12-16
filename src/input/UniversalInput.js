export class UniversalInput {
  constructor(target = typeof window !== "undefined" ? window : null, options = {}) {
    this.target = target;
    this.bindings = new Map();
    this.actions = new Map();
    this.events = [];
    this.keys = new Set();
    this.mouseButtons = new Set();
    this.pointers = new Map();
    this.virtualStick = { enabled: options.virtualStick !== false, pointerId: null, originX: 0, originY: 0, x: 0, y: 0, radius: options.stickRadius ?? 72 };
    this.gesture = { distance: 0, scale: 1, rotation: 0 };
    this.disposed = false;
    this.gamepadIndex = options.gamepadIndex ?? 0;
    this.listeners = [];
    this.#attach();
  }

  bind(action, controls) {
    if (!action) throw new Error("Action name is required");
    const values = (Array.isArray(controls) ? controls : [controls]).filter(Boolean);
    this.bindings.set(action, new Set(values));
    if (!this.actions.has(action)) this.actions.set(action, createActionState());
    return this;
  }

  unbind(action) {
    this.bindings.delete(action);
    this.actions.delete(action);
  }

  rebind(action, controls) {
    return this.bind(action, controls);
  }

  isPressed(action) {
    return this.actions.get(action)?.down ?? false;
  }

  wasPressed(action) {
    return this.actions.get(action)?.pressed ?? false;
  }

  wasReleased(action) {
    return this.actions.get(action)?.released ?? false;
  }

  value(action) {
    return this.actions.get(action)?.value ?? 0;
  }

  axis(positiveAction, negativeAction) {
    return Number(this.isPressed(positiveAction)) - Number(this.isPressed(negativeAction));
  }

  getVirtualStick() {
    return { x: this.virtualStick.x, y: this.virtualStick.y, active: this.virtualStick.pointerId !== null };
  }

  getGestureState() {
    return { scale: this.gesture.scale, rotation: this.gesture.rotation };
  }

  drainEvents() {
    const pending = this.events;
    this.events = [];
    return pending;
  }

  update() {
    this.#pollGamepad();
    const stick = this.virtualStick;
    if (stick.pointerId !== null) {
      this.#setBindingValue("touch:stick-x", stick.x);
      this.#setBindingValue("touch:stick-y", stick.y);
    }
    return this.actions;
  }

  endFrame() {
    for (const state of this.actions.values()) {
      state.pressed = false;
      state.released = false;
    }
    this.gesture.scale = 1;
    this.gesture.rotation = 0;
  }

  dispose() {
    if (this.disposed) return;
    for (const [type, listener, options] of this.listeners) {
      this.target?.removeEventListener(type, listener, options);
    }
    this.listeners.length = 0;
    this.keys.clear();
    this.mouseButtons.clear();
    this.pointers.clear();
    this.events.length = 0;
    this.disposed = true;
  }

  #attach() {
    if (!this.target?.addEventListener) return;
    this.#listen("keydown", event => {
      this.keys.add(event.code);
      this.#trigger("key:" + event.code, true, 1, event);
    });
    this.#listen("keyup", event => {
      this.keys.delete(event.code);
      this.#trigger("key:" + event.code, false, 0, event);
    });
    this.#listen("pointerdown", event => this.#pointerDown(event));
    this.#listen("pointermove", event => this.#pointerMove(event));
    this.#listen("pointerup", event => this.#pointerUp(event));
    this.#listen("pointercancel", event => this.#pointerUp(event));
    this.#listen("blur", () => this.#releaseAll());
  }

  #listen(type, listener) {
    this.target.addEventListener(type, listener, { passive: true });
    this.listeners.push([type, listener, { passive: true }]);
  }

  #pointerDown(event) {
    if (event.pointerType !== "touch") {
      this.mouseButtons.add(event.button);
      this.#trigger("mouse:" + event.button, true, 1, event);
    } else {
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY });
      const rect = this.target.getBoundingClientRect?.();
      const leftEdge = rect ? rect.left + rect.width * 0.48 : Infinity;
      if (this.virtualStick.enabled && event.clientX <= leftEdge && this.virtualStick.pointerId === null) {
        const stick = this.virtualStick;
        stick.pointerId = event.pointerId;
        stick.originX = event.clientX;
        stick.originY = event.clientY;
        stick.x = 0;
        stick.y = 0;
      }
      this.#updatePinch();
    }
    this.events.push({ type: "pointerdown", pointerType: event.pointerType, x: event.clientX, y: event.clientY, button: event.button });
  }

  #pointerMove(event) {
    if (event.pointerType !== "touch") {
      this.events.push({ type: "pointermove", pointerType: event.pointerType, x: event.clientX, y: event.clientY });
      return;
    }
    const pointer = this.pointers.get(event.pointerId);
    if (!pointer) return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    if (this.virtualStick.pointerId === event.pointerId) {
      const dx = event.clientX - this.virtualStick.originX;
      const dy = event.clientY - this.virtualStick.originY;
      const length = Math.hypot(dx, dy);
      const scale = length > this.virtualStick.radius ? this.virtualStick.radius / Math.max(length, 1) : 1;
      this.virtualStick.x = clamp(dx * scale / this.virtualStick.radius, -1, 1);
      this.virtualStick.y = clamp(-dy * scale / this.virtualStick.radius, -1, 1);
    }
    this.#updatePinch();
    this.events.push({ type: "pointermove", pointerType: "touch", x: event.clientX, y: event.clientY });
  }

  #pointerUp(event) {
    if (event.pointerType !== "touch") {
      this.mouseButtons.delete(event.button);
      this.#trigger("mouse:" + event.button, false, 0, event);
    } else {
      const pointer = this.pointers.get(event.pointerId);
      if (pointer) {
        const dx = event.clientX - pointer.startX;
        const dy = event.clientY - pointer.startY;
        const distance = Math.hypot(dx, dy);
        this.events.push({
          type: distance < 12 ? "tap" : "swipe",
          pointerType: "touch", x: event.clientX, y: event.clientY, dx, dy
        });
      }
      this.pointers.delete(event.pointerId);
      if (this.virtualStick.pointerId === event.pointerId) {
        this.virtualStick.pointerId = null;
        this.virtualStick.x = 0;
        this.virtualStick.y = 0;
        this.#setBindingValue("touch:stick-x", 0);
        this.#setBindingValue("touch:stick-y", 0);
      }
      this.#updatePinch();
    }
  }

  #updatePinch() {
    if (this.pointers.size !== 2) {
      this.gesture.distance = 0;
      return;
    }
    const [a, b] = [...this.pointers.values()];
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    if (this.gesture.distance > 0) this.gesture.scale = distance / this.gesture.distance;
    this.gesture.distance = distance;
  }

  #trigger(control, down, value, event) {
    this.events.push({ type: "input", control, down, value, code: event?.code ?? null });
    for (const [action, controls] of this.bindings) {
      if (!controls.has(control)) continue;
      const state = this.actions.get(action) ?? createActionState();
      if (down && !state.down) state.pressed = true;
      if (!down && state.down) state.released = true;
      state.down = down;
      state.value = value;
      this.actions.set(action, state);
    }
  }

  #setBindingValue(control, value) {
    for (const [action, controls] of this.bindings) {
      if (!controls.has(control)) continue;
      const state = this.actions.get(action) ?? createActionState();
      state.value = value;
      state.down = Math.abs(value) > 0.08;
      this.actions.set(action, state);
    }
  }

  #pollGamepad() {
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") return;
    const pad = navigator.getGamepads()[this.gamepadIndex];
    if (!pad) return;
    for (const [action, controls] of this.bindings) {
      let value = 0;
      for (const control of controls) {
        const parts = control.split(":");
        if (parts[0] !== "gamepad") continue;
        if (parts[1] === "button") value = Math.max(value, pad.buttons[Number(parts[2])]?.value ?? 0);
        if (parts[1] === "axis") value = pad.axes[Number(parts[2])] ?? value;
      }
      const state = this.actions.get(action) ?? createActionState();
      const down = Math.abs(value) > 0.15;
      if (down && !state.down) state.pressed = true;
      if (!down && state.down) state.released = true;
      state.down = down;
      state.value = value;
      this.actions.set(action, state);
    }
  }

  #releaseAll() {
    for (const [action, state] of this.actions) {
      if (state.down) state.released = true;
      state.down = false;
      state.value = 0;
      this.actions.set(action, state);
    }
    this.keys.clear();
    this.mouseButtons.clear();
    this.pointers.clear();
    this.virtualStick.pointerId = null;
    this.virtualStick.x = 0;
    this.virtualStick.y = 0;
  }
}

function createActionState() {
  return { down: false, pressed: false, released: false, value: 0 };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
