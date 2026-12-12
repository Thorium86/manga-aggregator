import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ArtistProgressRecord,
  ArtistQueueState,
  ArtistSearchScope,
  ArtistSeriesGroup,
  BorderlineLinkDecision,
  ChapterGroupingOverrides,
  ClassificationRule,
  CurationBackupSummary,
  CurationHistoryEntry,
  SeriesCurationState,
  SeriesStatusRecord,
} from '../../core/types';
import {
  computeSeriesVerificationFingerprint,
  computeUnmergeAction,
  type UnmergeMode,
} from '../../modules/pipeline/CurationWorkflowEngine';
import {
  applyBorderlineLinkDecision,
  applyMergeWindowPlan,
  buildMemberSetKey,
  type MergeSeriesLane,
} from '../../modules/pipeline/SeriesMergePlanner';
import {
  migrateSplitsAcrossMerge,
  type SeriesSplitSourceSnapshot,
} from '../../modules/pipeline/ChapterSplitManager';
import type { PipelineChapterDraft } from '../../types/api';
import type { WorkbenchEditSnapshot } from '../../components/MangaDotUploadWorkbench';
import { useWorkbench } from '../../state/WorkbenchContext';
import {
  EMPTY_ARTIST_QUEUE,
  EMPTY_OVERRIDES,
  getSeriesEditKey,
  type RedoHistoryEntry,
} from './catalogUtils';

const MAX_HISTORY_PER_ARTIST = 50;
const EMPTY_HISTORY: CurationHistoryEntry[] = [];
const EMPTY_REDO: RedoHistoryEntry[] = [];

export interface UseCatalogCurationOptions {
  artistKey: string;
  artistQuery: string;
  scope: ArtistSearchScope;
  allEntryIds: string[];
  seriesGroups: ArtistSeriesGroup[];
  sessionEdits: Record<string, WorkbenchEditSnapshot>;
  setSessionEdits: React.Dispatch<React.SetStateAction<Record<string, WorkbenchEditSnapshot>>>;
  getSeriesChapters: (series: ArtistSeriesGroup) => PipelineChapterDraft[];
  selectedSeriesId: string | null;
  setSelectedSeriesId: (id: string | null) => void;
}

