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
import { Button, Input, Modal, Select, SidePanel } from '../ui';

interface SeriesMergeWindowModalProps {
  selectedSeries: ArtistSeriesGroup[];
  resolvedCovers?: Record<string, string | null | undefined>;
  splitCountByEntryId?: Record<string, number>;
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
      setLanes((prev) => (prev.length === 0 ? prev : []));
      setCoverOptions((prev) => (prev.length === 0 ? prev : []));
      setOpenCoverPickerLaneId((prev) => (prev === null ? prev : null));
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

  const open = selectedSeries.length >= 2;
  if (!open) return null;

  const keptCount = lanes.filter((l) => l.disposition === 'keep').length;

  const setLaneDisposition = (laneId: string, disposition: 'keep' | 'delete') => {
    setLanes((prev) => {
      const currentKept = prev.filter((l) => l.disposition === 'keep').length;
      if (disposition === 'delete' && currentKept <= 1) return prev;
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

  const titleNode = (
    <span className="inline-flex items-center gap-2">
      <GitMerge className="w-4 h-4 text-accent shrink-0" />
      <span>Series Merge Studio</span>
      <span className="text-[12px] font-mono tabular-nums text-fg-muted">
        · {lanes.length} selected
      </span>
    </span>
  );

  const subtitleText = isDocked
    ? 'Side editor — adjust series lanes, covers, and chapter numbering.'
    : 'Move chapters between series, choose cover art, and pick kept vs. deleted series.';

  const headerActions = (
    <Button variant="secondary" size="xs" onClick={() => setIsDocked((prev) => !prev)}>
      {isDocked ? 'Expand Workspace' : 'Dock Side'}
    </Button>
  );

  const footerNode = (
    <div className="w-full flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        {!impact.canApply && impact.validationMessage ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-danger">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{impact.validationMessage}</span>
          </span>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-fg-muted font-mono tabular-nums">
            <span className="font-semibold text-ok">
              Keep {impact.keptWithChaptersCount} series
            </span>
            {impact.movedChapterCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-accent">
                  {impact.movedChapterCount} chapter{impact.movedChapterCount === 1 ? '' : 's'} moved
                </span>
              </>
            )}
            {impact.deletedSeriesCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-danger">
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
        <Button variant="secondary" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={!impact.canApply}
          onClick={() => {
            if (impact.canApply) onApply(lanes);
          }}
        >
          <GitMerge className="w-3.5 h-3.5" />
          <span>Apply Merge Changes</span>
        </Button>
      </div>
    </div>
  );

  const bodyNode = (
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
            className={`flex flex-col rounded-md border transition-opacity ${
              isDeleted
                ? 'border-danger/40 bg-inset opacity-85'
                : 'border-line bg-panel'
            }`}
          >
            <div className="p-3 border-b border-line space-y-2.5 bg-raised">
              <div className="flex items-start gap-3">
                <button
                  type="button"
                  disabled={isDeleted}
                  onClick={() =>
                    setOpenCoverPickerLaneId((prev) => (prev === lane.id ? null : lane.id))
                  }
                  title={isDeleted ? 'Deleted series' : 'Click to choose cover art'}
                  className="relative w-14 h-20 rounded border border-line bg-inset overflow-hidden shrink-0 group cursor-pointer disabled:cursor-default"
                >
                  {lane.selectedCoverUrl ? (
                    <img
                      src={lane.selectedCoverUrl}
                      alt={lane.customTitle || lane.baseTitle}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-fg-faint">
                      <ImageOff className="w-4 h-4" />
                    </div>
                  )}
                  {!isDeleted && (
                    <span className="absolute inset-x-0 bottom-0 bg-black/70 text-[10px] font-medium text-white py-0.5 text-center opacity-0 group-hover:opacity-100 transition-opacity">
                      Cover
                    </span>
                  )}
                </button>

                <div className="flex-1 min-w-0 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono tabular-nums text-fg-muted">
                      {lane.chapters.length} chapter{lane.chapters.length === 1 ? '' : 's'}
                      {lane.releaseDate ? ` · ${lane.releaseDate}` : ''}
                    </span>

                    <div
                      role="group"
                      aria-label={`Disposition for ${lane.baseTitle}`}
                      className="inline-flex items-center p-0.5 rounded bg-inset border border-line shrink-0"
                    >
                      <button
                        type="button"
                        onClick={() => setLaneDisposition(lane.id, 'keep')}
                        className={`h-6 px-2 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                          !isDeleted
                            ? 'bg-ok text-accent-fg'
                            : 'text-fg-muted hover:text-fg'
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
                            : 'Delete this series after merge'
                        }
                        onClick={() => setLaneDisposition(lane.id, 'delete')}
                        className={`h-6 px-2 text-[11px] font-medium rounded transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap ${
                          isDeleted
                            ? 'bg-danger text-accent-fg'
                            : 'text-fg-muted hover:text-danger'
                        }`}
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  <Input
                    disabled={isDeleted}
                    aria-label={`Series title for ${lane.baseTitle}`}
                    value={lane.customTitle}
                    onChange={(e) => setLaneTitle(lane.id, e.target.value)}
                    className="font-semibold"
                  />
                </div>
              </div>

              {isDeleted && (
                <div className="rounded border border-danger/35 bg-danger-bg px-2.5 py-2 text-[11px] text-danger flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {lane.chapters.length > 0
                        ? `Will delete series & discard ${lane.chapters.length} remaining chapter${lane.chapters.length === 1 ? '' : 's'}.`
                        : 'Series is empty and will be removed after merge.'}
                    </span>
                  </div>
                  {lane.chapters.length > 0 && primaryKeptLane && (
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() =>
                        setLanes((prev) =>
                          moveAllChaptersToLane(prev, lane.id, primaryKeptLane.id)
                        )
                      }
                    >
                      Move all to {primaryKeptLane.customTitle.slice(0, 22)}
                      {primaryKeptLane.customTitle.length > 22 ? '…' : ''}
                    </Button>
                  )}
                </div>
              )}

              {!isDeleted && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() =>
                      setLanes((prev) => sortLaneChapters(prev, lane.id, 'chronological-asc'))
                    }
                    title="Sort chapters chronologically (oldest first)"
                  >
                    <ArrowUpNarrowWide className="w-3 h-3" />
                    <span>Oldest</span>
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() =>
                      setLanes((prev) => sortLaneChapters(prev, lane.id, 'chronological-desc'))
                    }
                    title="Sort chapters reverse chronologically (newest first)"
                  >
                    <ArrowDownWideNarrow className="w-3 h-3" />
                    <span>Newest</span>
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() =>
                      setLanes((prev) => sortLaneChapters(prev, lane.id, 'chapter-number'))
                    }
                    title="Sort by chapter number"
                  >
                    <ListOrdered className="w-3 h-3" />
                    <span>By Ch. #</span>
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() =>
                      setLanes((prev) => autoRenumberLaneChapters(prev, lane.id))
                    }
                    title="Renumber chapters 1, 2, 3... matching display order (keeps 00 Complete Edition)"
                  >
                    <Hash className="w-3 h-3 text-accent" />
                    <span>Auto-Renumber</span>
                  </Button>
                  <Button
                    variant={isCoverOpen ? 'primary' : 'secondary'}
                    size="xs"
                    onClick={() =>
                      setOpenCoverPickerLaneId((prev) => (prev === lane.id ? null : lane.id))
                    }
                  >
                    <ImageIcon className="w-3 h-3" />
                    <span>Cover Art</span>
                  </Button>
                </div>
              )}

              {!isDeleted && isCoverOpen && (
                <div className="pt-2.5 border-t border-line space-y-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-fg-muted">
                      Choose series cover ({coverOptions.length} available)
                    </span>
                    <button
                      type="button"
                      onClick={() => setOpenCoverPickerLaneId(null)}
                      className="text-fg-faint hover:text-fg cursor-pointer"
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
                                ? 'border-accent ring-2 ring-accent/40'
                                : 'border-line opacity-80 hover:opacity-100'
                            }`}
                          >
                            <img
                              src={opt.url}
                              alt={opt.label}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                            {isPicked && (
                              <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-accent text-accent-fg flex items-center justify-center">
                                <Check className="w-2.5 h-2.5" />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex items-center gap-1.5">
                    <Input
                      type="url"
                      placeholder="Or paste custom cover image URL (https://...)"
                      value={customCoverInputs[lane.id] ?? ''}
                      onChange={(e) =>
                        setCustomCoverInputs((prev) => ({
                          ...prev,
                          [lane.id]: e.target.value,
                        }))
                      }
                      className="flex-1 text-[11px]"
                    />
                    <Button
                      variant="primary"
                      size="xs"
                      disabled={!/^https?:\/\//i.test((customCoverInputs[lane.id] || '').trim())}
                      onClick={() => {
                        const url = (customCoverInputs[lane.id] || '').trim();
                        if (/^https?:\/\//i.test(url)) {
                          setLaneCover(lane.id, url);
                          setCustomCoverInputs((prev) => ({ ...prev, [lane.id]: '' }));
                        }
                      }}
                    >
                      Use URL
                    </Button>
                  </div>
                </div>
              )}
            </div>

            <div className="divide-y divide-line max-h-[420px] overflow-y-auto">
              {lane.chapters.length === 0 ? (
                <div className="px-4 py-8 text-center text-[12px] text-fg-faint">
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
                      className={`px-3 py-2 flex items-center gap-2 text-[12px] transition-colors ${
                        wasMovedHere ? 'bg-selected' : 'hover:bg-hover'
                      }`}
                    >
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
                          className="p-0.5 text-fg-faint hover:text-fg disabled:opacity-25 cursor-pointer"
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
                          className="p-0.5 text-fg-faint hover:text-fg disabled:opacity-25 cursor-pointer"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                      </div>

                      <Input
                        disabled={isDeleted}
                        aria-label={`Chapter number for ${ch.title}`}
                        value={ch.chapterNumber}
                        onChange={(e) =>
                          updateChapterNumber(lane.id, ch.entryId, e.target.value)
                        }
                        className="w-12 text-center font-mono tabular-nums px-1 shrink-0"
                      />

                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-fg truncate">{ch.title}</p>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted font-mono tabular-nums">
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
                              <span className="font-sans text-accent">
                                Moved from {ch.originSeriesTitle}
                              </span>
                            </>
                          )}
                          {splitCountByEntryId && (splitCountByEntryId[ch.entryId] ?? 0) > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-sans text-ok font-medium">
                                Split into {splitCountByEntryId[ch.entryId]} ch (preserved)
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      {otherLanes.length === 1 && quickTargetLane ? (
                        <Button
                          variant="secondary"
                          size="xs"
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
                        >
                          <ArrowRightLeft className="w-3 h-3" />
                          <span>Move</span>
                        </Button>
                      ) : (
                        <Select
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
                          className="max-w-[132px] text-[11px] shrink-0"
                        >
                          <option value="">Move to…</option>
                          {otherLanes.map((dest) => (
                            <option key={dest.id} value={dest.id}>
                              {dest.customTitle}
                              {dest.disposition === 'delete' ? ' (Delete)' : ''}
                            </option>
                          ))}
                        </Select>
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
  );

  if (isDocked) {
    return (
      <SidePanel
        open={open}
        onClose={onClose}
        side="right"
        widthClass="w-full sm:w-[560px] lg:w-[660px]"
        title={titleNode}
        subtitle={subtitleText}
        headerActions={headerActions}
        footer={footerNode}
      >
        {bodyNode}
      </SidePanel>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="workspace"
      title={titleNode}
      subtitle={subtitleText}
      headerActions={headerActions}
      footer={footerNode}
    >
      {bodyNode}
    </Modal>
  );
};
