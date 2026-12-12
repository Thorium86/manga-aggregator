import http from 'node:http';
import https from 'node:https';
import { safeLookup } from './ssrfGuard.ts';

/**
 * Shared HTTP/HTTPS Keep-Alive agents reused across all sourcer Axios instances
 * to avoid repeated TCP/TLS handshakes on multi-page discovery and product fetches.
 * Uses `safeLookup` to prevent DNS-rebinding SSRF to loopback/private/link-local IPs.
 */
export const sharedHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 16,
  maxFreeSockets: 8,
  lookup: safeLookup as http.AgentOptions['lookup'],
});

export const sharedHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 16,
  maxFreeSockets: 8,
  lookup: safeLookup as https.AgentOptions['lookup'],
});

interface HostSlotState {
  tail: Promise<void>;
  nextAllowedAt: number;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * FIFO per-host throttle queue that guarantees a strict minimum interval between
 * outbound request starts to the same host, eliminating read-then-sleep races
 * when multiple concurrent callers target the same sourcer.
 */
export class HostThrottleQueue {
  private hosts = new Map<string, HostSlotState>();

  /**
   * Reserves the next execution slot for `hostKey` respecting `minDelayMs`,
   * then invokes `task` once the slot opens.
   */
  public async schedule<T>(
    hostKey: string,
    minDelayMs: number,
    task: () => Promise<T>
  ): Promise<T> {
    const key = hostKey.trim().toLowerCase() || 'default';
    const interval = Math.max(0, Math.floor(minDelayMs));

    let state = this.hosts.get(key);
    if (!state) {
      state = { tail: Promise.resolve(), nextAllowedAt: 0 };
      this.hosts.set(key, state);
    }

    // Chain strictly onto the host's previous reservation promise so concurrent callers
    // acquire monotonically increasing start times without ever firing simultaneously.
    const previousTail = state.tail;
    let releaseTurn!: () => void;
    const currentTurn = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    state.tail = previousTail.then(() => currentTurn);

    await previousTail;
    try {
      const now = Date.now();
      const waitMs = state.nextAllowedAt - now;
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      state.nextAllowedAt = Date.now() + interval;
    } finally {
      releaseTurn();
    }

    return task();
  }

  /** Resets host timers (useful in isolated unit tests). */
  public reset(hostKey?: string): void {
    if (hostKey) {
      this.hosts.delete(hostKey.trim().toLowerCase());
      return;
    }
    this.hosts.clear();
  }
}

/** Shared global per-host throttle queue used by all metadata sourcers. */
export const sharedHostThrottleQueue = new HostThrottleQueue();
