import type { ISourcerModule } from '../core/types.ts';
import { getSharedHubDatabase, type HubDatabase } from '../modules/db/HubDatabase.ts';
import {
  sharedAdaptiveHostLimiter,
  type AdaptiveHostLimiter,
} from '../modules/http/AdaptiveHostLimiter.ts';
import { getRecentParseIssues } from './schemas.ts';
import type {
  SourceCapabilities,
  SourceHealthReport,
  SourceHealthStatus,
  SourcePlugin,
  SourcePolicyConfig,
} from './types.ts';

const DEFAULT_SOURCE_META: Record<
  string,
  {
    displayName: string;
    hosts: string[];
    capabilities: SourceCapabilities;
    defaultMinDelayMs: number;
    defaultMaxConcurrency: number;
  }
> = {
  dlsite: {
    displayName: 'DLsite',
    hosts: ['www.dlsite.com', 'img.dlsite.jp'],
    capabilities: {
      directId: true,
      keywordSearch: true,
      artistCatalog: true,
      batchLookup: false,
      descriptionTrusted: true,
    },
    defaultMinDelayMs: 800,
    defaultMaxConcurrency: 2,
  },
  'e-hentai': {
    displayName: 'E-Hentai',
    hosts: ['e-hentai.org', 'api.e-hentai.org'],
    capabilities: {
      directId: true,
      keywordSearch: true,
      artistCatalog: true,
      batchLookup: true,
      descriptionTrusted: false,
    },
    defaultMinDelayMs: 1500,
    defaultMaxConcurrency: 1,
  },
  mangaupdates: {
    displayName: 'MangaUpdates',
    hosts: ['api.mangaupdates.com'],
    capabilities: {
      directId: true,
      keywordSearch: true,
      artistCatalog: true,
      batchLookup: false,
      descriptionTrusted: true,
    },
    defaultMinDelayMs: 500,
    defaultMaxConcurrency: 2,
  },
  nhentai: {
    displayName: 'nhentai',
    hosts: ['nhentai.net'],
    capabilities: {
      directId: true,
      keywordSearch: true,
      artistCatalog: true,
      batchLookup: false,
      descriptionTrusted: false,
    },
    defaultMinDelayMs: 1200,
    defaultMaxConcurrency: 1,
  },
  mangadex: {
    displayName: 'MangaDex',
    hosts: ['api.mangadex.org'],
    capabilities: {
      directId: true,
      keywordSearch: true,
      artistCatalog: true,
      batchLookup: false,
      descriptionTrusted: false, // Strictly excluded per AGENTS.md invariant #2
    },
    defaultMinDelayMs: 350,
    defaultMaxConcurrency: 3,
  },
};

const POLICY_KV_KEY = 'source_policies_v1';

/**
 * Self-describing Source plugin registry (Workstream C1/C8/C11).
 * Supports registering arbitrary new source plugins without closed unions,
 * persists non-secret enable/disable/polite policy flags in SQLite, and computes
 * live per-source health diagnostics from telemetry + circuit breaker + parse issues.
 */
export class SourceRegistry {
  private plugins = new Map<string, SourcePlugin>();
  private policies = new Map<string, SourcePolicyConfig>();
  private db: HubDatabase | null;
  private limiter: AdaptiveHostLimiter;

  constructor(options?: { db?: HubDatabase | null; limiter?: AdaptiveHostLimiter }) {
    this.db = options?.db !== undefined ? options.db : getSharedHubDatabase();
    this.limiter = options?.limiter ?? sharedAdaptiveHostLimiter;
    this.loadPersistedPolicies();
  }

  private loadPersistedPolicies(): void {
    if (!this.db) return;
    const saved = this.db.getKv<Record<string, SourcePolicyConfig>>(POLICY_KV_KEY);
    if (!saved || typeof saved !== 'object') return;
    for (const [id, policy] of Object.entries(saved)) {
      if (policy && typeof policy.enabled === 'boolean') {
        this.policies.set(id.toLowerCase(), policy);
      }
    }
  }

