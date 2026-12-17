import { RenderGraph, type RenderGraphCompileResult } from './RenderGraph';
import type { GPUCommandEncoderLike } from './WebGPUVegetationRenderPath';

export interface WebGPUFrameDeviceLike {
  queue: { submit(commands: unknown[]): void };
  createCommandEncoder(descriptor?: { label?: string }): GPUCommandEncoderLike;
}

export interface WebGPUFrameContext {
  readonly device: WebGPUFrameDeviceLike;
  readonly encoder: WebGPUCommandEncoderLike;
  readonly frameIndex: number;
  readonly deltaSeconds: number;
  readonly width: number;
  readonly height: number;
  readonly resources: Map<string, unknown>;
  readonly userData: Map<string, unknown>;
}

export interface WebGPUFramePass {
  readonly id: string;
  readonly reads?: readonly string[];
  readonly writes?: readonly string[];
  readonly after?: readonly string[];
  readonly enabled?: boolean;
  encode(context: WebGPUFrameContext): void;
  resize?(width: number, height: number): void;
  dispose?(): void;
}

/**
 * Single-submit WebGPU frame scheduler.
 *
 * Passes declare resource hazards and explicit ordering, while the graph owns
 * command encoding and frame dimensions. Passes may share imported or produced
 * resources through context.resources, but remain responsible for resources
 * they allocate. A failed encode never submits a partially recorded frame.
 */
export class WebGPUFrameGraph {
  private readonly graph: RenderGraph;
  private readonly passes = new Map<string, WebGPUFramePass>();
  private readonly resources = new Map<string, unknown>();
  private readonly userData = new Map<string, unknown>();
  private width = 1;
  private height = 1;
  private frameIndex = 0;
  private disposed = false;
  private executing = false;
  private lastDeltaSeconds = 0;

  constructor(
    private readonly device: WebGPUFrameDeviceLike,
    importedResources: Iterable<string> = [],
  ) {
    this.graph = new RenderGraph(importedResources);
  }

  addPass(pass: WebGPUFramePass): void {
    this.assertLive();
    if (this.executing) throw new Error('Cannot mutate the WebGPU frame graph while a frame is executing.');
    if (!pass.id.trim()) throw new Error('WebGPU frame pass id must not be empty.');
    if (this.passes.has(pass.id)) throw new Error('WebGPU frame pass already exists: ' + pass.id);
    this.graph.addPass({
      id: pass.id,
      reads: [...(pass.reads ?? [])],
      writes: [...(pass.writes ?? [])],
      after: [...(pass.after ?? [])],
      enabled: pass.enabled ?? true,
      execute: () => undefined,
    });
    this.passes.set(pass.id, pass);
  }

  removePass(id: string): boolean {
    this.assertLive();
    if (this.executing) throw new Error('Cannot mutate the WebGPU frame graph while a frame is executing.');
    const pass = this.passes.get(id);
    if (!pass) return false;
    this.graph.removePass(id);
    this.passes.delete(id);
    pass.dispose?.();
    return true;
  }

  setPassEnabled(id: string, enabled: boolean): void {
    this.assertLive();
    if (this.executing) throw new Error('Cannot mutate the WebGPU frame graph while a frame is executing.');
    this.graph.setPassEnabled(id, enabled);
  }

  setResource(name: string, resource: unknown): void {
    this.assertLive();
    if (!name.trim()) throw new Error('WebGPU frame resource name must not be empty.');
    this.resources.set(name, resource);
  }

  getResource<T = unknown>(name: string): T | undefined {
    this.assertLive();
    return this.resources.get(name) as T | undefined;
  }

  setUserData(name: string, value: unknown): void {
    this.assertLive();
    if (!name.trim()) throw new Error('WebGPU frame user-data key must not be empty.');
    this.userData.set(name, value);
  }

  resize(width: number, height: number): void {
    this.assertLive();
    if (this.executing) throw new Error('Cannot resize the WebGPU frame graph while a frame is executing.');
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new RangeError('WebGPU frame dimensions must be positive integers.');
    }
    if (width === this.width && height === this.height) return;
    const previousWidth = this.width;
    const previousHeight = this.height;
    this.width = width;
    this.height = height;
    const resized: WebGPUFramePass[] = [];
    try {
      for (const pass of this.passes.values()) {
        pass.resize?.(width, height);
        resized.push(pass);
      }
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      for (const pass of resized.reverse()) {
        try { pass.resize?.(previousWidth, previousHeight); }
        catch (rollbackError) { rollbackErrors.push(rollbackError); }
      }
      this.width = previousWidth;
      this.height = previousHeight;
      if (rollbackErrors.length) {
        throw new AggregateError([error, ...rollbackErrors], 'WebGPU frame graph resize failed and rollback was incomplete.');
      }
      throw error;
    }
  }

  compile(): RenderGraphCompileResult {
    this.assertLive();
    return this.graph.compile();
  }

  execute(deltaSeconds: number): readonly string[] {
    this.assertLive();
    if (this.executing) throw new Error('WebGPU frame graph execution is not re-entrant.');
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) {
      throw new RangeError('WebGPU frame delta must be finite and non-negative.');
    }
    this.executing = true;
    try {
      const plan = this.graph.compile();
      const encoder = this.device.createCommandEncoder({ label: 'AETHER WebGPU frame ' + this.frameIndex });
      const context: WebGPUFrameContext = {
        device: this.device,
        encoder,
        frameIndex: this.frameIndex,
        deltaSeconds,
        width: this.width,
        height: this.height,
        resources: this.resources,
        userData: this.userData,
      };
      for (const id of plan.order) this.passes.get(id)!.encode(context);
      const commandBuffer = encoder.finish();
      this.device.queue.submit([commandBuffer]);
      this.lastDeltaSeconds = deltaSeconds;
      this.frameIndex++;
      return plan.order;
    } finally {
      this.executing = false;
    }
  }

  get currentFrameIndex(): number { return this.frameIndex; }
  get currentSize(): Readonly<{ width: number; height: number }> {
    return { width: this.width, height: this.height };
  }
  get previousDeltaSeconds(): number { return this.lastDeltaSeconds; }
  get passCount(): number { return this.passes.size; }

  dispose(): void {
    if (this.disposed) return;
    if (this.executing) throw new Error('Cannot dispose the WebGPU frame graph while a frame is executing.');
    this.disposed = true;
    const errors: unknown[] = [];
    for (const pass of [...this.passes.values()].reverse()) {
      try { pass.dispose?.(); } catch (error) { errors.push(error); }
    }
    this.passes.clear();
    this.graph.clear();
    this.resources.clear();
    this.userData.clear();
    if (errors.length) throw new AggregateError(errors, 'One or more WebGPU frame passes failed to dispose.');
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('WebGPU frame graph has been disposed.');
  }
}
