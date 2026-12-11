import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  FolderDown,
  Layers,
  Loader2,
  RefreshCw,
  ScrollText,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { useWorkbench } from '../state/WorkbenchContext';
import { isJobActive, type WorkbenchJob } from '../state/jobsTypes';
import { Badge, Button, IconButton, ResizeHandle } from '../ui';

const JOB_KIND_ICON: Record<WorkbenchJob['kind'], React.ComponentType<{ className?: string }>> = {
  pipeline: Upload,
  batch: Layers,
  'load-all': RefreshCw,
  'local-download': FolderDown,
};

export const JobsListPanel: React.FC<{ compact?: boolean; jobs?: WorkbenchJob[] }> = ({
  compact = false,
  jobs: jobsProp,
}) => {
  const { jobs: contextJobs, removeJob, dismissFinishedJobs } = useWorkbench();
  const jobs = jobsProp ?? contextJobs;
  const [expandedBatchIds, setExpandedBatchIds] = useState<Set<string>>(new Set());

  const toggleExpand = (id: string) => {
    setExpandedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (jobs.length === 0) {
    return (
      <div className="px-4 py-6 text-center text-[12px] text-fg-faint">
        No active or recent jobs. Batch uploads, single-title uploads, catalog load-all, and local downloads appear here.
      </div>
    );
  }

  return (
    <div className="divide-y divide-line">
      <div className="px-3 py-1.5 bg-raised flex items-center justify-between text-[11px] text-fg-muted">
        <span className="tabular-nums">{jobs.length} tracked job{jobs.length === 1 ? '' : 's'}</span>
        {jobs.some((j) => !isJobActive(j.status)) && (
          <button
            type="button"
            onClick={dismissFinishedJobs}
            className="text-fg-muted hover:text-fg hover:underline cursor-pointer"
          >
            Dismiss finished
          </button>
        )}
      </div>

      {jobs.map((job) => {
        const Icon = JOB_KIND_ICON[job.kind];
        const active = isJobActive(job.status);
        const pct =
          job.totalUnits > 0
            ? Math.min(100, Math.round((job.completedUnits / job.totalUnits) * 100))
            : active
              ? 15
              : 100;
        const expanded = expandedBatchIds.has(job.id);
        const hasExpandable = Boolean(job.batchItems?.length || job.localDownload?.logs?.length);

        const tone =
          job.status === 'completed'
            ? 'ok'
            : job.status === 'failed' || job.status === 'completed_with_errors'
              ? 'danger'
              : job.status === 'cancelled'
                ? 'warn'
                : 'run';

        return (
          <div key={job.id} className="px-3 py-2 bg-panel space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                {hasExpandable && (
                  <button
                    type="button"
                    aria-label={expanded ? 'Collapse job details' : 'Expand job details'}
                    onClick={() => toggleExpand(job.id)}
                    className="p-0.5 text-fg-faint hover:text-fg rounded cursor-pointer"
                  >
                    {expanded ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
                <Icon
                  className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-run' : 'text-fg-muted'}`}
                />
                <span className="text-[12px] font-medium text-fg truncate">{job.title}</span>
                <Badge
                  tone={tone}
                  icon={
                    active ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : job.status === 'completed' ? (
                      <CheckCircle2 className="w-3 h-3" />
                    ) : job.status === 'failed' || job.status === 'completed_with_errors' ? (
                      <XCircle className="w-3 h-3" />
                    ) : undefined
                  }
                >
                  {job.status.replace(/_/g, ' ')}
                </Badge>
                <span className="text-[11px] font-mono tabular-nums text-fg-muted shrink-0">
                  {job.completedUnits}/{job.totalUnits} ({pct}%)
                </span>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {job.onOpenOwner && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={job.onOpenOwner}
                    icon={<ExternalLink className="w-3 h-3" />}
                  >
                    Open
                  </Button>
                )}
                {active && job.onCancel && (
                  <Button variant="danger" size="sm" onClick={job.onCancel}>
                    Cancel
                  </Button>
                )}
                {!active &&
                  (job.status === 'failed' || job.status === 'completed_with_errors') &&
                  job.onRetryFailed && (
                    <Button variant="secondary" size="sm" onClick={job.onRetryFailed}>
                      Retry failed
                    </Button>
                  )}
                {!active && (
                  <IconButton
                    label={`Dismiss ${job.title}`}
                    size="sm"
                    onClick={() => removeJob(job.id)}
                  >
                    <X className="w-3.5 h-3.5" />
                  </IconButton>
                )}
              </div>
            </div>

            <div className="h-1.5 w-full rounded bg-inset overflow-hidden">
              <div
                style={{ width: `${pct}%` }}
                className={`h-full transition-[width] duration-150 ${
                  tone === 'ok'
                    ? 'bg-ok'
                    : tone === 'danger'
                      ? 'bg-danger'
                      : tone === 'warn'
                        ? 'bg-warn'
                        : 'bg-accent'
                }`}
              />
            </div>

            {(job.currentStep || job.error) && (
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-fg-muted truncate">{job.currentStep}</span>
                {job.error && <span className="text-danger truncate">{job.error}</span>}
              </div>
            )}

            {expanded && job.batchItems && job.batchItems.length > 0 && (
              <div
                className={`mt-1.5 border border-line rounded bg-inset divide-y divide-line/60 overflow-y-auto ${
                  compact ? 'max-h-36' : 'max-h-80'
                }`}
              >
                {job.batchItems.map((item) => (
                  <div
                    key={item.itemId}
                    className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="text-fg truncate flex-1">{item.title}</span>
                    <span className="font-mono tabular-nums text-fg-muted shrink-0">
                      {item.chaptersUploaded}/{item.chaptersTotal} ch
                    </span>
                    <Badge
                      tone={
                        item.stage === 'completed'
                          ? 'ok'
                          : item.stage === 'failed'
                            ? 'danger'
                            : item.stage === 'cancelled' || item.stage === 'partial'
                              ? 'warn'
                              : 'run'
                      }
                    >
                      {item.stage}
                    </Badge>
                    {(item.stage === 'queued' ||
                      item.stage === 'resolving' ||
                      item.stage === 'creating-entry' ||
                      item.stage === 'uploading-chapters') &&
                      job.onCancelItem && (
                        <button
                          type="button"
                          onClick={() => job.onCancelItem?.(item.itemId)}
                          className="text-danger hover:underline cursor-pointer"
                        >
                          Cancel
                        </button>
                      )}
                  </div>
                ))}
              </div>
            )}

            {expanded && job.localDownload?.logs && job.localDownload.logs.length > 0 && (
              <div className="mt-1.5 border border-line rounded bg-inset p-2 font-mono text-[11px] text-fg-muted max-h-40 overflow-y-auto space-y-0.5">
                {job.localDownload.logs.slice(-30).map((entry, i) => (
                  <div
                    key={`${entry.at}-${i}`}
                    className={`truncate ${
                      entry.level === 'error'
                        ? 'text-danger'
                        : entry.level === 'warn'
                          ? 'text-warn'
                          : entry.level === 'success'
                            ? 'text-ok'
                            : 'text-fg-muted'
                    }`}
                  >
                    {entry.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

export const BottomDock: React.FC = () => {
  const {
    layout,
    updateLayout,
    toggleBottomDock,
    activeJobCount,
    failedJobCount,
    jobs,
    activityLog,
    clearActivityLog,
    problems,
  } = useWorkbench();

  const summaryText =
    activeJobCount > 0
      ? `${activeJobCount} running${failedJobCount > 0 ? ` · ${failedJobCount} failed` : ''}`
      : failedJobCount > 0
        ? `${failedJobCount} failed`
        : jobs.length > 0
          ? `${jobs.length} finished`
          : 'Idle';

  return (
    <section
      aria-label="Bottom workbench dock"
      className="shrink-0 bg-panel border-t border-line flex flex-col"
    >
      {layout.bottomDockOpen && (
        <ResizeHandle
          orientation="horizontal"
          ariaLabel="Resize bottom dock"
          onDelta={(delta) =>
            updateLayout({
              bottomDockHeight: Math.max(140, Math.min(460, layout.bottomDockHeight - delta)),
            })
          }
        />
      )}

      {/* Always-visible dock strip */}
      <div className="h-8 px-2 bg-raised border-b border-line/70 flex items-center justify-between gap-2 text-[12px] shrink-0">
        <div role="tablist" aria-label="Bottom dock tabs" className="flex items-center gap-1">
          <button
            type="button"
            role="tab"
            aria-selected={layout.bottomDockOpen && layout.bottomDockTab === 'jobs'}
            onClick={() => toggleBottomDock('jobs')}
            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded text-[12px] font-medium cursor-pointer transition-colors ${
              layout.bottomDockOpen && layout.bottomDockTab === 'jobs'
                ? 'bg-panel text-fg border border-line'
                : 'text-fg-muted hover:text-fg hover:bg-hover'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Jobs</span>
            {(activeJobCount > 0 || failedJobCount > 0) && (
              <span
                className={`font-mono text-[11px] tabular-nums ${
                  activeJobCount > 0 ? 'text-accent' : 'text-danger'
                }`}
              >
                {activeJobCount > 0 ? activeJobCount : failedJobCount}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={layout.bottomDockOpen && layout.bottomDockTab === 'activity'}
            onClick={() => toggleBottomDock('activity')}
            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded text-[12px] font-medium cursor-pointer transition-colors ${
              layout.bottomDockOpen && layout.bottomDockTab === 'activity'
                ? 'bg-panel text-fg border border-line'
                : 'text-fg-muted hover:text-fg hover:bg-hover'
            }`}
          >
            <ScrollText className="w-3.5 h-3.5" />
            <span>Activity</span>
            {activityLog.length > 0 && (
              <span className="font-mono text-[11px] tabular-nums text-fg-faint">
                {activityLog.length}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={layout.bottomDockOpen && layout.bottomDockTab === 'problems'}
            onClick={() => toggleBottomDock('problems')}
            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded text-[12px] font-medium cursor-pointer transition-colors ${
              layout.bottomDockOpen && layout.bottomDockTab === 'problems'
                ? 'bg-panel text-fg border border-line'
                : 'text-fg-muted hover:text-fg hover:bg-hover'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>Problems</span>
            {problems.length > 0 && (
              <span className="font-mono text-[11px] tabular-nums text-warn">
                {problems.length}
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <span
            aria-live="polite"
            className="text-[11px] font-mono tabular-nums text-fg-muted hidden sm:inline"
          >
            {summaryText}
          </span>
          <IconButton
            label={layout.bottomDockOpen ? 'Collapse bottom dock' : 'Expand bottom dock'}
            size="sm"
            onClick={() => toggleBottomDock()}
          >
            {layout.bottomDockOpen ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronUp className="w-3.5 h-3.5" />
            )}
          </IconButton>
        </div>
      </div>

      {/* Expandable dock body */}
      {layout.bottomDockOpen && (
        <div
          style={{ height: `${layout.bottomDockHeight}px` }}
          className="overflow-y-auto bg-panel"
        >
          {layout.bottomDockTab === 'jobs' && <JobsListPanel compact />}

          {layout.bottomDockTab === 'activity' && (
            <div className="divide-y divide-line">
              <div className="px-3 py-1.5 bg-raised flex items-center justify-between text-[11px] text-fg-muted">
                <span>Recent activity ({activityLog.length})</span>
                {activityLog.length > 0 && (
                  <button
                    type="button"
                    onClick={clearActivityLog}
                    className="inline-flex items-center gap-1 text-fg-muted hover:text-danger cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Clear</span>
                  </button>
                )}
              </div>
              {activityLog.length === 0 ? (
                <div className="px-4 py-6 text-center text-[12px] text-fg-faint">
                  No activity recorded yet.
                </div>
              ) : (
                activityLog.map((entry) => (
                  <div
                    key={entry.id}
                    className="px-3 py-1.5 flex items-center gap-2.5 text-[12px]"
                  >
                    <span className="font-mono text-[11px] text-fg-faint tabular-nums shrink-0">
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </span>
                    <span className="text-[11px] font-medium text-fg-muted shrink-0">
                      {entry.source}
                    </span>
                    <span className="text-fg truncate">{entry.message}</span>
                  </div>
                ))
              )}
            </div>
          )}

          {layout.bottomDockTab === 'problems' && (
            <div className="divide-y divide-line">
              {problems.length === 0 ? (
                <div className="px-4 py-6 text-center text-[12px] text-fg-faint">
                  No active problems or missing-info blockers reported.
                </div>
              ) : (
                problems.map((p) => (
                  <div
                    key={p.id}
                    className="px-3 py-1.5 flex items-center justify-between gap-2 text-[12px]"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <AlertTriangle
                        className={`w-3.5 h-3.5 shrink-0 ${
                          p.severity === 'error' ? 'text-danger' : 'text-warn'
                        }`}
                      />
                      <span className="font-medium text-fg-muted shrink-0">{p.sourceLabel}</span>
                      <span className="text-fg truncate">{p.message}</span>
                    </div>
                    {p.onOpen && (
                      <Button variant="ghost" size="sm" onClick={p.onOpen}>
                        Inspect
                      </Button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
