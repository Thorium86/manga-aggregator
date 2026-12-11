import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  Clock,
  Flag,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { SeriesCurationState } from '../types/api';
import type {
  PreflightCheckId,
  ResolvedSeriesStatus,
  SeriesPreflightReport,
} from '../modules/pipeline/CurationWorkflowEngine';

interface SeriesPreflightPanelProps {
  seriesIndex: number;
  totalSeriesCount: number;
  statusInfo: ResolvedSeriesStatus;
  preflight: SeriesPreflightReport;
  hasNextUndone: boolean;
  onStepPrev: () => void;
  onStepNext: () => void;
  onSetState: (
    nextState: SeriesCurationState,
    options?: { note?: string; acknowledgedChecks?: string[] }
  ) => void;
  onDoneAndNext: (acknowledgedChecks?: string[]) => void;
  onMarkAllCompleteEditionsIntentional?: () => void;
}

const STATE_LABEL: Record<SeriesCurationState, string> = {
  todo: 'Todo',
  in_progress: 'In progress',
  needs_attention: 'Needs attention',
  done: 'Done',
  excluded: 'Excluded',
};

export const SeriesPreflightPanel: React.FC<SeriesPreflightPanelProps> = ({
  seriesIndex,
  totalSeriesCount,
  statusInfo,
  preflight,
  hasNextUndone,
  onStepPrev,
  onStepNext,
  onSetState,
  onDoneAndNext,
  onMarkAllCompleteEditionsIntentional,
}) => {
  const [expanded, setExpanded] = useState(!preflight.passed || statusInfo.isStale);
  const [showDoneAnyway, setShowDoneAnyway] = useState(false);
  const [pendingDoneAndNext, setPendingDoneAndNext] = useState(false);
  const [ackedIds, setAckedIds] = useState<Set<PreflightCheckId>>(new Set());
  const [flagNoteInput, setFlagNoteInput] = useState(statusInfo.record?.note ?? '');
  const [showNoteEditor, setShowNoteEditor] = useState(
    statusInfo.state === 'needs_attention'
  );

  useEffect(() => {
    setShowDoneAnyway(false);
    setPendingDoneAndNext(false);
    setAckedIds(new Set());
    setFlagNoteInput(statusInfo.record?.note ?? '');
    setShowNoteEditor(statusInfo.state === 'needs_attention');
  }, [statusInfo.memberKey, statusInfo.record?.note, statusInfo.state]);

  const passedCount = preflight.checks.filter((c) => c.passed).length;
  const allFailingAcknowledged = preflight.failingChecks.every((c) => ackedIds.has(c.id));

  const handleTriggerMarkDone = (advanceAfter: boolean) => {
    if (preflight.passed) {
      if (advanceAfter) {
        onDoneAndNext([]);
      } else {
        onSetState('done', { acknowledgedChecks: [] });
      }
      return;
    }
    setPendingDoneAndNext(advanceAfter);
    setShowDoneAnyway(true);
    setExpanded(true);
  };

  const handleConfirmDoneAnyway = () => {
    if (!allFailingAcknowledged) return;
    const ackList = Array.from(ackedIds);
    setShowDoneAnyway(false);
    if (pendingDoneAndNext) {
      onDoneAndNext(ackList);
    } else {
      onSetState('done', { acknowledgedChecks: ackList });
    }
  };

  const hasFailingCompleteEdition = preflight.failingChecks.some(
    (c) => c.id === 'complete-editions'
  );

  return (
    <section
      aria-label="Series verification and preflight checklist"
      className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg overflow-hidden"
    >
      {/* Top Strip: Stepper + State Badge + Action Buttons */}
      <div className="px-3.5 py-2.5 bg-slate-50/80 dark:bg-[#151926] border-b border-slate-200 dark:border-[#242938] flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {/* Stepper ("7 of 18") */}
          <div className="inline-flex items-center rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#0D1017] text-xs font-mono tabular-nums">
            <button
              type="button"
              onClick={onStepPrev}
              disabled={seriesIndex <= 0}
              aria-label="Previous series"
              className="h-7 w-6 inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1B202E] disabled:opacity-35 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <span className="px-2 text-[11px] font-semibold text-slate-800 dark:text-slate-200">
              {seriesIndex >= 0 ? `${seriesIndex + 1} of ${totalSeriesCount}` : `0 of ${totalSeriesCount}`}
            </span>
            <button
              type="button"
              onClick={onStepNext}
              disabled={seriesIndex < 0 || seriesIndex >= totalSeriesCount - 1}
              aria-label="Next series"
              className="h-7 w-6 inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1B202E] disabled:opacity-35 cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Current Verification Status Indicator */}
          {statusInfo.state === 'done' && !statusInfo.isStale ? (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#16A34A] dark:text-[#22C55E]">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Done (Verified)</span>
            </span>
          ) : statusInfo.state === 'done' && statusInfo.isStale ? (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#D97706] dark:text-[#FBBF24]">
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>Changed since verified</span>
            </span>
          ) : statusInfo.state === 'needs_attention' ? (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#D97706] dark:text-[#FBBF24]">
              <Flag className="w-3.5 h-3.5" />
              <span>Needs attention</span>
            </span>
          ) : statusInfo.state === 'excluded' ? (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-600 dark:text-rose-400">
              <Ban className="w-3.5 h-3.5" />
              <span>Excluded</span>
            </span>
          ) : statusInfo.state === 'in_progress' ? (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA]">
              <Clock className="w-3.5 h-3.5" />
              <span>In progress</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400">
              <Circle className="w-3 h-3" />
              <span>Todo</span>
            </span>
          )}

          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <span>
              · Preflight {passedCount}/{preflight.checks.length}
            </span>
            {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Quick State Selector */}
          <select
            aria-label="Series curation status"
            value={statusInfo.state}
            onChange={(e) => {
              const next = e.target.value as SeriesCurationState;
              if (next === 'done') {
                handleTriggerMarkDone(false);
              } else if (next === 'needs_attention') {
                setShowNoteEditor(true);
                onSetState('needs_attention', { note: flagNoteInput });
              } else {
                onSetState(next);
              }
            }}
            className="h-7 px-2 text-xs rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#0D1017] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-[#2563EB] cursor-pointer"
          >
            {(['todo', 'in_progress', 'needs_attention', 'done', 'excluded'] as SeriesCurationState[]).map(
              (st) => (
                <option key={st} value={st}>
                  {STATE_LABEL[st]}
                </option>
              )
            )}
          </select>

          <button
            type="button"
            onClick={() => {
              setShowNoteEditor((prev) => !prev);
              if (statusInfo.state !== 'needs_attention') {
                onSetState('needs_attention', { note: flagNoteInput });
              }
            }}
            title="Flag this series as Needs Attention with a note"
            className={`h-7 px-2 inline-flex items-center gap-1 text-xs font-medium rounded border transition-colors cursor-pointer ${
              statusInfo.state === 'needs_attention'
                ? 'border-amber-500 bg-amber-500 text-white'
                : 'border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-600 dark:text-slate-300 hover:border-amber-400 hover:text-amber-700 dark:hover:text-amber-300'
            }`}
          >
            <Flag className="w-3 h-3" />
            <span>Flag</span>
          </button>

          <button
            type="button"
            onClick={() => handleTriggerMarkDone(false)}
            className={`h-7 px-2.5 inline-flex items-center gap-1 text-xs font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
              preflight.passed
                ? 'bg-[#16A34A] hover:bg-[#15803D] text-white'
                : 'border border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/35 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-950/55'
            }`}
          >
            <Check className="w-3.5 h-3.5" />
            <span>
              {statusInfo.isStale
                ? 'Re-verify Done'
                : preflight.passed
                  ? 'Mark Done'
                  : 'Done anyway'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleTriggerMarkDone(true)}
            className="h-7 px-2.5 inline-flex items-center gap-1 text-xs font-semibold rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors cursor-pointer whitespace-nowrap"
          >
            <span>{hasNextUndone ? 'Done & next' : 'Done & finish'}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Needs Attention Note Bar */}
      {showNoteEditor && (
        <div className="px-3.5 py-2 bg-amber-50/70 dark:bg-amber-950/20 border-b border-amber-200/80 dark:border-amber-900/50 flex flex-wrap items-center gap-2 text-xs">
          <Flag className="w-3.5 h-3.5 text-[#D97706] dark:text-[#FBBF24] shrink-0" />
          <input
            type="text"
            value={flagNoteInput}
            onChange={(e) => setFlagNoteInput(e.target.value)}
            placeholder="Add a note explaining what needs attention (e.g. missing Ch. 3 EN translation)…"
            className="flex-1 min-w-[200px] h-7 px-2.5 rounded border border-amber-300 dark:border-amber-800/70 bg-white dark:bg-[#0B0D12] text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#D97706]"
          />
          <button
            type="button"
            onClick={() => onSetState('needs_attention', { note: flagNoteInput })}
            className="h-7 px-2.5 rounded bg-[#D97706] hover:bg-[#B45309] text-white font-medium cursor-pointer whitespace-nowrap"
          >
            Save Note
          </button>
        </div>
      )}

      {/* Expanded 7-Point Preflight Checklist */}
      {expanded && (
        <div className="p-3.5 space-y-2.5 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
            {preflight.checks.map((chk) => (
              <div
                key={chk.id}
                className={`flex items-start gap-2 px-2.5 py-1.5 rounded border ${
                  chk.passed
                    ? 'border-slate-200/80 dark:border-[#1E2330] bg-slate-50/50 dark:bg-[#0D1017]'
                    : 'border-amber-300/80 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/20'
                }`}
              >
                {chk.passed ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#22C55E] shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] dark:text-[#FBBF24] shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-slate-900 dark:text-[#F1F5F9] leading-snug">
                    {chk.label}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                    {chk.detail}
                  </p>
                </div>
              </div>
            ))}
          </div>

          {hasFailingCompleteEdition && onMarkAllCompleteEditionsIntentional && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-purple-200 dark:border-purple-900/60 bg-purple-50/50 dark:bg-purple-950/20 text-[11px]">
              <span className="text-purple-900 dark:text-purple-200">
                Keeping a complete edition unsplit on purpose?
              </span>
              <button
                type="button"
                onClick={onMarkAllCompleteEditionsIntentional}
                className="h-6 px-2.5 rounded border border-purple-300 dark:border-purple-700 bg-white dark:bg-[#151924] text-purple-800 dark:text-purple-200 font-medium hover:bg-purple-100 dark:hover:bg-purple-950/40 cursor-pointer whitespace-nowrap"
              >
                Mark Complete Edition Intentional
              </button>
            </div>
          )}

          {/* Explicit "Done anyway" Acknowledgment Flow */}
          {showDoneAnyway && preflight.failingChecks.length > 0 && (
            <div
              role="alert"
              className="rounded-lg border border-amber-400 dark:border-amber-700 bg-amber-50/90 dark:bg-amber-950/35 p-3 space-y-2.5"
            >
              <div className="flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 text-[#D97706] dark:text-[#FBBF24] shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-amber-950 dark:text-amber-100">
                    Acknowledge {preflight.failingChecks.length} failing check
                    {preflight.failingChecks.length === 1 ? '' : 's'} to mark Done anyway
                  </p>
                  <p className="text-[11px] text-amber-900/80 dark:text-amber-200/80">
                    Confirm each remaining item intentionally before verifying this series.
                  </p>
                </div>
              </div>

              <div className="space-y-1.5 pl-1">
                {preflight.failingChecks.map((chk) => {
                  const checked = ackedIds.has(chk.id);
                  return (
                    <label
                      key={chk.id}
                      className="flex items-start gap-2 cursor-pointer select-none text-amber-950 dark:text-amber-100"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setAckedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(chk.id)) next.delete(chk.id);
                            else next.add(chk.id);
                            return next;
                          });
                        }}
                        className="mt-0.5 rounded border-amber-400 accent-[#D97706]"
                      />
                      <span>
                        <strong>{chk.label}</strong> — {chk.detail}
                      </span>
                    </label>
                  );
                })}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowDoneAnyway(false)}
                  className="h-7 px-2.5 rounded border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-950/50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!allFailingAcknowledged}
                  onClick={handleConfirmDoneAnyway}
                  className="h-7 px-3 rounded bg-[#D97706] hover:bg-[#B45309] disabled:opacity-45 disabled:cursor-not-allowed text-white font-semibold cursor-pointer"
                >
                  {pendingDoneAndNext ? 'Confirm Done anyway & next' : 'Confirm Done anyway'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