  private persistPolicies(): void {
    if (!this.db) return;
    const obj: Record<string, SourcePolicyConfig> = {};
    for (const [id, policy] of this.policies.entries()) {
      obj[id] = policy;
    }
    this.db.setKv(POLICY_KV_KEY, obj);
  }

  public registerPlugin(plugin: SourcePlugin, defaultPolicy?: Partial<SourcePolicyConfig>): void {
    const id = plugin.id.trim().toLowerCase();
    this.plugins.set(id, plugin);
    if (!this.policies.has(id)) {
      this.policies.set(id, {
        enabled: defaultPolicy?.enabled ?? true,
        minDelayMs: defaultPolicy?.minDelayMs ?? 500,
        maxConcurrency: defaultPolicy?.maxConcurrency ?? 2,
      });
    }
  }

  /**
   * Adapts any existing `ISourcerModule` into a self-describing `SourcePlugin`.
   */
  public registerSourcerModule(
    sourcer: ISourcerModule,
    overrides?: {
      displayName?: string;
      hosts?: string[];
      capabilities?: Partial<SourceCapabilities>;
      minDelayMs?: number;
      maxConcurrency?: number;
    }
  ): SourcePlugin {
    const id = sourcer.name.trim().toLowerCase();
    const defaults = DEFAULT_SOURCE_META[id];
    const plugin: SourcePlugin = {
      id,
      displayName: overrides?.displayName ?? defaults?.displayName ?? sourcer.name,
      priority: sourcer.priority,
      hosts: overrides?.hosts ?? defaults?.hosts ?? [],
      capabilities: {
        directId: overrides?.capabilities?.directId ?? defaults?.capabilities.directId ?? true,
        keywordSearch:
          overrides?.capabilities?.keywordSearch ?? defaults?.capabilities.keywordSearch ?? true,
        artistCatalog:
          overrides?.capabilities?.artistCatalog ?? defaults?.capabilities.artistCatalog ?? false,
        batchLookup:
          overrides?.capabilities?.batchLookup ?? defaults?.capabilities.batchLookup ?? false,
        descriptionTrusted:
          id === 'mangadex'
            ? false
            : (overrides?.capabilities?.descriptionTrusted ??
              defaults?.capabilities.descriptionTrusted ??
              false),
      },
      sourcer,
      canHandle: (q) => sourcer.canHandle(q),
      resolve: (q) => sourcer.resolve(q),
    };

    this.registerPlugin(plugin, {
      enabled: true,
      minDelayMs: overrides?.minDelayMs ?? defaults?.defaultMinDelayMs ?? 500,
      maxConcurrency: overrides?.maxConcurrency ?? defaults?.defaultMaxConcurrency ?? 2,
    });
    return plugin;
  }

  public listPlugins(): SourcePlugin[] {
    return Array.from(this.plugins.values()).sort((a, b) => a.priority - b.priority);
  }

  public getPlugin(id: string): SourcePlugin | undefined {
    return this.plugins.get(id.trim().toLowerCase());
  }

  public getPolicy(id: string): SourcePolicyConfig {
    const key = id.trim().toLowerCase();
    return (
      this.policies.get(key) ?? {
        enabled: true,
        minDelayMs: 500,
        maxConcurrency: 2,
      }
    );
  }

  public isEnabled(id: string): boolean {
    return this.getPolicy(id).enabled;
  }

