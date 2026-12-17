import { describe, expect, it } from 'vitest';
import { WebGPURecoveryGate } from './WebGPURecoveryGate';

describe('WebGPURecoveryGate', () => {
  it('coalesces repeated device-loss events into a single recovery', async () => {
    const gate = new WebGPURecoveryGate();
    let starts = 0;
    let finish!: () => void;
    const barrier = new Promise<void>(resolve => { finish = resolve; });
    const task = async () => {
      starts++;
      await barrier;
    };
    const first = gate.execute(task);
    const second = gate.execute(task);
    expect(gate.isRecovering).toBe(true);
    finish();
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(starts).toBe(1);
    expect(gate.isRecovering).toBe(false);
  });

  it('does not begin a recovery after editor teardown', async () => {
    const gate = new WebGPURecoveryGate();
    gate.cancel();
    let started = false;
    await expect(gate.execute(async () => { started = true; })).resolves.toBe(false);
    expect(started).toBe(false);
  });

  it('reports cancellation to an in-flight async renderer creation', async () => {
    const gate = new WebGPURecoveryGate();
    let cancelledAtEnd = false;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const recovery = gate.execute(async isCancelled => {
      await barrier;
      cancelledAtEnd = isCancelled();
    });
    gate.cancel();
    release();
    await expect(recovery).resolves.toBe(false);
    expect(cancelledAtEnd).toBe(true);
  });
});
