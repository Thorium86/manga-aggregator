import type { ISourcerModule, ParsedQuery, SourcerResult } from '../core/types.ts';

export type SourceHealthStatus =
  | 'healthy'
  | 'degraded'
  | 'rate-limited'
  | 'down'
  | 'breaking-change-suspected'
  | 'disabled';

export interface SourceCapabilities {
  directId: boolean;
  keywordSearch: boolean;
  artistCatalog: boolean;
  batchLookup: boolean;
  /** Strictly false for MangaDex per AGENTS.md invariant #2. */
  descriptionTrusted: boolean;
}

export interface SourcePolicyConfig {
  enabled: boolean;
  minDelayMs: number;
  maxConcurrency: number;
  politeMode?: boolean;
}

export interface SourcePlugin {
  readonly id: string;
  readonly displayName: string;
  readonly priority: number;
  readonly hosts: readonly string[];
  readonly capabilities: SourceCapabilities;
  readonly sourcer: ISourcerModule;
  canHandle(query: ParsedQuery): boolean;
  resolve(query: ParsedQuery): Promise<SourcerResult | null>;
}

export interface SourceHealthReport {
  id: string;
  displayName: string;
  priority: number;
  hosts: readonly string[];
  enabled: boolean;
  status: SourceHealthStatus;
  capabilities: SourceCapabilities;
  telemetry: {
    totalCalls: number;
    okCalls: number;
    errorCalls: number;
    rateLimitedCalls: number;
    cacheHits: number;
    cacheHitRate: number;
    avgDurationMs: number;
    p95DurationMs: number;
    lastCallAt: number | null;
  };
  limiter: {
    circuitState: 'closed' | 'open' | 'half-open';
    currentDelayMs: number;
    consecutiveFailures: number;
    cooldownRemainingMs: number;
    circuitRemainingMs: number;
  };
  recentParseIssuesCount: number;
}