  public updatePolicy(id: string, patch: Partial<SourcePolicyConfig>): SourcePolicyConfig {
    const key = id.trim().toLowerCase();
    const current = this.getPolicy(key);
    const updated: SourcePolicyConfig = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      minDelayMs:
        typeof patch.minDelayMs === 'number' && Number.isFinite(patch.minDelayMs)
          ? Math.max(0, Math.min(30_000, Math.round(patch.minDelayMs)))
          : current.minDelayMs,
      maxConcurrency:
        typeof patch.maxConcurrency === 'number' && Number.isFinite(patch.maxConcurrency)
          ? Math.max(1, Math.min(8, Math.round(patch.maxConcurrency)))
          : current.maxConcurrency,
    };
    this.policies.set(key, updated);
    this.persistPolicies();
    return updated;
  }

  public isSourceCircuitOpen(id: string): boolean {
    const plugin = this.getPlugin(id);
    if (!plugin) return false;
    return plugin.hosts.some((h) => this.limiter.isCircuitOpen(h));
  }

  public getHealthReports(windowMs = 24 * 60 * 60 * 1000): SourceHealthReport[] {
    const telemetryList = this.db ? this.db.getSourceTelemetry(windowMs) : [];
    const telemetryBySource = new Map(telemetryList.map((t) => [t.source.toLowerCase(), t]));
    const limiterSnapshots = this.limiter.getSnapshots();
    const limiterByHost = new Map(limiterSnapshots.map((s) => [s.host.toLowerCase(), s]));
    const parseIssues = getRecentParseIssues(100);

    return this.listPlugins().map((plugin) => {
      const policy = this.getPolicy(plugin.id);
      const t = telemetryBySource.get(plugin.id) ?? {
        source: plugin.id,
        totalCalls: 0,
        okCalls: 0,
        errorCalls: 0,
        rateLimitedCalls: 0,
        cacheHits: 0,
        cacheHitRate: 0,
        avgDurationMs: 0,
        p95DurationMs: 0,
        lastCallAt: null,
      };

      const hostSnaps = plugin.hosts
        .map((h) => limiterByHost.get(h.toLowerCase()))
        .filter((s): s is NonNullable<typeof s> => Boolean(s));
      const worstSnap =
        hostSnaps.find((s) => s.circuitState === 'open') ??
        hostSnaps.find((s) => s.cooldownRemainingMs > 0) ??
        hostSnaps[0];

      const issuesCount = parseIssues.filter((i) => i.source.toLowerCase() === plugin.id).length;

      let status: SourceHealthStatus = 'healthy';
      if (!policy.enabled) {
        status = 'disabled';
      } else if (worstSnap?.circuitState === 'open') {
        status = 'down';
      } else if (
        (worstSnap?.cooldownRemainingMs ?? 0) > 0 ||
        (t.totalCalls >= 3 && t.rateLimitedCalls / t.totalCalls >= 0.25)
      ) {
        status = 'rate-limited';
      } else if (issuesCount >= 3) {
        status = 'breaking-change-suspected';
      } else if (t.totalCalls >= 4 && t.errorCalls / t.totalCalls >= 0.35) {
        status = 'degraded';
      }

      return {
        id: plugin.id,
        displayName: plugin.displayName,
        priority: plugin.priority,
        hosts: plugin.hosts,
        enabled: policy.enabled,
        status,
        capabilities: plugin.capabilities,
        telemetry: {
          totalCalls: t.totalCalls,
          okCalls: t.okCalls,
          errorCalls: t.errorCalls,
          rateLimitedCalls: t.rateLimitedCalls,
          cacheHits: t.cacheHits,
          cacheHitRate: t.cacheHitRate,
          avgDurationMs: t.avgDurationMs,
          p95DurationMs: t.p95DurationMs,
          lastCallAt: t.lastCallAt,
        },
        limiter: {
          circuitState: worstSnap?.circuitState ?? 'closed',
          currentDelayMs: worstSnap?.currentDelayMs ?? policy.minDelayMs,
          consecutiveFailures: worstSnap?.consecutiveFailures ?? 0,
          cooldownRemainingMs: worstSnap?.cooldownRemainingMs ?? 0,
          circuitRemainingMs: worstSnap?.circuitRemainingMs ?? 0,
        },
        recentParseIssuesCount: issuesCount,
      };
    });
  }
}

export const sharedSourceRegistry = new SourceRegistry();