export function useCatalogCuration({
  artistKey,
  artistQuery,
  scope,
  allEntryIds,
  seriesGroups,
  sessionEdits,
  setSessionEdits,
  getSeriesChapters,
  selectedSeriesId,
  setSelectedSeriesId,
}: UseCatalogCurationOptions) {
  const { pushToast, logActivity } = useWorkbench();

  const [overrides, setOverrides] = useState<ChapterGroupingOverrides>(EMPTY_OVERRIDES);
  const [overridesEditedLocally, setOverridesEditedLocally] = useState(false);
  const [seriesStatuses, setSeriesStatuses] = useState<Record<string, SeriesStatusRecord>>({});
  const [artistHistoryByKey, setArtistHistoryByKey] = useState<
    Record<string, CurationHistoryEntry[]>
  >({});
  const [redoStackByKey, setRedoStackByKey] = useState<Record<string, RedoHistoryEntry[]>>({});
  const [classificationRules, setClassificationRules] = useState<ClassificationRule[]>([]);
  const [artistQueue, setArtistQueue] = useState<ArtistQueueState>(EMPTY_ARTIST_QUEUE);
  const [artistProgressByKey, setArtistProgressByKey] = useState<
    Record<string, ArtistProgressRecord>
  >({});
  const [curationBackups, setCurationBackups] = useState<CurationBackupSummary[]>([]);
  const [restoringBackup, setRestoringBackup] = useState(false);

  const activeHistory = artistHistoryByKey[artistKey] ?? EMPTY_HISTORY;
  const activeRedo = redoStackByKey[artistKey] ?? EMPTY_REDO;

  const refreshCurationBackups = useCallback(async () => {
    try {
      const res = await fetch('/api/curation/backups');
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; backups?: CurationBackupSummary[] };
      if (data.ok && Array.isArray(data.backups)) setCurationBackups(data.backups);
    } catch {
      // non-fatal
    }
  }, []);

  const hydrateCurationState = useCallback(async () => {
    try {
      const res = await fetch('/api/curation/state');
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        registry?: {
          seriesStatuses?: Record<string, SeriesStatusRecord>;
          artistHistory?: Record<string, CurationHistoryEntry[]>;
          classificationRules?: ClassificationRule[];
          artistQueue?: ArtistQueueState;
          artistProgress?: Record<string, ArtistProgressRecord>;
        };
        backups?: CurationBackupSummary[];
      };
      if (!data.ok || !data.registry) return;
      const reg = data.registry;
      if (reg.seriesStatuses) setSeriesStatuses(reg.seriesStatuses);
      if (reg.artistHistory) setArtistHistoryByKey(reg.artistHistory);
      if (Array.isArray(reg.classificationRules)) setClassificationRules(reg.classificationRules);
      if (reg.artistQueue) setArtistQueue(reg.artistQueue);
      if (reg.artistProgress) setArtistProgressByKey(reg.artistProgress);
      if (Array.isArray(data.backups)) setCurationBackups(data.backups);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void hydrateCurationState();
    void refreshCurationBackups();
  }, [hydrateCurationState, refreshCurationBackups]);

  const persistCurationPatch = useCallback(
    (patch: {
      artist?: string;
      scope?: ArtistSearchScope;
      artistKey?: string;
      overrides?: ChapterGroupingOverrides;
      scopedEntryIds?: string[];
      seriesStatuses?: Record<string, SeriesStatusRecord>;
      scopedStatusKeys?: string[];
      historyForArtist?: CurationHistoryEntry[];
      classificationRules?: ClassificationRule[];
      artistQueue?: ArtistQueueState;
      artistProgressEntry?: ArtistProgressRecord;
    }) => {
      fetch('/api/curation/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
        .then((res) => {
          if (res.ok) void refreshCurationBackups();
        })
        .catch(() => {
          // non-fatal
        });
    },
    [refreshCurationBackups]
  );

  const handleUndo = useCallback(() => {
    const list = artistHistoryByKey[artistKey] ?? [];
    if (list.length === 0) return;
    const latest = list[list.length - 1];
    const remaining = list.slice(0, -1);

    setRedoStackByKey((prev) => ({
      ...prev,
      [artistKey]: [
        ...(prev[artistKey] ?? []),
        {
          label: latest.label,
          overridesAfter: overrides,
          sessionEditsAfter: sessionEdits,
          selectionAfter: { selectedSeriesId },
        },
      ].slice(-MAX_HISTORY_PER_ARTIST),
    }));

    setArtistHistoryByKey((prev) => ({ ...prev, [artistKey]: remaining }));
    setOverrides(latest.overridesBefore);
    setOverridesEditedLocally(true);
    if (latest.sessionEditsBefore) {
      setSessionEdits(latest.sessionEditsBefore as Record<string, WorkbenchEditSnapshot>);
    }
    if (latest.selectionBefore?.selectedSeriesId !== undefined) {
      setSelectedSeriesId(latest.selectionBefore.selectedSeriesId ?? null);
    }

    persistCurationPatch({
      artist: artistQuery.trim() || undefined,
      scope,
      artistKey,
      overrides: latest.overridesBefore,
      scopedEntryIds: allEntryIds.length > 0 ? allEntryIds : undefined,
      historyForArtist: remaining,
    });
    logActivity('Curation', `Undid: ${latest.label}`, 'info');
  }, [
    allEntryIds,
    artistHistoryByKey,
    artistKey,
    artistQuery,
    logActivity,
    overrides,
    persistCurationPatch,
    scope,
    selectedSeriesId,
    sessionEdits,
    setSelectedSeriesId,
    setSessionEdits,
  ]);

  const handleRedo = useCallback(() => {
    const stack = redoStackByKey[artistKey] ?? [];
    if (stack.length === 0) return;
    const nextRedo = stack[stack.length - 1];
    const remainingRedo = stack.slice(0, -1);

    const entry: CurationHistoryEntry = {
      id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      label: nextRedo.label,
      overridesBefore: overrides,
      sessionEditsBefore: sessionEdits,
      selectionBefore: { selectedSeriesId },
    };

    const nextHistory = [...(artistHistoryByKey[artistKey] ?? []), entry].slice(
      -MAX_HISTORY_PER_ARTIST
    );
    setRedoStackByKey((prev) => ({ ...prev, [artistKey]: remainingRedo }));
    setArtistHistoryByKey((prev) => ({ ...prev, [artistKey]: nextHistory }));
    setOverrides(nextRedo.overridesAfter);
    setOverridesEditedLocally(true);
    if (nextRedo.sessionEditsAfter) {
      setSessionEdits(nextRedo.sessionEditsAfter);
    }
    if (nextRedo.selectionAfter?.selectedSeriesId !== undefined) {
      setSelectedSeriesId(nextRedo.selectionAfter.selectedSeriesId ?? null);
    }

    persistCurationPatch({
      artist: artistQuery.trim() || undefined,
      scope,
      artistKey,
      overrides: nextRedo.overridesAfter,
      scopedEntryIds: allEntryIds.length > 0 ? allEntryIds : undefined,
      historyForArtist: nextHistory,
    });
    logActivity('Curation', `Redid: ${nextRedo.label}`, 'info');
  }, [
    allEntryIds,
    artistHistoryByKey,
    artistKey,
    artistQuery,
    logActivity,
    overrides,
    persistCurationPatch,
    redoStackByKey,
    scope,
    selectedSeriesId,
    sessionEdits,
    setSelectedSeriesId,
    setSessionEdits,
  ]);

  const commitCuration = useCallback(
    (
      label: string,
      nextOverrides: ChapterGroupingOverrides,
      opts?: {
        nextSessionEdits?: Record<string, WorkbenchEditSnapshot>;
        nextSelectedSeriesId?: string | null;
        showUndoToast?: boolean;
      }
    ) => {
      const historyEntry: CurationHistoryEntry = {
        id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        label,
        overridesBefore: overrides,
        sessionEditsBefore: sessionEdits,
        selectionBefore: { selectedSeriesId },
      };

      const nextHistory = [...(artistHistoryByKey[artistKey] ?? []), historyEntry].slice(
        -MAX_HISTORY_PER_ARTIST
      );

      setArtistHistoryByKey((prev) => ({ ...prev, [artistKey]: nextHistory }));
      setRedoStackByKey((prev) => ({ ...prev, [artistKey]: [] }));
      setOverrides(nextOverrides);
      setOverridesEditedLocally(true);

      if (opts?.nextSessionEdits) {
        setSessionEdits(opts.nextSessionEdits);
      }
      if (opts?.nextSelectedSeriesId !== undefined) {
        setSelectedSeriesId(opts.nextSelectedSeriesId);
      }

      persistCurationPatch({
        artist: artistQuery.trim() || undefined,
        scope,
        artistKey,
        overrides: nextOverrides,
        scopedEntryIds: allEntryIds.length > 0 ? allEntryIds : undefined,
        historyForArtist: nextHistory,
      });

      if (opts?.showUndoToast !== false) {
        pushToast(label, {
          tone: 'info',
          actionLabel: 'Undo',
          onAction: () => {
            // Roll back to exact snapshot captured above
            setOverrides(historyEntry.overridesBefore);
            setOverridesEditedLocally(true);
            if (historyEntry.sessionEditsBefore) {
              setSessionEdits(
                historyEntry.sessionEditsBefore as Record<string, WorkbenchEditSnapshot>
              );
            }
            setArtistHistoryByKey((prev) => ({
              ...prev,
              [artistKey]: (prev[artistKey] ?? []).filter((h) => h.id !== historyEntry.id),
            }));
            persistCurationPatch({
              artist: artistQuery.trim() || undefined,
              scope,
              artistKey,
              overrides: historyEntry.overridesBefore,
              scopedEntryIds: allEntryIds.length > 0 ? allEntryIds : undefined,
            });
          },
        });
      }
    },
    [
      allEntryIds,
      artistHistoryByKey,
      artistKey,
      artistQuery,
      overrides,
      persistCurationPatch,
      pushToast,
      scope,
      selectedSeriesId,
      sessionEdits,
      setSelectedSeriesId,
      setSessionEdits,
    ]
  );

  const handleRestoreHistoryBefore = useCallback(
    (entryId: string) => {
      const list = artistHistoryByKey[artistKey] ?? [];
      const idx = list.findIndex((e) => e.id === entryId);
      if (idx < 0) return;
      const target = list[idx];
      const nextHistory = list.slice(0, idx);
      setArtistHistoryByKey((prev) => ({ ...prev, [artistKey]: nextHistory }));
      setRedoStackByKey((prev) => ({ ...prev, [artistKey]: [] }));
      setOverrides(target.overridesBefore);
      setOverridesEditedLocally(true);
      if (target.sessionEditsBefore) {
        setSessionEdits(target.sessionEditsBefore as Record<string, WorkbenchEditSnapshot>);
      }
      persistCurationPatch({
        artist: artistQuery.trim() || undefined,
        scope,
        artistKey,
        overrides: target.overridesBefore,
        scopedEntryIds: allEntryIds.length > 0 ? allEntryIds : undefined,
        historyForArtist: nextHistory,
      });
      pushToast(`Restored state to before "${target.label}"`, { tone: 'ok' });
    },
    [
      allEntryIds,
      artistHistoryByKey,
      artistKey,
      artistQuery,
      persistCurationPatch,
      pushToast,
      scope,
      setSessionEdits,
    ]
  );

  const handleRestoreDiskBackup = useCallback(
    async (filename: string) => {
      setRestoringBackup(true);
      try {
        const res = await fetch('/api/curation/backups/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename }),
        });
        if (!res.ok) throw new Error('Backup restore failed');
        await hydrateCurationState();
        pushToast(`Restored curation backup ${filename}`, { tone: 'ok' });
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Unable to restore backup.', {
          tone: 'danger',
        });
      } finally {
        setRestoringBackup(false);
      }
    },
    [hydrateCurationState, pushToast]
  );

  const setSeriesCurationState = useCallback(
    (
      series: ArtistSeriesGroup,
      nextState: SeriesCurationState,
      options?: {
        note?: string;
        acknowledgedChecks?: string[];
        intentionalCompleteEditionIds?: string[];
      }
    ) => {
      const memberIds = series.chapters.map((c) => c.entryId);
      const memberKey = buildMemberSetKey(memberIds);
      const editKey = getSeriesEditKey(series.id);
      const snap = sessionEdits[editKey];
      const chapters = snap?.isDirty && snap.chapters ? snap.chapters : getSeriesChapters(series);
      const fp = computeSeriesVerificationFingerprint(series, chapters, snap?.splitBackups ?? []);
      const existingRec = seriesStatuses[memberKey];

      const nextRecord: SeriesStatusRecord = {
        memberIds,
        status: nextState,
        note: options?.note ?? existingRec?.note,
        verifiedFingerprint:
          nextState === 'done' ? fp : existingRec?.verifiedFingerprint,
        acknowledgedChecks: options?.acknowledgedChecks ?? existingRec?.acknowledgedChecks,
        intentionalCompleteEditionIds:
          options?.intentionalCompleteEditionIds ?? existingRec?.intentionalCompleteEditionIds,
        updatedAt: new Date().toISOString(),
      };

      setSeriesStatuses((prev) => ({ ...prev, [memberKey]: nextRecord }));
      persistCurationPatch({
        artistKey,
        seriesStatuses: { [memberKey]: nextRecord },
        scopedStatusKeys: [memberKey],
      });
    },
    [artistKey, getSeriesChapters, persistCurationPatch, seriesStatuses, sessionEdits]
  );

  const handleApplyMergeWindow = useCallback(
    (lanes: MergeSeriesLane[]) => {
      const { nextOverrides } = applyMergeWindowPlan(overrides, lanes);

      // Preserve page splits across merge using migrateSplitsAcrossMerge
      const sourceSnapshots: SeriesSplitSourceSnapshot[] = [];
      for (const grp of seriesGroups) {
        const snap = sessionEdits[getSeriesEditKey(grp.id)];
        if (snap && (snap.splitBackups?.length || snap.isDirty)) {
          sourceSnapshots.push({
            seriesId: grp.id,
            chapters: snap.chapters,
            splitBackups: snap.splitBackups ?? [],
          });
        }
      }

      const nextEdits = { ...sessionEdits };
      const keptLanes = lanes.filter((l) => l.disposition === 'keep' && l.chapters.length > 0);
      for (const lane of keptLanes) {
        const memberIds = lane.chapters.map((c) => c.entryId);
        const migrated = migrateSplitsAcrossMerge({
          includedEntryIds: new Set(memberIds),
          sourceSnapshots,
          baseMergedChapters: lane.chapters.map((c) => ({
            id: `ch-${c.entryId}`,
            chapterNumber: c.chapterNumber,
            volume: '',
            title: c.title,
            language: c.languages[0] || 'en',
            scanlationGroup: '',
            segments: [],
          })),
        });
        if (migrated.splitBackups.length > 0) {
          const destKey = getSeriesEditKey(lane.id);
          const existingSnap = nextEdits[destKey];
          if (existingSnap) {
            nextEdits[destKey] = {
              ...existingSnap,
              chapters: migrated.chapters,
              splitBackups: migrated.splitBackups,
              isDirty: true,
            };
          }
        }
      }

      const targetTitle = keptLanes[0]?.customTitle || 'series';
      commitCuration(`Merged ${lanes.length} series into "${targetTitle}"`, nextOverrides, {
        nextSessionEdits: nextEdits,
        showUndoToast: true,
      });
    },
    [commitCuration, overrides, seriesGroups, sessionEdits]
  );

  const handleUnmergeSeries = useCallback(
    (series: ArtistSeriesGroup, mode: UnmergeMode) => {
      const result = computeUnmergeAction(overrides, series, mode, activeHistory);
      commitCuration(`Unmerged "${series.baseTitle}" (${mode})`, result.nextOverrides, {
        nextSessionEdits: result.restoredSessionEdits as
          | Record<string, WorkbenchEditSnapshot>
          | undefined,
        showUndoToast: true,
      });
    },
    [activeHistory, commitCuration, overrides]
  );

  const handleDecideBorderline = useCallback(
    (
      candidateId: string,
      entryIds: string[],
      decision: BorderlineLinkDecision,
      label?: string
    ) => {
      const nextOverrides = applyBorderlineLinkDecision(
        overrides,
        {
          id: candidateId,
          leftEntryId: entryIds[0] ?? '',
          rightEntryId: entryIds[1] ?? '',
        },
        decision
      );
      commitCuration(
        label || `${decision === 'confirmed' ? 'Confirmed' : 'Rejected'} link suggestion`,
        nextOverrides,
        { showUndoToast: true }
      );
    },
    [commitCuration, overrides]
  );

  const handleSaveRules = useCallback(
    (nextRules: ClassificationRule[]) => {
      setClassificationRules(nextRules);
      persistCurationPatch({ classificationRules: nextRules });
    },
    [persistCurationPatch]
  );

  return useMemo(
    () => ({
      overrides,
      setOverrides,
      overridesEditedLocally,
      setOverridesEditedLocally,
      seriesStatuses,
      setSeriesCurationState,
      activeHistory,
      activeRedo,
      classificationRules,
      handleSaveRules,
      artistQueue,
      setArtistQueue,
      artistProgressByKey,
      curationBackups,
      restoringBackup,
      commitCuration,
      handleUndo,
      handleRedo,
      handleRestoreHistoryBefore,
      handleRestoreDiskBackup,
      handleApplyMergeWindow,
      handleUnmergeSeries,
      handleDecideBorderline,
      persistCurationPatch,
    }),
    [
      overrides,
      overridesEditedLocally,
      seriesStatuses,
      setSeriesCurationState,
      activeHistory,
      activeRedo,
      classificationRules,
      handleSaveRules,
      artistQueue,
      artistProgressByKey,
      curationBackups,
      restoringBackup,
      commitCuration,
      handleUndo,
      handleRedo,
      handleRestoreHistoryBefore,
      handleRestoreDiskBackup,
      handleApplyMergeWindow,
      handleUnmergeSeries,
      handleDecideBorderline,
      persistCurationPatch,
    ]
  );
}
