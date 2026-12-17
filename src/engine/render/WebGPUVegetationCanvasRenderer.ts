import * as THREE from 'three';
import { Scene } from '../core/Scene';
import type { GPUDeviceWithEncoder } from './WebGPUVegetationRenderPath';
import { WebGPUFrameGraph, type WebGPUFrameContext } from './WebGPUFrameGraph';
import { WebGPUVegetationRenderSystem } from './WebGPUVegetationRenderSystem';

interface GPUTextureLike {
  createView(): unknown;
  destroy(): void;
}
interface WebGPUCanvasContextLike {
  configure(configuration: {
    device: GPUDeviceWithEncoder;
    format: string;
    alphaMode: 'opaque' | 'premultiplied';
  }): void;
  getCurrentTexture(): GPUTextureLike;
  unconfigure(): void;
}
interface WebGPUAdapterLike {
  requestDevice(): Promise<GPUDeviceWithEncoder & {
    createTexture(descriptor: {
      label?: string;
      size: { width: number; height: number; depthOrArrayLayers: number };
      format: string;
      usage: number;
    }): GPUTextureLike;
    destroy?(): void;
  }>;
}
export interface WebGPUCanvasHostLike {
  requestAdapter(options?: { powerPreference?: 'low-power' | 'high-performance' }): Promise<WebGPUAdapterLike | null>;
  getPreferredCanvasFormat(): string;
}
export interface WebGPUVegetationCanvasOptions {
  powerPreference?: 'low-power' | 'high-performance';
  colorFormat?: string;
  depthFormat?: string;
  gpu?: WebGPUCanvasHostLike;
}

/**
 * Minimal browser presentation host for the standalone native vegetation path.
 *
 * The canvas must be fresh: a canvas that has already acquired a WebGL context
 * cannot be converted to WebGPU. This host intentionally renders only supported
 * vegetation batches; a complete scene WebGPU renderer still requires the rest of
 * the engine's materials, shadows, GI and post-processing to be ported.
 */
