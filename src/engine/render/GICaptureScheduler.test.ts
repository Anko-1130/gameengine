import { describe, expect, it, vi } from 'vitest';
import { GICaptureScheduler } from './GICaptureScheduler';

describe('GICaptureScheduler', () => {
  it('processes no more than the configured capture budget per frame', async () => {
    const scheduler = new GICaptureScheduler();
    const first = vi.fn(async () => 1);
    const second = vi.fn(async () => 2);
    const third = vi.fn(async () => 3);
    const a = scheduler.enqueue(first);
    const b = scheduler.enqueue(second);
    const c = scheduler.enqueue(third);

    expect(scheduler.pendingCount).toBe(3);
    expect(await scheduler.processFrame(2)).toBe(2);
    await expect(a).resolves.toBe(1);
    await expect(b).resolves.toBe(2);
    expect(scheduler.pendingCount).toBe(1);
    expect(third).not.toHaveBeenCalled();
    expect(await scheduler.processFrame()).toBe(1);
    await expect(c).resolves.toBe(3);
    scheduler.dispose();
  });

  it('rejects queued work on disposal and rejects invalid budgets', async () => {
    const scheduler = new GICaptureScheduler();
    const pending = scheduler.enqueue(async () => true);
    scheduler.dispose();
    await expect(pending).rejects.toThrow('disposed');
    await expect(scheduler.processFrame(0)).rejects.toThrow(RangeError);
  });

  it('isolates capture failures and continues the queue', async () => {
    const scheduler = new GICaptureScheduler();
    const failed = scheduler.enqueue(async () => { throw new Error('capture failed'); });
    const succeeded = scheduler.enqueue(async () => 'ok');
    await expect(scheduler.processFrame(2)).resolves.toBe(2);
    await expect(failed).rejects.toThrow('capture failed');
    await expect(succeeded).resolves.toBe('ok');
    scheduler.dispose();
  });
});
