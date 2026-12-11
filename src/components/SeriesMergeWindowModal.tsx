import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowRightLeft,
  ArrowUp,
  ArrowUpNarrowWide,
  Check,
  GitMerge,
  Hash,
  Image as ImageIcon,
  ImageOff,
  ListOrdered,
  Trash2,
  X,
} from 'lucide-react';
import type { ArtistSeriesGroup } from '../types/api';
import {
  type MergeCoverOption,
  type MergeSeriesLane,
  autoRenumberLaneChapters,
  buildInitialMergeLanes,
  computeMergeImpactSummary,
  moveAllChaptersToLane,
  moveChapterBetweenLanes,
  reorderLaneChapter,
  sortLaneChapters,
} from '../modules/pipeline/SeriesMergePlanner';

interface SeriesMergeWindowModalProps {
  selectedSeries: ArtistSeriesGroup[];
  resolvedCovers?: Record<string, string | null | undefined>;
  splitCountByEntryId?: Record<string, number>;
  /** Defaults to 'docked' side panel so the main catalog grid stays visible */
  defaultDocked?: boolean;
  onClose: () => void;
  onApply: (lanes: MergeSeriesLane[]) => void;
}

export const SeriesMergeWindowModal: React.FC<SeriesMergeWindowModalProps> = ({
  selectedSeries,
  resolvedCovers,
  splitCountByEntryId,
  defaultDocked = true,
  onClose,
  onApply,
}) => {
  const [lanes, setLanes] = useState<MergeSeriesLane[]>([]);
  const [coverOptions, setCoverOptions] = useState<MergeCoverOption[]>([]);
  const [openCoverPickerLaneId, setOpenCoverPickerLaneId] = useState<string | null>(null);
  const [customCoverInputs, setCustomCoverInputs] = useState<Record<string, string>>({});
  const [isDocked, setIsDocked] = useState(defaultDocked);

  useEffect(() => {
    if (selectedSeries.length === 0) {
      setLanes([]);
      setCoverOptions([]);
      setOpenCoverPickerLaneId(null);
      return;
    }
    const { lanes: initialLanes, allCoverOptions } = buildInitialMergeLanes(
      selectedSeries,
      resolvedCovers
    );
    setLanes(initialLanes);
    setCoverOptions(allCoverOptions);
    setOpenCoverPickerLaneId(null);
    setCustomCoverInputs({});
  }, [selectedSeries, resolvedCovers]);

  const impact = useMemo(() => computeMergeImpactSummary(lanes), [lanes]);

  const primaryKeptLane = useMemo(
    () => lanes.find((l) => l.disposition === 'keep') ?? null,
    [lanes]
  );

  if (selectedSeries.length < 2) return null;

  const keptCount = lanes.filter((l) => l.disposition === 'keep').length;

  const setLaneDisposition = (laneId: string, disposition: 'keep' | 'delete') => {
    setLanes((prev) => {
      const currentKept = prev.filter((l) => l.disposition === 'keep').length;
      if (disposition === 'delete' && currentKept <= 1) {
        return prev;
      }
      return prev.map((lane) => (lane.id === laneId ? { ...lane, disposition } : lane));
    });
  };

  const setLaneCover = (laneId: string, coverUrl: string | null) => {
    setLanes((prev) =>
      prev.map((lane) =>
        lane.id === laneId
          ? {
              ...lane,
              selectedCoverUrl: coverUrl,
              coverModified:
                typeof coverUrl === 'string' &&
                coverUrl.trim().length > 0 &&
                coverUrl.trim() !== (lane.initialCoverUrl ?? '').trim(),
            }
          : lane
      )
    );
  };

  const setLaneTitle = (laneId: string, title: string) => {
    setLanes((prev) =>
      prev.map((lane) => (lane.id === laneId ? { ...lane, customTitle: title } : lane))
    );
  };

  const updateChapterNumber = (laneId: string, entryId: string, chapterNumber: string) => {
    setLanes((prev) =>
      prev.map((lane) => {
        if (lane.id !== laneId) return lane;
        return {
          ...lane,
          chapters: lane.chapters.map((ch) =>
            ch.entryId === entryId ? { ...ch, chapterNumber } : ch
          ),
        };
      })
    );
  };

  const containerClass = isDocked
    ? 'fixed top-0 right-0 bottom-0 z-40 w-full sm:w-[540px] lg:w-[620px] xl:w-[680px] flex flex-col border-l border-slate-200 dark:border-[#242938] bg-white dark:bg-[#12151E] shadow-2xl overflow-hidden'
    : 'w-full max-w-6xl max-h-[92vh] flex flex-col rounded-xl border border-slate-200 dark:border-[#242938] bg-white dark:bg-[#12151E] shadow-2xl overflow-hidden';

  const content = (
    <div
      role="dialog"
      aria-modal={!isDocked}
      aria-label="Series Merge Studio"
      className={containerClass}
    >
      {/* Sticky Header */}
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-[#242938] shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <GitMerge className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-[#F1F5F9] truncate">
              Series Merge Studio
            </h2>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              · {lanes.length} selected
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
            {isDocked
              ? 'Docked panel — catalog stays visible on the left.'
              : 'Move chapters between series, choose cover art, and pick kept vs. deleted series.'}
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setIsDocked((prev) => !prev)}
            className="h-7 px-2 rounded text-[11px] font-medium border border-slate-200 dark:border-[#262C3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1B202E] cursor-pointer whitespace-nowrap"
          >
            {isDocked ? 'Expand Modal' : 'Dock Side'}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Merge Window"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-[#1B202E] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Multi-Lane Series Workspace */}
      <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 bg-slate-50/70 dark:bg-[#0B0D12]">
        <div
          className={`grid gap-3.5 items-start ${
            isDocked
              ? 'grid-cols-1'
              : lanes.length === 2
                ? 'grid-cols-1 lg:grid-cols-2'
                : 'grid-cols-1 lg:grid-cols-2 xl:grid-cols-3'
          }`}
        >
            {lanes.map((lane) => {
              const isDeleted = lane.disposition === 'delete';
              const isOnlyKept = !isDeleted && keptCount <= 1;
              const otherLanes = lanes.filter((l) => l.id !== lane.id);
              const quickTargetLane =
                otherLanes.length === 1
                  ? otherLanes[0]
                  : otherLanes.find((l) => l.disposition === 'keep') ?? otherLanes[0] ?? null;
              const isCoverOpen = openCoverPickerLaneId === lane.id;

              return (
                <section
                  key={lane.id}
                  className={`flex flex-col rounded-lg border transition-opacity ${
                    isDeleted
                      ? 'border-red-300/80 dark:border-red-900/60 bg-slate-100/70 dark:bg-[#0F121A] opacity-85'
                      : 'border-slate-200 dark:border-[#242938] bg-white dark:bg-[#12151E]'
                  }`}
                >
                  {/* Series Lane Header: Cover + Title + Keep/Delete Switch */}
                  <div className="p-3.5 border-b border-slate-200 dark:border-[#242938] space-y-3">
                    <div className="flex items-start gap-3">
                      {/* Cover preview button */}
                      <button
                        type="button"
                        disabled={isDeleted}
                        onClick={() =>
                          setOpenCoverPickerLaneId((prev) => (prev === lane.id ? null : lane.id))
                        }
                        title={isDeleted ? 'Deleted series' : 'Click to choose cover art'}
                        className="relative w-14 h-20 rounded border border-slate-200 dark:border-[#2A3042] bg-slate-100 dark:bg-[#0D1017] overflow-hidden shrink-0 group cursor-pointer disabled:cursor-default"
                      >
                        {lane.selectedCoverUrl ? (
                          <img
                            src={lane.selectedCoverUrl}
                            alt={lane.customTitle || lane.baseTitle}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-slate-400">
                            <ImageOff className="w-4 h-4" />
                          </div>
                        )}
                        {!isDeleted && (
                          <span className="absolute inset-x-0 bottom-0 bg-black/70 text-[10px] font-medium text-white py-0.5 text-center opacity-0 group-hover:opacity-100 transition-opacity">
                            Cover
                          </span>
                        )}
                      </button>

                      {/* Title & Disposition Controls */}
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {lane.chapters.length} chapter{lane.chapters.length === 1 ? '' : 's'}
                            {lane.releaseDate ? ` · ${lane.releaseDate}` : ''}
                          </span>

                          {/* Segmented Keep / Delete Toggle */}
                          <div
                            role="group"
                            aria-label={`Disposition for ${lane.baseTitle}`}
                            className="inline-flex items-center p-0.5 rounded-md bg-slate-100 dark:bg-[#0B0D12] border border-slate-200 dark:border-[#242938] shrink-0"
                          >
                            <button
                              type="button"
                              onClick={() => setLaneDisposition(lane.id, 'keep')}
                              className={`h-6 px-2 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                                !isDeleted
                                  ? 'bg-[#16A34A] text-white'
                                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                              }`}
                            >
                              Keep
                            </button>
                            <button
                              type="button"
                              disabled={isOnlyKept}
                              title={
                                isOnlyKept
                                  ? 'At least one series must remain kept'
                                  : 'Delete this series after merge (remaining chapters will be discarded)'
                              }
                              onClick={() => setLaneDisposition(lane.id, 'delete')}
                              className={`h-6 px-2 text-[11px] font-medium rounded transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap ${
                                isDeleted
                                  ? 'bg-[#DC2626] text-white'
                                  : 'text-slate-600 dark:text-slate-400 hover:text-[#DC2626] dark:hover:text-[#F87171]'
                              }`}
                            >
                              Delete
                            </button>
                          </div>
                        </div>

                        <input
                          type="text"
                          disabled={isDeleted}
                          aria-label={`Series title for ${lane.baseTitle}`}
                          value={lane.customTitle}
                          onChange={(e) => setLaneTitle(lane.id, e.target.value)}
                          className="w-full h-8 px-2.5 rounded border border-slate-300 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] text-xs font-semibold text-slate-900 dark:text-[#F1F5F9] focus:outline-none focus:border-[#2563EB] disabled:opacity-60"
                        />
                      </div>
                    </div>

                    {/* Delete Warning + One-Click Move All Helper */}
                    {isDeleted && (
                      <div className="rounded-md border border-red-300/80 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/30 px-2.5 py-2 text-[11px] text-[#DC2626] dark:text-[#FCA5A5] flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Trash2 className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {lane.chapters.length > 0
                              ? `Will delete series & discard ${lane.chapters.length} remaining chapter${lane.chapters.length === 1 ? '' : 's'}.`
                              : 'Series is empty and will be removed after merge.'}
                          </span>
                        </div>
                        {lane.chapters.length > 0 && primaryKeptLane && (
                          <button
                            type="button"
                            onClick={() =>
                              setLanes((prev) =>
                                moveAllChaptersToLane(prev, lane.id, primaryKeptLane.id)
                              )
                            }
                            className="h-6 px-2 rounded bg-white dark:bg-[#181C27] border border-red-300 dark:border-red-800/70 text-[11px] font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-[#222736] transition-colors cursor-pointer whitespace-nowrap"
                          >
                            Move all to {primaryKeptLane.customTitle.slice(0, 22)}
                            {primaryKeptLane.customTitle.length > 22 ? '…' : ''}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Kept Series Ordering, Auto-Renumber & Cover Art Controls */}
                    {!isDeleted && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setLanes((prev) => sortLaneChapters(prev, lane.id, 'chronological-asc'))
                          }
                          title="Sort chapters chronologically (oldest release date first)"
                          className="h-7 px-2 inline-flex items-center gap-1 text-[11px] font-medium rounded border border-slate-200 dark:border-[#262C3D] bg-slate-50 dark:bg-[#171B26] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#212737] transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <ArrowUpNarrowWide className="w-3 h-3" />
                          <span>Oldest</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setLanes((prev) =>
                              sortLaneChapters(prev, lane.id, 'chronological-desc')
                            )
                          }
                          title="Sort chapters reverse chronologically (newest release date first)"
                          className="h-7 px-2 inline-flex items-center gap-1 text-[11px] font-medium rounded border border-slate-200 dark:border-[#262C3D] bg-slate-50 dark:bg-[#171B26] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#212737] transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <ArrowDownWideNarrow className="w-3 h-3" />
                          <span>Newest</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setLanes((prev) => sortLaneChapters(prev, lane.id, 'chapter-number'))
                          }
                          title="Sort by chapter number"
                          className="h-7 px-2 inline-flex items-center gap-1 text-[11px] font-medium rounded border border-slate-200 dark:border-[#262C3D] bg-slate-50 dark:bg-[#171B26] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#212737] transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <ListOrdered className="w-3 h-3" />
                          <span>By Ch. #</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setLanes((prev) => autoRenumberLaneChapters(prev, lane.id))
                          }
                          title="Renumber chapters 1, 2, 3... matching current display order (keeps 00 Complete Edition)"
                          className="h-7 px-2 inline-flex items-center gap-1 text-[11px] font-medium rounded border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 text-[#2563EB] dark:text-[#60A5FA] hover:bg-blue-100/80 dark:hover:bg-blue-950/50 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Hash className="w-3 h-3" />
                          <span>Auto-Renumber</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setOpenCoverPickerLaneId((prev) => (prev === lane.id ? null : lane.id))
                          }
                          className={`h-7 px-2 inline-flex items-center gap-1 text-[11px] font-medium rounded border transition-colors cursor-pointer whitespace-nowrap ${
                            isCoverOpen
                              ? 'border-[#2563EB] bg-[#2563EB] text-white'
                              : 'border-slate-200 dark:border-[#262C3D] bg-slate-50 dark:bg-[#171B26] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#212737]'
                          }`}
                        >
                          <ImageIcon className="w-3 h-3" />
                          <span>Cover Art</span>
                        </button>
                      </div>
                    )}

                    {/* Inline Cover Art Picker Drawer */}
                    {!isDeleted && isCoverOpen && (
                      <div className="pt-2.5 border-t border-slate-200 dark:border-[#242938] space-y-2.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            Choose series cover ({coverOptions.length} available)
                          </span>
                          <button
                            type="button"
                            onClick={() => setOpenCoverPickerLaneId(null)}
                            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                          >
                            Done
                          </button>
                        </div>

                        {coverOptions.length > 0 && (
                          <div className="flex gap-2 overflow-x-auto pb-1">
                            {coverOptions.map((opt) => {
                              const isPicked = lane.selectedCoverUrl === opt.url;
                              return (
                                <button
                                  key={opt.url}
                                  type="button"
                                  onClick={() => setLaneCover(lane.id, opt.url)}
                                  title={opt.label}
                                  className={`relative w-14 h-20 rounded border overflow-hidden shrink-0 cursor-pointer transition-colors ${
                                    isPicked
                                      ? 'border-[#2563EB] ring-2 ring-[#2563EB]/40'
                                      : 'border-slate-200 dark:border-[#2A3042] opacity-80 hover:opacity-100'
                                  }`}
                                >
                                  <img
                                    src={opt.url}
                                    alt={opt.label}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover"
                                  />
                                  {isPicked && (
                                    <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-[#2563EB] text-white flex items-center justify-center">
                                      <Check className="w-2.5 h-2.5" />
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        <div className="flex items-center gap-1.5">
                          <input
                            type="url"
                            placeholder="Or paste custom cover image URL (https://...)"
                            value={customCoverInputs[lane.id] ?? ''}
                            onChange={(e) =>
                              setCustomCoverInputs((prev) => ({
                                ...prev,
                                [lane.id]: e.target.value,
                              }))
                            }
                            className="flex-1 h-7 px-2 rounded border border-slate-300 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#2563EB]"
                          />
                          <button
                            type="button"
                            disabled={!/^https?:\/\//i.test((customCoverInputs[lane.id] || '').trim())}
                            onClick={() => {
                              const url = (customCoverInputs[lane.id] || '').trim();
                              if (/^https?:\/\//i.test(url)) {
                                setLaneCover(lane.id, url);
                                setCustomCoverInputs((prev) => ({ ...prev, [lane.id]: '' }));
                              }
                            }}
                            className="h-7 px-2.5 rounded text-[11px] font-medium bg-[#2563EB] text-white disabled:opacity-40 cursor-pointer whitespace-nowrap"
                          >
                            Use URL
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Chapter List inside Series Lane */}
                  <div className="divide-y divide-slate-200/80 dark:divide-[#242938]/80 max-h-[420px] overflow-y-auto">
                    {lane.chapters.length === 0 ? (
                      <div className="px-4 py-8 text-center text-xs text-slate-400 dark:text-slate-500">
                        {isDeleted
                          ? 'All chapters moved out — this series will be deleted.'
                          : 'No chapters in this series yet. Move chapters here from another series.'}
                      </div>
                    ) : (
                      lane.chapters.map((ch, idx) => {
                        const wasMovedHere = ch.originSeriesId !== lane.id;
                        return (
                          <div
                            key={ch.entryId}
                            className={`px-3 py-2 flex items-center gap-2 text-xs transition-colors ${
                              wasMovedHere
                                ? 'bg-blue-50/40 dark:bg-blue-950/20'
                                : 'hover:bg-slate-50 dark:hover:bg-[#171B26]'
                            }`}
                          >
                            {/* Up / Down Reorder */}
                            <div className="flex flex-col shrink-0">
                              <button
                                type="button"
                                disabled={idx === 0 || isDeleted}
                                onClick={() =>
                                  setLanes((prev) =>
                                    reorderLaneChapter(prev, lane.id, ch.entryId, -1)
                                  )
                                }
                                aria-label={`Move ${ch.title} up`}
                                className="p-0.5 text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-25 cursor-pointer"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === lane.chapters.length - 1 || isDeleted}
                                onClick={() =>
                                  setLanes((prev) =>
                                    reorderLaneChapter(prev, lane.id, ch.entryId, 1)
                                  )
                                }
                                aria-label={`Move ${ch.title} down`}
                                className="p-0.5 text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-25 cursor-pointer"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                            </div>

                            {/* Editable Chapter # */}
                            <input
                              type="text"
                              disabled={isDeleted}
                              aria-label={`Chapter number for ${ch.title}`}
                              value={ch.chapterNumber}
                              onChange={(e) =>
                                updateChapterNumber(lane.id, ch.entryId, e.target.value)
                              }
                              className="w-12 h-7 px-1.5 rounded border border-slate-300 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] font-mono text-xs text-center text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-[#2563EB] disabled:opacity-50 shrink-0"
                            />

                            {/* Title & Unboxed Tabular Metadata */}
                            <div className="flex-1 min-w-0">
                              <p className="font-medium text-slate-900 dark:text-[#F1F5F9] truncate">
                                {ch.title}
                              </p>
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                                <span>{ch.languages.join('/')}</span>
                                {typeof ch.pageCount === 'number' && ch.pageCount > 0 && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{ch.pageCount}p</span>
                                  </>
                                )}
                                {ch.releaseDate && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{ch.releaseDate}</span>
                                  </>
                                )}
                                {wasMovedHere && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-sans text-[#2563EB] dark:text-[#60A5FA]">
                                      Moved from {ch.originSeriesTitle}
                                    </span>
                                  </>
                                )}
                                {splitCountByEntryId && (splitCountByEntryId[ch.entryId] ?? 0) > 0 && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-sans text-emerald-700 dark:text-emerald-300 font-medium">
                                      Split into {splitCountByEntryId[ch.entryId]} ch (preserved)
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>

                            {/* Dynamic Series Switcher */}
                            {otherLanes.length === 1 && quickTargetLane ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setLanes((prev) =>
                                    moveChapterBetweenLanes(
                                      prev,
                                      ch.entryId,
                                      lane.id,
                                      quickTargetLane.id
                                    )
                                  )
                                }
                                title={`Move to ${quickTargetLane.customTitle}`}
                                className="h-7 px-2 inline-flex items-center gap-1 rounded border border-slate-200 dark:border-[#262C3D] bg-slate-50 dark:bg-[#171B26] text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                              >
                                <ArrowRightLeft className="w-3 h-3" />
                                <span>Move</span>
                              </button>
                            ) : (
                              <select
                                aria-label={`Move ${ch.title} to another series`}
                                value=""
                                onChange={(e) => {
                                  const destId = e.target.value;
                                  if (destId) {
                                    setLanes((prev) =>
                                      moveChapterBetweenLanes(prev, ch.entryId, lane.id, destId)
                                    );
                                  }
                                }}
                                className="h-7 max-w-[128px] px-1.5 rounded border border-slate-200 dark:border-[#262C3D] bg-slate-50 dark:bg-[#171B26] text-[11px] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-[#2563EB] cursor-pointer shrink-0"
                              >
                                <option value="">Move to…</option>
                                {otherLanes.map((dest) => (
                                  <option key={dest.id} value={dest.id}>
                                    {dest.customTitle}
                                    {dest.disposition === 'delete' ? ' (Delete)' : ''}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </div>

        {/* Sticky Summary & Action Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 dark:border-[#242938] bg-white dark:bg-[#12151E] shrink-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {!impact.canApply && impact.validationMessage ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-[#DC2626] dark:text-[#FCA5A5]">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{impact.validationMessage}</span>
              </span>
            ) : (
              <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                <span className="font-semibold text-[#16A34A] dark:text-[#22C55E]">
                  Keep {impact.keptWithChaptersCount} series
                </span>
                {impact.movedChapterCount > 0 && (
                  <>
                    <span aria-hidden="true" className="text-slate-400">
                      ·
                    </span>
                    <span className="text-[#2563EB] dark:text-[#60A5FA]">
                      {impact.movedChapterCount} chapter
                      {impact.movedChapterCount === 1 ? '' : 's'} moved
                    </span>
                  </>
                )}
                {impact.deletedSeriesCount > 0 && (
                  <>
                    <span aria-hidden="true" className="text-slate-400">
                      ·
                    </span>
                    <span className="text-[#DC2626] dark:text-[#F87171]">
                      Delete {impact.deletedSeriesCount} series
                      {impact.discardedChapterCount > 0
                        ? ` (${impact.discardedChapterCount} ch discarded)`
                        : ' (0 ch discarded)'}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-3.5 rounded-md text-xs font-medium border border-slate-300 dark:border-[#2A3042] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1B202E] transition-colors cursor-pointer whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!impact.canApply}
              onClick={() => {
                if (impact.canApply) {
                  onApply(lanes);
                }
              }}
              className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 disabled:cursor-not-allowed text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <GitMerge className="w-3.5 h-3.5" />
              <span>Apply Merge Changes</span>
            </button>
          </div>
        </div>
      </div>
  );

  if (isDocked) {
    return content;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-3 sm:p-5">
      {content}
    </div>
  );
};
