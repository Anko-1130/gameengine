import { describe, expect, it, vi } from 'vitest';
import { RenderGraph, type RenderGraphContext } from './RenderGraph';

function makeContext(): RenderGraphContext {
  return { frameIndex: 1, deltaSeconds: 1 / 60, resources: new Map(), userData: new Map() };
}

describe('RenderGraph', () => {
  it('orders passes by resource dependencies even when consumers are registered first', () => {
    const graph = new RenderGraph(['backbuffer']);
    const executed: string[] = [];
    graph.addPass({ id: 'lighting', reads: ['normal', 'albedo'], writes: ['lit'], execute: () => executed.push('lighting') });
    graph.addPass({ id: 'gbuffer', writes: ['normal', 'albedo'], execute: () => executed.push('gbuffer') });
    graph.addPass({ id: 'present', reads: ['lit'], writes: ['backbuffer'], execute: () => executed.push('present') });

    expect(graph.compile().order).toEqual(['gbuffer', 'lighting', 'present']);
    expect(graph.execute(makeContext())).toEqual(['gbuffer', 'lighting', 'present']);
    expect(executed).toEqual(['gbuffer', 'lighting', 'present']);
  });

  it('tracks write-after-read and write-after-write hazards', () => {
    const graph = new RenderGraph(['depth']);
    graph.addPass({ id: 'sample', reads: ['depth'], execute: () => undefined });
    graph.addPass({ id: 'rewrite', writes: ['depth'], execute: () => undefined });
    graph.addPass({ id: 'rewrite-again', writes: ['depth'], execute: () => undefined });
    const plan = graph.compile();
    expect(plan.dependencies.get('rewrite')).toContain('sample');
    expect(plan.dependencies.get('rewrite-again')).toContain('rewrite');
  });

  it('rejects unproduced resources and dependency cycles', () => {
    const missing = new RenderGraph();
    missing.addPass({ id: 'ssr', reads: ['normal'], execute: () => undefined });
    expect(() => missing.compile()).toThrow(/before it is produced/i);

    const cyclic = new RenderGraph();
    cyclic.addPass({ id: 'a', after: ['b'], execute: () => undefined });
    cyclic.addPass({ id: 'b', after: ['a'], execute: () => undefined });
    expect(() => cyclic.compile()).toThrow(/cycle/i);
  });

  it('recompiles when a pass is disabled and validates missing dependencies', () => {
    const graph = new RenderGraph();
    graph.addPass({ id: 'base', writes: ['color'], execute: () => undefined });
    graph.addPass({ id: 'bloom', reads: ['color'], writes: ['bloomColor'], execute: () => undefined });
    expect(graph.compile().order).toEqual(['base', 'bloom']);
    graph.setPassEnabled('base', false);
    expect(() => graph.compile()).toThrow(/before it is produced/i);
    expect(() => graph.setPassEnabled('missing', true)).toThrow(/unknown/i);
  });

  it('caches plans and removes passes', () => {
    const graph = new RenderGraph(['sceneColor']);
    graph.addPass({ id: 'tone', reads: ['sceneColor'], execute: () => undefined });
    const first = graph.compile();
    expect(graph.compile()).toBe(first);
    expect(graph.removePass('tone')).toBe(true);
    expect(graph.compile().order).toEqual([]);
    expect(graph.passCount).toBe(0);
    const execute = vi.fn();
    graph.addPass({ id: 'final', execute });
    graph.execute(makeContext());
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
