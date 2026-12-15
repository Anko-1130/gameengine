import { describe, expect, it, vi } from 'vitest';
import { AssetRegistry } from './AssetRegistry';

describe('AssetRegistry', () => {
  it('indexes assets and prevents duplicate IDs', () => {
    const registry = new AssetRegistry();
    registry.add({ id: 'hero', name: 'Hero', kind: 'model', source: '/hero.glb', size: 100 });
    expect(registry.get('hero')).toEqual({ id: 'hero', name: 'Hero', kind: 'model', source: '/hero.glb', size: 100 });
    expect(() => registry.add({ id: 'hero', name: 'Other', kind: 'model', source: '/other.glb', size: 0 })).toThrow();
  });

  it('deduplicates concurrent async loads and caches the result', async () => {
    const registry = new AssetRegistry();
    registry.add({ id: 'hero', name: 'Hero', kind: 'model', source: '/hero.glb', size: 10 });
    let resolve!: (value: { id: number }) => void;
    const loader = vi.fn(() => new Promise<{ id: number }>(done => { resolve = done; }));
    const a = registry.load('hero', loader);
    const b = registry.load('hero', loader);
    expect(registry.getState('hero')).toBe('loading');
    await Promise.resolve();
    expect(loader).toHaveBeenCalledTimes(1);
    resolve({ id: 1 });
    const [one, two] = await Promise.all([a, b]);
    expect(one).toBe(two);
    expect((await registry.load('hero', loader)).id).toBe(1);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(registry.getState('hero')).toBe('loaded');
  });

  it('tracks idempotent leases and blocks removal while referenced', async () => {
    const registry = new AssetRegistry();
    registry.add({ id: 'texture', name: 'Texture', kind: 'texture', source: '/albedo.png', size: 5 });
    const lease = await registry.acquire('texture', async () => ({ value: 1 }));
    expect(registry.getReferenceCount('texture')).toBe(1);
    expect(registry.remove('texture')).toBe(false);
    lease.release();
    lease.release();
    expect(registry.getReferenceCount('texture')).toBe(0);
    expect(registry.remove('texture')).toBe(true);
  });

  it('loads dependencies in topological order and retains them until the dependent is removed', async () => {
    const registry = new AssetRegistry();
    for (const id of ['texture', 'material', 'model']) {
      registry.add({ id, name: id, kind: 'material', source: '/' + id, size: 0 });
    }
    registry.setDependencies('material', ['texture']);
    registry.setDependencies('model', ['material']);
    const loaded: string[] = [];
    await registry.loadWithDependencies('model', async record => {
      loaded.push(record.id);
      return record.id;
    });
    expect(loaded).toEqual(['texture', 'material', 'model']);
    expect(registry.getReferenceCount('material')).toBe(1);
    expect(registry.getReferenceCount('texture')).toBe(1);
    expect(registry.remove('material')).toBe(false);
    expect(registry.remove('model')).toBe(true);
    expect(registry.getReferenceCount('material')).toBe(0);
    expect(registry.remove('material')).toBe(true);
    expect(registry.getReferenceCount('texture')).toBe(0);
    expect(registry.remove('texture')).toBe(true);
    expect(() => registry.setDependencies('texture', ['model'])).toThrow(/unknown/i);
  });

  it('rejects dependency cycles', () => {
    const registry = new AssetRegistry();
    registry.add({ id: 'a', name: 'A', kind: 'material', source: '/a', size: 0 });
    registry.add({ id: 'b', name: 'B', kind: 'material', source: '/b', size: 0 });
    registry.setDependencies('a', ['b']);
    expect(() => registry.setDependencies('b', ['a'])).toThrow(/cycle/i);
  });

  it('disposes loaded values on removal', async () => {
    const registry = new AssetRegistry();
    registry.add({ id: 'audio', name: 'Audio', kind: 'audio', source: '/ambience.ogg', size: 0 });
    const dispose = vi.fn();
    await registry.load('audio', async () => ({ dispose }));
    expect(registry.remove('audio')).toBe(true);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('records failures and allows retry, including synchronous loader failures', async () => {
    const registry = new AssetRegistry();
    registry.add({ id: 'bad', name: 'Bad', kind: 'model', source: '/bad.glb', size: 0 });
    await expect(registry.load('bad', async () => { throw new Error('decode failed'); })).rejects.toThrow('decode failed');
    expect(registry.getState('bad')).toBe('failed');
    await expect(registry.load('bad', () => { throw new Error('sync failed'); })).rejects.toThrow('sync failed');
    expect(registry.getState('bad')).toBe('failed');
    await expect(registry.load('bad', async () => 'recovered')).resolves.toBe('recovered');
    expect(registry.getState('bad')).toBe('loaded');
  });
});