export class WebGPUVegetationCanvasRenderer {
  readonly system: WebGPUVegetationRenderSystem;
  readonly device: GPUDeviceWithEncoder & {
    createTexture(descriptor: {
      label?: string;
      size: { width: number; height: number; depthOrArrayLayers: number };
      format: string;
      usage: number;
    }): GPUTextureLike;
    destroy?(): void;
  };
  readonly colorFormat: string;
  readonly depthFormat: string;
  private readonly context: WebGPUCanvasContextLike;
  private readonly frameGraph: WebGPUFrameGraph;
  private frameState: {
    scene: Scene;
    camera: THREE.Camera;
    colorView: unknown;
    depthView: unknown;
    timeSeconds: number;
    drawCount: number;
  } | null = null;
  private depthTexture: GPUTextureLike | null = null;
  private width = 0;
  private height = 0;
  private disposed = false;
  private deviceLossMessage: string | null = null;

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    context: WebGPUCanvasContextLike,
    device: WebGPUVegetationCanvasRenderer['device'],
    colorFormat: string,
    depthFormat: string,
  ) {
    this.context = context;
    this.device = device;
    this.colorFormat = colorFormat;
    this.depthFormat = depthFormat;
    this.system = new WebGPUVegetationRenderSystem(device, colorFormat, depthFormat);
    this.frameGraph = new WebGPUFrameGraph(device);
    this.frameGraph.addPass({
      id: 'opaque-vegetation',
      writes: ['canvas-color', 'canvas-depth'],
      encode: (frame: WebGPUFrameContext) => {
        const state = this.frameState;
        if (!state) throw new Error('WebGPU vegetation frame state was not prepared.');
        state.drawCount = this.system.encode(
          state.scene, state.camera, frame.encoder,
          state.colorView, state.depthView, 'clear', state.timeSeconds,
        );
      },
    });
    device.lost?.then(info => {
      if (!this.disposed) this.deviceLossMessage = info.message || info.reason || 'Unknown device loss';
    });
    this.resize(canvas.width, canvas.height);
  }

  static async create(
    canvas: HTMLCanvasElement,
    options: WebGPUVegetationCanvasOptions = {},
  ): Promise<WebGPUVegetationCanvasRenderer> {
    const gpu = options.gpu ?? (navigator as unknown as { gpu?: WebGPUCanvasHostLike }).gpu;
    if (!gpu) throw new Error('WebGPU is unavailable in this browser.');
    const adapter = await gpu.requestAdapter({ powerPreference: options.powerPreference ?? 'high-performance' });
    if (!adapter) throw new Error('No compatible WebGPU adapter was found.');
    const device = await adapter.requestDevice() as WebGPUVegetationCanvasRenderer['device'];

    const getContext = canvas.getContext as unknown as (name: string) => unknown;
    const context = getContext.call(canvas, 'webgpu') as WebGPUCanvasContextLike | null;
    if (!context) {
      device.destroy?.();
      throw new Error('A WebGPU context could not be acquired. Use a fresh canvas that has not acquired WebGL.');
    }

    const colorFormat = options.colorFormat ?? gpu.getPreferredCanvasFormat();
    const depthFormat = options.depthFormat ?? 'depth24plus';
    if (!colorFormat.trim() || !depthFormat.trim()) {
      device.destroy?.();
      throw new RangeError('WebGPU canvas color and depth formats must be non-empty.');
    }
    try {
      context.configure({ device, format: colorFormat, alphaMode: 'premultiplied' });
      return new WebGPUVegetationCanvasRenderer(canvas, context, device, colorFormat, depthFormat);
    } catch (error) {
      context.unconfigure();
      device.destroy?.();
      throw error;
    }
  }

  setLighting(options: Parameters<WebGPUVegetationRenderSystem['setLighting']>[0]): void {
    this.assertLive();
    this.system.setLighting(options);
  }

  resize(width = this.canvas.width, height = this.canvas.height): void {
    this.assertLive();
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new RangeError('WebGPU vegetation canvas dimensions must be positive integers.');
    }
    const maxDimension = this.device.limits?.maxTextureDimension2D;
    if (maxDimension !== undefined && (width > maxDimension || height > maxDimension)) {
      throw new RangeError('WebGPU vegetation canvas dimensions exceed the device texture limit.');
    }
    if (width === this.width && height === this.height) return;

    const previousWidth = this.width;
    const previousHeight = this.height;
    const nextDepth = this.device.createTexture({
      label: 'AETHER vegetation canvas depth target',
      size: { width, height, depthOrArrayLayers: 1 },
      format: this.depthFormat,
      usage: 16,
    });
    const previousDepth = this.depthTexture;
    this.depthTexture = nextDepth;
    this.width = width;
    this.height = height;
    try {
      this.frameGraph.resize(width, height);
    } catch (error) {
      this.depthTexture = previousDepth;
      this.width = previousWidth;
      this.height = previousHeight;
      nextDepth.destroy();
      throw error;
    }
    if (previousDepth) previousDepth.destroy();
  }

  render(scene: Scene, camera: THREE.Camera, timeSeconds = performance.now() * 0.001): number {
    this.assertLive();
    if (camera instanceof THREE.PerspectiveCamera && this.height > 0) {
      const aspect = this.width / this.height;
      if (Math.abs(camera.aspect - aspect) > 1e-6) {
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
      }
    }
    if (this.canvas.width > 0 && this.canvas.height > 0 &&
        (this.canvas.width !== this.width || this.canvas.height !== this.height)) {
      this.resize(this.canvas.width, this.canvas.height);
    }
    if (!this.depthTexture) return 0;
    const colorView = this.context.getCurrentTexture().createView();
    this.frameState = {
      scene,
      camera,
      colorView,
      depthView: this.depthTexture.createView(),
      timeSeconds,
      drawCount: 0,
    };
    try {
      this.frameGraph.execute(0);
      return this.frameState.drawCount;
    } finally {
      this.frameState = null;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.frameGraph.dispose();
    this.system.dispose();
    this.depthTexture?.destroy();
    this.depthTexture = null;
    this.context.unconfigure();
    this.device.destroy?.();
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('WebGPU vegetation canvas renderer has been disposed.');
    if (this.deviceLossMessage) throw new Error('WebGPU device was lost: ' + this.deviceLossMessage);
  }
}
