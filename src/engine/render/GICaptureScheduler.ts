export interface GICaptureRequest {
  id: number;
  execute: () => Promise<unknown>;
}

/** Limits expensive cubemap captures to a predictable number per rendered frame. */
export class GICaptureScheduler {
  private readonly queue: Array<{
    id: number;
    execute: () => Promise<unknown>;
    resolve: (value: unknown) => void;
    reject: (reason: unknown) => void;
  }> = [];
  private nextId = 1;
  private disposed = false;
  private processing = false;

  get pendingCount(): number {
    return this.queue.length;
  }

  enqueue<T>(execute: () => Promise<T>): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('GI capture scheduler is disposed.'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        id,
        execute,
        resolve: value => resolve(value as T),
        reject,
      });
    });
  }

  async processFrame(maxCaptures = 1): Promise<number> {
    if (!Number.isInteger(maxCaptures) || maxCaptures < 1 || maxCaptures > 8) {
      throw new RangeError('GI capture budget must be an integer from 1 to 8.');
    }
    if (this.disposed || this.processing) return 0;
    this.processing = true;
    let processed = 0;
    try {
      while (!this.disposed && processed < maxCaptures && this.queue.length > 0) {
        const request = this.queue.shift()!;
        try {
          request.resolve(await request.execute());
        } catch (error) {
          request.reject(error);
        }
        processed++;
      }
    } finally {
      this.processing = false;
    }
    return processed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const error = new Error('GI capture scheduler was disposed before the request ran.');
    for (const request of this.queue.splice(0)) request.reject(error);
  }
}
