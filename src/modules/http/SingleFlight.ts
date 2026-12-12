interface FlightEntry<T> {
  promise: Promise<T>;
  controller: AbortController;
  waiters: number;
}

/**
 * Request coalescer (single-flight) with ref-counted abort semantics:
 * - Concurrent callers for the same key share one upstream execution.
 * - If one caller aborts its AbortSignal, that caller rejects immediately while
 *   remaining waiters continue receiving the shared upstream result.
 * - Only when ALL waiters abort is the upstream AbortController aborted.
 */
export class SingleFlight {
  private flights = new Map<string, FlightEntry<unknown>>();
  private coalescedCount = 0;

  public async do<T>(
    key: string,
    fn: (signal: AbortSignal) => Promise<T>,
    callerSignal?: AbortSignal
  ): Promise<T> {
    if (callerSignal?.aborted) {
      throw callerSignal.reason instanceof Error
        ? callerSignal.reason
        : new Error('Request aborted');
    }

    let entry = this.flights.get(key) as FlightEntry<T> | undefined;
    if (entry) {
      this.coalescedCount += 1;
      entry.waiters += 1;
    } else {
      const controller = new AbortController();
      const created: FlightEntry<T> = {
        controller,
        waiters: 1,
        promise: Promise.resolve() as Promise<T>,
      };
      let upstreamPromise: Promise<T>;
      try {
        upstreamPromise = Promise.resolve(fn(controller.signal));
      } catch (syncErr) {
        upstreamPromise = Promise.reject(syncErr);
      }
      created.promise = upstreamPromise.finally(() => {
        if (this.flights.get(key) === created) {
          this.flights.delete(key);
        }
      });
      entry = created;
      this.flights.set(key, created);
    }

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const activeEntry = entry!;

      const cleanup = () => {
        if (callerSignal && onAbort) {
          callerSignal.removeEventListener('abort', onAbort);
        }
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
        if (activeEntry.waiters === 0) {
          activeEntry.controller.abort(
            callerSignal?.reason ?? new Error('All single-flight waiters aborted')
          );
        }
        reject(
          callerSignal?.reason instanceof Error
            ? callerSignal.reason
            : new Error('Request aborted')
        );
      };

      if (callerSignal) {
        callerSignal.addEventListener('abort', onAbort, { once: true });
      }

      activeEntry.promise.then(
        (val) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(val);
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        }
      );
    });
  }

  public getStats(): { inFlight: number; coalescedCount: number } {
    return {
      inFlight: this.flights.size,
      coalescedCount: this.coalescedCount,
    };
  }
}

interface PendingBatchItem<K, V> {
  key: string;
  item: K;
  resolvers: Array<{ resolve: (val: V | null) => void; reject: (err: unknown) => void }>;
}

/**
 * Micro-batcher that collects individual lookup items arriving within a short window
 * (`windowMs`) or up to `maxBatchSize`, executes a single upstream batch call, and
 * fans results back out to every waiting caller.
 */
export class MicroBatcher<K, V> {
  private readonly maxBatchSize: number;
  private readonly windowMs: number;
  private readonly keyOf: (item: K) => string;
  private readonly dispatchBatch: (items: K[]) => Promise<Map<string, V>>;

  private pending = new Map<string, PendingBatchItem<K, V>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private batchDispatchCount = 0;
  private totalItemsCount = 0;

  constructor(options: {
    maxBatchSize: number;
    windowMs?: number;
    keyOf: (item: K) => string;
    dispatchBatch: (items: K[]) => Promise<Map<string, V>>;
  }) {
    this.maxBatchSize = Math.max(1, options.maxBatchSize);
    this.windowMs = Math.max(0, options.windowMs ?? 25);
    this.keyOf = options.keyOf;
    this.dispatchBatch = options.dispatchBatch;
  }

  public load(item: K): Promise<V | null> {
    const key = this.keyOf(item);
    this.totalItemsCount += 1;

    return new Promise<V | null>((resolve, reject) => {
      let bucket = this.pending.get(key);
      if (!bucket) {
        bucket = { key, item, resolvers: [] };
        this.pending.set(key, bucket);
      }
      bucket.resolvers.push({ resolve, reject });

      if (this.pending.size >= this.maxBatchSize) {
        this.flush();
      } else if (!this.timer) {
        this.timer = setTimeout(() => this.flush(), this.windowMs);
      }
    });
  }

  public flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pending.size === 0) return;

    const entries = Array.from(this.pending.values()).slice(0, this.maxBatchSize);
    for (const e of entries) {
      this.pending.delete(e.key);
    }
    if (this.pending.size > 0 && !this.timer) {
      this.timer = setTimeout(() => this.flush(), this.windowMs);
    }

    this.batchDispatchCount += 1;
    const items = entries.map((e) => e.item);

    this.dispatchBatch(items).then(
      (resultMap) => {
        for (const entry of entries) {
          const val = resultMap.get(entry.key) ?? null;
          for (const r of entry.resolvers) r.resolve(val);
        }
      },
      (err) => {
        for (const entry of entries) {
          for (const r of entry.resolvers) r.reject(err);
        }
      }
    );
  }

  public getStats(): { batchDispatchCount: number; totalItemsCount: number } {
    return {
      batchDispatchCount: this.batchDispatchCount,
      totalItemsCount: this.totalItemsCount,
    };
  }
}

export const sharedSingleFlight = new SingleFlight();
