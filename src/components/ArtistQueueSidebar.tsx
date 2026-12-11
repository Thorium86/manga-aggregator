import React, { useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  ListChecks,
  Loader2,
  Play,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { ArtistQueueState, ArtistSearchScope } from '../types/api';

export interface ActiveArtistCompletionStats {
  total: number;
  done: number;
  excluded: number;
  flagged: number;
  chaptersReady: number;
  allFinished: boolean;
}

interface ArtistQueueSidebarProps {
  queue: ArtistQueueState;
  activeArtistName: string;
  activeScope: ArtistSearchScope;
  activeStats?: ActiveArtistCompletionStats | null;
  prefetchedArtistName?: string | null;
  prefetchingArtistName?: string | null;
  onAddArtists: (names: string[], scope: ArtistSearchScope) => void;
  onSelectArtist: (artistName: string, scope: ArtistSearchScope) => void;
  onRemoveArtist: (artistName: string) => void;
  onClearCompleted: () => void;
  onMarkArtistCompleteAndNext: () => void;
}

export const ArtistQueueSidebar: React.FC<ArtistQueueSidebarProps> = ({
  queue,
  activeArtistName,
  activeScope,
  activeStats,
  prefetchedArtistName,
  prefetchingArtistName,
  onAddArtists,
  onSelectArtist,
  onRemoveArtist,
  onClearCompleted,
  onMarkArtistCompleteAndNext,
}) => {
  const [expanded, setExpanded] = useState(queue.items.length > 0);
  const [pasteInput, setPasteInput] = useState('');
  const [pasteScope, setPasteScope] = useState<ArtistSearchScope>(activeScope);

  const completedCount = queue.items.filter((i) => i.status === 'completed').length;
  const remainingQueue = queue.items.filter(
    (i) =>
      i.status !== 'completed' &&
      i.artistName.toLowerCase() !== activeArtistName.trim().toLowerCase()
  );
  const nextQueued = remainingQueue[0] ?? null;

  const handlePasteSubmit = () => {
    const names = pasteInput
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (names.length === 0) return;
    onAddArtists(names, pasteScope);
    setPasteInput('');
    setExpanded(true);
  };

  return (
    <section
      aria-label="Artist curation queue and completion summary"
      className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg overflow-hidden"
    >
      {/* Completion Banner when all series for current artist are Done/Excluded/Flagged */}
      {activeStats && activeStats.total > 0 && activeStats.allFinished && (
        <div className="px-3.5 py-2.5 bg-emerald-50/85 dark:bg-emerald-950/30 border-b border-emerald-200 dark:border-emerald-900/50 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 text-[#16A34A] dark:text-[#22C55E] shrink-0" />
            <span className="font-semibold text-emerald-950 dark:text-emerald-100 tabular-nums">
              {activeArtistName} ready — {activeStats.done} done, {activeStats.excluded} excluded,{' '}
              {activeStats.flagged} flagged, {activeStats.chaptersReady} chapters ready
            </span>
          </div>
          <button
            type="button"
            onClick={onMarkArtistCompleteAndNext}
            className="h-7 px-3 inline-flex items-center gap-1.5 rounded bg-[#16A34A] hover:bg-[#15803D] text-white font-semibold transition-colors cursor-pointer whitespace-nowrap"
          >
            <span>
              {nextQueued
                ? `Mark artist complete → ${nextQueued.artistName}`
                : 'Mark artist complete'}
            </span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-[#151926]">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-[#F1F5F9] cursor-pointer"
        >
          <ListChecks className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
          <span>Artist Queue</span>
          <span className="font-mono text-[11px] font-normal text-slate-500 dark:text-slate-400 tabular-nums">
            ({completedCount}/{queue.items.length} done)
          </span>
          {expanded ? <ChevronUp className="w-3.5 h-3.5 text-slate-400" /> : <ChevronDown className="w-3.5 h-3.5 text-slate-400" />}
        </button>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {prefetchingArtistName && (
            <span className="inline-flex items-center gap-1 text-[#2563EB] dark:text-[#60A5FA] font-mono">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Prefetching {prefetchingArtistName}…</span>
            </span>
          )}
          {!prefetchingArtistName && prefetchedArtistName && (
            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-mono">
              <Sparkles className="w-3 h-3" />
              <span>Next ready: {prefetchedArtistName}</span>
            </span>
          )}
          {nextQueued && (
            <button
              type="button"
              onClick={onMarkArtistCompleteAndNext}
              className="h-6 px-2 inline-flex items-center gap-1 rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#12151E] text-slate-700 dark:text-slate-200 hover:border-[#2563EB] hover:text-[#2563EB] font-medium cursor-pointer whitespace-nowrap"
            >
              <span>Complete → Next ({nextQueued.artistName})</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="p-3.5 border-t border-slate-200 dark:border-[#242938] space-y-3">
          {/* Paste list of artist names */}
          <div className="flex flex-col sm:flex-row gap-2">
            <textarea
              rows={2}
              value={pasteInput}
              onChange={(e) => setPasteInput(e.target.value)}
              placeholder="Paste artist or circle names (one per line or comma-separated)…"
              className="flex-1 px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#2563EB]"
            />
            <div className="flex sm:flex-col gap-1.5 shrink-0">
              <select
                aria-label="Queue entry search scope"
                value={pasteScope}
                onChange={(e) => setPasteScope(e.target.value as ArtistSearchScope)}
                className="h-7 px-2 rounded border border-slate-200 dark:border-[#2A3042] bg-white dark:bg-[#0B0D12] text-xs"
              >
                <option value="artist">Artist</option>
                <option value="circle">Circle</option>
              </select>
              <button
                type="button"
                onClick={handlePasteSubmit}
                disabled={!pasteInput.trim()}
                className="h-7 px-3 inline-flex items-center justify-center gap-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add to Queue</span>
              </button>
            </div>
          </div>

          {/* Queue Items Strip */}
          {queue.items.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                <span>
                  Click any artist to load immediately (next queued artist prefetches automatically).
                </span>
                {completedCount > 0 && (
                  <button
                    type="button"
                    onClick={onClearCompleted}
                    className="text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    Clear completed
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
                {queue.items.map((item) => {
                  const isActive =
                    item.artistName.toLowerCase() === activeArtistName.trim().toLowerCase();
                  const isPrefetched =
                    prefetchedArtistName?.toLowerCase() === item.artistName.toLowerCase();
                  return (
                    <div
                      key={`${item.scope}:${item.artistName}`}
                      className={`inline-flex items-center gap-1.5 pl-2 pr-1 py-1 rounded border text-xs transition-colors ${
                        isActive
                          ? 'border-[#2563EB] bg-blue-50 dark:bg-blue-950/35 text-[#1D4ED8] dark:text-[#93C5FD]'
                          : item.status === 'completed'
                            ? 'border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/60 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-300'
                            : 'border-slate-200 dark:border-[#262C3D] bg-slate-50 dark:bg-[#151924] text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectArtist(item.artistName, item.scope)}
                        className="inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {item.status === 'completed' ? (
                          <CheckCircle2 className="w-3 h-3 text-[#16A34A] dark:text-[#22C55E]" />
                        ) : isActive ? (
                          <Play className="w-3 h-3 text-[#2563EB]" />
                        ) : (
                          <Circle className="w-2.5 h-2.5 text-slate-400" />
                        )}
                        <span className="font-medium">{item.artistName}</span>
                        {item.stats && (
                          <span className="font-mono text-[10px] tabular-nums opacity-75">
                            {item.stats.done}/{item.stats.total}
                          </span>
                        )}
                        {isPrefetched && item.status !== 'completed' && !isActive && (
                          <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400">
                            cached
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveArtist(item.artistName)}
                        aria-label={`Remove ${item.artistName} from queue`}
                        className="p-0.5 text-slate-400 hover:text-[#DC2626] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
