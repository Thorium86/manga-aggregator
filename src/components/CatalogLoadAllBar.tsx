import {
  AlertTriangle,
  CheckCircle2,
  DownloadCloud,
  Loader2,
  RefreshCw,
  Square,
  X,
} from 'lucide-react';
import type { CatalogLoadAllState } from '../modules/pipeline/CatalogLoadAll';

interface CatalogLoadAllBarProps {
  state: CatalogLoadAllState;
  hasMorePages: boolean;
  onStop: () => void;
  onRetryFailed: () => void;
  onReloadAll: () => void;
  onDismiss: () => void;
}

export function CatalogLoadAllBar({
  state,
  hasMorePages,
  onStop,
  onRetryFailed,
  onReloadAll,
  onDismiss,
}: CatalogLoadAllBarProps) {
  if (state.phase === 'idle') return null;

  const isRunning = state.phase === 'paging' || state.phase === 'hydrating';
  const processed = state.completedTargets + state.failedTargets;
  const pct =
    state.totalTargets > 0
      ? Math.min(100, Math.round((processed / state.totalTargets) * 100))
      : state.phase === 'paging'
        ? 12
        : 100;

  return (
    <section
      aria-live="polite"
      className="bg-panel border border-line rounded-lg px-4 py-3 space-y-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {isRunning ? (
            <Loader2 className="w-4 h-4 animate-spin text-accent shrink-0" />
          ) : state.phase === 'cancelled' ? (
            <AlertTriangle className="w-4 h-4 text-warn shrink-0" />
          ) : state.failedTargets > 0 ? (
            <AlertTriangle className="w-4 h-4 text-warn shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-ok shrink-0" />
          )}

          <span className="font-semibold text-fg">
            {state.phase === 'paging'
              ? `Loading remaining catalog pages (${state.pagesFetched} fetched)...`
              : state.phase === 'hydrating'
                ? 'Loading metadata & pulling chapter material'
                : state.phase === 'cancelled'
                  ? 'Load All paused'
                  : 'All metadata & chapter material loaded'}
          </span>

          {state.totalTargets > 0 && (
            <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
              {state.completedTargets}/{state.totalTargets} loaded
            </span>
          )}

          {state.chaptersPulled > 0 && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium rounded bg-emerald-50 dark:bg-emerald-950/35 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-900/50 tabular-nums">
              <DownloadCloud className="w-3 h-3" />
              <span>
                {state.chaptersPulled} material {state.chaptersPulled === 1 ? 'chapter' : 'chapters'} pulled
              </span>
            </span>
          )}

          {state.pagesFetched > 0 && state.phase !== 'paging' && (
            <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              · +{state.pagesFetched} extra {state.pagesFetched === 1 ? 'page' : 'pages'}
            </span>
          )}

          {state.failedTargets > 0 && (
            <span className="text-[11px] font-medium text-danger tabular-nums">
              · {state.failedTargets} failed
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isRunning ? (
            <button
              type="button"
              onClick={onStop}
              className="h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded border border-rose-300 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/35 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/55 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>Stop</span>
            </button>
          ) : (
            <>
              {state.failedTargets > 0 && (
                <button
                  type="button"
                  onClick={onRetryFailed}
                  className="h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 text-warn hover:bg-amber-100 dark:hover:bg-amber-950/55 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Retry Failed ({state.failedTargets})</span>
                </button>
              )}
              <button
                type="button"
                onClick={onReloadAll}
                className="h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded border border-line bg-raised text-slate-700 dark:text-slate-200 hover:bg-hover transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3 h-3" />
                <span>{hasMorePages ? 'Load Remaining & Refresh' : 'Reload All'}</span>
              </button>
              <button
                type="button"
                onClick={onDismiss}
                aria-label="Dismiss Load All status"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Progress bar */}
      <div className="w-full h-1.5 rounded-full bg-raised overflow-hidden">
        <div
          className={`h-full transition-all duration-300 ${
            state.phase === 'cancelled'
              ? 'bg-warn'
              : state.phase === 'completed' && state.failedTargets === 0
                ? 'bg-ok'
                : 'bg-accent'
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>

      {/* Currently active titles or error note */}
      {isRunning && state.activeTitles.length > 0 && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
          Pulling now:{' '}
          <span className="text-slate-700 dark:text-slate-300 font-medium">
            {state.activeTitles.join(' · ')}
          </span>
        </p>
      )}
      {state.errorSummary && (
        <p className="text-[11px] text-danger">{state.errorSummary}</p>
      )}
    </section>
  );
}
