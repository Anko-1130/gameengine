import { describe, expect, it, vi } from 'vitest';
import { WebGPUFrameGraph, type WebGPUFrameDeviceLike } from './WebGPUFrameGraph';

function makeDevice() {
  const calls = { encoders: 0, finishes: 0, submits: 0, labels: [] as string[] };
  const device: WebGPUFrameDeviceLike = {
    createCommandEncoder: vi.fn((descriptor?: { label?: string }) => {
      calls.encoders++;
      calls.labels.push(descriptor?.label ?? '');
      return {
        beginComputePass: () => ({ setPipeline: vi.fn(), setBindGroup: vi.fn(), dispatchWorkgroups: vi.fn(), end: vi.fn() }),
        beginRenderPass: () => ({ setPipeline: vi.fn(), setBindGroup: vi.fn(), setVertexBuffer: vi.fn(), setIndexBuffer: vi.fn(), drawIndexedIndirect: vi.fn(), end: vi.fn() }),
        finish: () => { calls.finishes++; return { frame: calls.finishes }; },
      };
    }),
    queue: { submit: vi.fn(() => { calls.submits++; }) },
  };
  return { device, calls };
}

describe('WebGPUFrameGraph', () => {
  it('orders declared hazards and submits one command buffer per frame', () => {
    const { device, calls } = makeDevice();
    const graph = new WebGPUFrameGraph(device, ['swapchain']);
    const order: string[] = [];
    graph.addPass({
      id: 'post',
      reads: ['hdr'],
      writes: ['swapchain'],
      encode: context => { order.push('post'); expect(context.width).toBe(1280); },
    });
    graph.addPass({
      id: 'opaque',
      writes: ['hdr'],
      encode: () => { order.push('opaque'); },
    });
    graph.resize(1280, 720);
    expect(graph.execute(1 / 60)).toEqual(['opaque', 'post']);
    expect(order).toEqual(['opaque', 'post']);
    expect(calls.encoders).toBe(1);
    expect(calls.finishes).toBe(1);
    expect(calls.submits).toBe(1);
    expect(graph.currentFrameIndex).toBe(1);
    graph.dispose();
  });

  it('does not submit a partially encoded frame after a pass fails', () => {
    const { device, calls } = makeDevice();
    const graph = new WebGPUFrameGraph(device, ['input']);
    graph.addPass({ id: 'broken', reads: ['input'], writes: ['output'], encode: () => { throw new Error('encode failed'); } });
    expect(() => graph.execute(0.016)).toThrow('encode failed');
    expect(calls.encoders).toBe(1);
    expect(calls.finishes).toBe(0);
    expect(calls.submits).toBe(0);
    expect(graph.currentFrameIndex).toBe(0);
    graph.dispose();
  });

  it('propagates resize and disposes passes in reverse registration order', () => {
    const { device } = makeDevice();
    const graph = new WebGPUFrameGraph(device);
    const events: string[] = [];
    graph.addPass({
      id: 'first', writes: ['a'],
      encode: () => undefined,
      resize: (w, h) => events.push('resize-first:' + w + 'x' + h),
      dispose: () => events.push('dispose-first'),
    });
    graph.addPass({
      id: 'second', reads: ['a'], writes: ['b'],
      encode: () => undefined,
      resize: (w, h) => events.push('resize-second:' + w + 'x' + h),
      dispose: () => events.push('dispose-second'),
    });
    graph.resize(640, 360);
    graph.dispose();
    expect(events).toEqual([
      'resize-first:640x360', 'resize-second:640x360',
      'dispose-second', 'dispose-first',
    ]);
  });

  it('rolls back already resized passes when a later resize fails', () => {
    const { device } = makeDevice();
    const graph = new WebGPUFrameGraph(device);
    const sizes: string[] = [];
    graph.addPass({
      id: 'first', writes: ['a'], encode: () => undefined,
      resize: (w, h) => sizes.push(w + 'x' + h),
    });
    graph.addPass({
      id: 'second', reads: ['a'], writes: ['b'], encode: () => undefined,
      resize: (w, h) => { sizes.push('second:' + w + 'x' + h); if (w === 800) throw new Error('allocation failed'); },
    });
    expect(() => graph.resize(800, 600)).toThrow('allocation failed');
    expect(graph.currentSize).toEqual({ width: 1, height: 1 });
    expect(sizes).toEqual(['800x600', 'second:800x600', 'second:1x1', '1x1']);
    graph.dispose();
  });

  it('rejects graph mutation during encoding and invalid frame inputs', () => {
    const { device } = makeDevice();
    const graph = new WebGPUFrameGraph(device);
    graph.addPass({
      id: 'mutating', writes: ['color'],
      encode: () => expect(() => graph.resize(2, 2)).toThrow(/while a frame is executing/),
    });
    expect(() => graph.execute(-1)).toThrow(/delta/);
    graph.execute(0);
    expect(() => graph.execute(0)).not.toThrow();
    graph.dispose();
  });
});
