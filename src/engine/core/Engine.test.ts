import { describe, expect, it, vi } from 'vitest';
import { Engine } from './Engine';

describe('Engine fixed systems', () => {
  it('registers and unregisters fixed update systems', () => {
    const engine = new Engine();
    let calls = 0;
    const remove = engine.addFixedUpdateSystem(() => { calls++; });
    expect(typeof remove).toBe('function');
    remove();
    expect(calls).toBe(0);
  });

  it('disposes the scene and registered systems exactly once', () => {
    const engine = new Engine();
    const dispose = vi.fn();
    engine.scene.createEntity().add({ dispose });
    const remove = engine.addFixedUpdateSystem(() => undefined);
    remove();
    engine.dispose();
    engine.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(engine.scene.isDisposed).toBe(true);
    expect(engine.isDisposed).toBe(true);
    expect(() => engine.start(() => undefined)).toThrow(/disposed/i);
    expect(() => engine.addFixedUpdateSystem(() => undefined)).toThrow(/disposed/i);
  });
});
