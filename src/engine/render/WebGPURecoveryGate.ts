/**
 * Coalesces repeated WebGPU device-loss notifications into one renderer rebuild.
 * Cancellation prevents a late async create from replacing an unmounted editor.
 */
export class WebGPURecoveryGate {
  private running: Promise<boolean> | null = null;
  private cancelled = false;

  get isRecovering(): boolean {
    return this.running !== null;
  }

  get isCancelled(): boolean {
    return this.cancelled;
  }

  execute(task: (isCancelled: () => boolean) => Promise<void>): Promise<boolean> {
    if (this.cancelled) return Promise.resolve(false);
    if (this.running) return this.running;
    const running = Promise.resolve()
      .then(() => task(() => this.cancelled))
      .then(() => !this.cancelled)
      .finally(() => {
        if (this.running === running) this.running = null;
      });
    this.running = running;
    return running;
  }

  cancel(): void {
    this.cancelled = true;
  }
}
