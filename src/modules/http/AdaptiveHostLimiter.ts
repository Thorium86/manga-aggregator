export type RequestPriority = 'interactive' | 'background';
export type CircuitState = 'closed' | 'open' | 'half-open';

export class CircuitOpenError extends Error {
  public readonly host: string;
  public readonly retryAfterMs: number;

  constructor(host: string, retryAfterMs: number) {
    super(`Circuit breaker is open for host "${host}" (retry in ${Math.ceil(retryAfterMs / 1000)}s).`);
    this.name = 'CircuitOpenError';
    this.host = host;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface HostLimiterSnapshot {
  host: string;
  circuitState: CircuitState;
  currentDelayMs: number;
  consecutiveFailures: number;
  inFlight: number;
  queuedInteractive: number;
  queuedBackground: number;
  cooldownRemainingMs: number;
  circuitRemainingMs: number;
  totalRequests: number;
  totalRateLimits: number;
}

interface QueuedWaiter {
  priority: RequestPriority;
  resolve: () => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

interface HostRuntimeState {
  minDelayMs: number;
  maxDelayMs: number;
  currentDelayMs: number;
  maxConcurrency: number;
  inFlight: number;
  nextAllowedAt: number;
  cooldownUntil: number;
  consecutiveFailures: number;
  circuitState: CircuitState;
  circuitOpenUntil: number;
  halfOpenProbeInFlight: boolean;
  interactiveQueue: QueuedWaiter[];
  backgroundQueue: QueuedWaiter[];
  draining: boolean;
  totalRequests: number;
  totalRateLimits: number;
}

export interface HostLimiterPolicy {
  minDelayMs?: number;
  maxDelayMs?: number;
  maxConcurrency?: number;
  failureThreshold?: number;
  circuitResetMs?: number;
}

/**
 * Parses an HTTP `Retry-After` header supporting both delta-seconds (e.g. `"15"`)
 * and HTTP-date strings (e.g. `"Wed, 21 Oct 2026 07:28:00 GMT"`).
 */
export function parseRetryAfterMs(headerValue: string | null | undefined, nowMs = Date.now()): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? Math.min(300_000, Math.round(secs * 1000)) : null;
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - nowMs;
    return delta > 0 ? Math.min(300_000, delta) : 0;
  }

  return null;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Aborted'));
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Adaptive per-host AIMD limiter with:
 * - Priority scheduling (`interactive` ahead of `background`)
 * - Multiplicative backoff on 429/5xx + `Retry-After` adherence + additive recovery on success
 * - Per-host circuit breaker (`closed -> open -> half-open`) with fast-fail `CircuitOpenError`
 */
export class AdaptiveHostLimiter {
  private hosts = new Map<string, HostRuntimeState>();
  private readonly failureThreshold: number;
  private readonly circuitResetMs: number;
  private politeMultiplier = 1;

  constructor(options?: { failureThreshold?: number; circuitResetMs?: number }) {
    this.failureThreshold = options?.failureThreshold ?? 5;
    this.circuitResetMs = options?.circuitResetMs ?? 30_000;
  }

  public setPoliteMode(enabled: boolean): void {
    this.politeMultiplier = enabled ? 2 : 1;
  }

  public isPoliteMode(): boolean {
    return this.politeMultiplier > 1;
  }

  private getOrCreate(hostKey: string, policy?: HostLimiterPolicy): HostRuntimeState {
    const key = hostKey.trim().toLowerCase() || 'default';
    let state = this.hosts.get(key);
    if (!state) {
      const minDelay = Math.max(0, policy?.minDelayMs ?? 250);
      state = {
        minDelayMs: minDelay,
        maxDelayMs: Math.max(minDelay, policy?.maxDelayMs ?? 15_000),
        currentDelayMs: minDelay,
        maxConcurrency: Math.max(1, policy?.maxConcurrency ?? 2),
        inFlight: 0,
        nextAllowedAt: 0,
        cooldownUntil: 0,
        consecutiveFailures: 0,
        circuitState: 'closed',
        circuitOpenUntil: 0,
        halfOpenProbeInFlight: false,
        interactiveQueue: [],
        backgroundQueue: [],
        draining: false,
        totalRequests: 0,
        totalRateLimits: 0,
      };
      this.hosts.set(key, state);
    }
    return state;
  }

  public isCircuitOpen(hostKey: string, now = Date.now()): boolean {
    const state = this.hosts.get(hostKey.trim().toLowerCase());
    if (!state) return false;
    if (state.circuitState === 'open' && now < state.circuitOpenUntil) {
      return true;
    }
    return false;
  }

  public async execute<T>(
    hostKey: string,
    task: () => Promise<T>,
    options?: {
      priority?: RequestPriority;
      policy?: HostLimiterPolicy;
      signal?: AbortSignal;
    }
  ): Promise<T> {
    const key = hostKey.trim().toLowerCase() || 'default';
    const state = this.getOrCreate(key, options?.policy);
    const now = Date.now();

    // Circuit breaker check
    if (state.circuitState === 'open') {
      if (now < state.circuitOpenUntil) {
        throw new CircuitOpenError(key, state.circuitOpenUntil - now);
      }
      state.circuitState = 'half-open';
      state.halfOpenProbeInFlight = false;
    }

    if (state.circuitState === 'half-open') {
      if (state.halfOpenProbeInFlight) {
        throw new CircuitOpenError(key, 1000);
      }
      state.halfOpenProbeInFlight = true;
    }

    await this.acquireSlot(state, options?.priority ?? 'interactive', options?.signal);
    state.totalRequests += 1;

    try {
      const result = await task();
      this.recordSuccess(key);
      return result;
    } catch (err) {
      const status =
        typeof (err as { status?: unknown; response?: { status?: unknown } })?.status === 'number'
          ? (err as { status: number }).status
          : typeof (err as { response?: { status?: unknown } })?.response?.status === 'number'
            ? (err as { response: { status: number } }).response.status
            : undefined;
      const retryAfter =
        (err as { response?: { headers?: Record<string, string> } })?.response?.headers?.[
          'retry-after'
        ];
      if (status === undefined || status === 429 || status >= 500) {
        this.recordFailure(key, status, retryAfter);
      } else {
        // 4xx (non-429) is an application/not-found response, not upstream health failure
        this.recordSuccess(key);
      }
      throw err;
    } finally {
      state.inFlight = Math.max(0, state.inFlight - 1);
      if (state.circuitState === 'half-open') {
        state.halfOpenProbeInFlight = false;
      }
      this.pumpQueue(state);
    }
  }

  private acquireSlot(
    state: HostRuntimeState,
    priority: RequestPriority,
    signal?: AbortSignal
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'));
        return;
      }
      const waiter: QueuedWaiter = { priority, resolve, reject, signal };
      if (signal) {
        const onAbort = () => {
          this.removeWaiter(state, waiter);
          reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'));
        };
        waiter.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }

      if (priority === 'interactive') {
        state.interactiveQueue.push(waiter);
      } else {
        state.backgroundQueue.push(waiter);
      }
      this.pumpQueue(state);
    });
  }

  private removeWaiter(state: HostRuntimeState, waiter: QueuedWaiter): void {
    const queue =
      waiter.priority === 'interactive' ? state.interactiveQueue : state.backgroundQueue;
    const idx = queue.indexOf(waiter);
    if (idx !== -1) queue.splice(idx, 1);
  }

  private pumpQueue(state: HostRuntimeState): void {
    if (state.draining) return;
    state.draining = true;

    const drain = async () => {
      try {
        while (state.inFlight < state.maxConcurrency) {
          const next = state.interactiveQueue.shift() ?? state.backgroundQueue.shift();
          if (!next) break;
          if (next.signal?.aborted) continue;

          const now = Date.now();
          const earliest = Math.max(state.nextAllowedAt, state.cooldownUntil);
          const waitMs = earliest - now;
          if (waitMs > 0) {
            try {
              await sleepAbortable(waitMs, next.signal);
            } catch {
              continue;
            }
          }

          if (next.signal?.aborted) continue;
          if (next.signal && next.onAbort) {
            next.signal.removeEventListener('abort', next.onAbort);
          }

          const effectiveDelay = Math.round(state.currentDelayMs * this.politeMultiplier);
          state.nextAllowedAt = Date.now() + effectiveDelay;
          state.inFlight += 1;
          next.resolve();
        }
      } finally {
        state.draining = false;
        if (
          state.inFlight < state.maxConcurrency &&
          (state.interactiveQueue.length > 0 || state.backgroundQueue.length > 0)
        ) {
          this.pumpQueue(state);
        }
      }
    };

    void drain();
  }

  public recordSuccess(hostKey: string): void {
    const state = this.hosts.get(hostKey.trim().toLowerCase());
    if (!state) return;
    state.consecutiveFailures = 0;
    state.circuitState = 'closed';
    state.circuitOpenUntil = 0;
    // Additive decrease of delay (AIMD recovery toward minDelayMs)
    state.currentDelayMs = Math.max(
      state.minDelayMs,
      Math.round(state.currentDelayMs * 0.85)
    );
  }

  public recordFailure(hostKey: string, status?: number, retryAfterHeader?: string | null): void {
    const state = this.hosts.get(hostKey.trim().toLowerCase());
    if (!state) return;

    state.consecutiveFailures += 1;
    if (status === 429) {
      state.totalRateLimits += 1;
    }

    // Multiplicative increase of delay
    const baseBump = Math.max(state.currentDelayMs * 2, state.minDelayMs * 2, 500);
    state.currentDelayMs = Math.min(state.maxDelayMs, baseBump);

    const retryMs = parseRetryAfterMs(retryAfterHeader);
    if (retryMs !== null && retryMs > 0) {
      state.cooldownUntil = Math.max(state.cooldownUntil, Date.now() + retryMs);
    } else if (status === 429) {
      state.cooldownUntil = Math.max(state.cooldownUntil, Date.now() + state.currentDelayMs);
    }

    if (state.consecutiveFailures >= this.failureThreshold) {
      state.circuitState = 'open';
      state.circuitOpenUntil = Date.now() + Math.max(this.circuitResetMs, retryMs ?? 0);
    }
  }

  public getSnapshots(now = Date.now()): HostLimiterSnapshot[] {
    const out: HostLimiterSnapshot[] = [];
    for (const [host, s] of this.hosts.entries()) {
      const circuitRemainingMs =
        s.circuitState === 'open' ? Math.max(0, s.circuitOpenUntil - now) : 0;
      const effectiveState: CircuitState =
        s.circuitState === 'open' && circuitRemainingMs === 0 ? 'half-open' : s.circuitState;
      out.push({
        host,
        circuitState: effectiveState,
        currentDelayMs: Math.round(s.currentDelayMs * this.politeMultiplier),
        consecutiveFailures: s.consecutiveFailures,
        inFlight: s.inFlight,
        queuedInteractive: s.interactiveQueue.length,
        queuedBackground: s.backgroundQueue.length,
        cooldownRemainingMs: Math.max(0, s.cooldownUntil - now),
        circuitRemainingMs,
        totalRequests: s.totalRequests,
        totalRateLimits: s.totalRateLimits,
      });
    }
    return out.sort((a, b) => a.host.localeCompare(b.host));
  }

  public reset(hostKey?: string): void {
    if (hostKey) {
      this.hosts.delete(hostKey.trim().toLowerCase());
      return;
    }
    this.hosts.clear();
  }
}

export const sharedAdaptiveHostLimiter = new AdaptiveHostLimiter();
