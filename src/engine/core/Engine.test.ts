import { describe, expect, it } from 'vitest';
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
});
