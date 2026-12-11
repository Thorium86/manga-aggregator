import React, { useMemo } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  GitFork,
  ImageOff,
  Sparkles,
} from 'lucide-react';
import type { ArtistCatalogEntry, ArtistSeriesGroup, CatalogSourceName } from '../../core/types';
import type { ResolvedSeriesStatus } from '../../modules/pipeline/CurationWorkflowEngine';
import type { MissingInfoReport } from '../../modules/pipeline/MissingInfoAuditor';
import { isSafeHttpUrl } from '../../types/api';
import { Badge, DataTable, type DataTableColumn } from '../../ui';
import {
  formatPrimaryIdentifier,
  formatSourceName,
  type AcquisitionCoverage,
  type ResolvedUploadBadge,
} from './catalogUtils';

export interface CatalogTableRow {
  id: string;
  kind: 'series' | 'entry';
  title: string;
  subtitle?: string;
  coverUrl?: string | null;
  chapterCount: number;
  sourcedCount: number;
  sources: CatalogSourceName[];
  languages: string[];
  uploadBadge: ResolvedUploadBadge;
  missingReport: MissingInfoReport;
  curationStatus?: ResolvedSeriesStatus;
  isExcluded: boolean;
  isManualMerge: boolean;
  isEdited: boolean;
  hasLocalCache: boolean;
  series?: ArtistSeriesGroup;
  entry?: ArtistCatalogEntry;
  coverage: AcquisitionCoverage;
}

export interface CatalogTableProps {
  rows: CatalogTableRow[];
  selectedIds: Set<string>;
  onSelectedIdsChange: (next: Set<string>) => void;
  activeRowId: string | null;
  onActivateRow: (row: CatalogTableRow) => void;
  onSelectSimilar?: (series: ArtistSeriesGroup) => void;
  onUnmergeSeries?: (series: ArtistSeriesGroup) => void;
  onToggleExclude: (row: CatalogTableRow) => void;
}

export const CatalogTable: React.FC<CatalogTableProps> = ({
  rows,
  selectedIds,
  onSelectedIdsChange,
  activeRowId,
  onActivateRow,
  onSelectSimilar,
  onUnmergeSeries,
  onToggleExclude,
}) => {
  const columns = useMemo<DataTableColumn<CatalogTableRow>[]>(
    () => [
      {
        id: 'title',
        header: 'Title',
        width: 340,
        minWidth: 200,
        sortable: true,
        sortValue: (r) => r.title.toLowerCase(),
        render: (r) => (
          <div className="flex items-center gap-2.5 min-w-0 py-0.5">
            <div className="w-7 h-9 rounded border border-line bg-inset overflow-hidden shrink-0 flex items-center justify-center">
              {r.coverUrl && isSafeHttpUrl(r.coverUrl) ? (
                <img
                  src={r.coverUrl}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <ImageOff className="w-3 h-3 text-fg-faint" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-medium text-fg truncate">{r.title}</span>
                {r.isManualMerge && (
                  <Badge tone="info" className="shrink-0">
                    Merged
                  </Badge>
                )}
                {r.isEdited && (
                  <Badge tone="accent" className="shrink-0">
                    Edited
                  </Badge>
                )}
                {r.hasLocalCache && (
                  <Badge tone="ok" className="shrink-0">
                    Local
                  </Badge>
                )}
              </div>
              {r.subtitle && (
                <p className="text-[11px] font-mono text-fg-faint truncate">{r.subtitle}</p>
              )}
            </div>
          </div>
        ),
      },
      {
        id: 'chapters',
        header: 'Ch.',
        width: 84,
        align: 'right',
        sortable: true,
        sortValue: (r) => r.chapterCount,
        render: (r) => (
          <span
            className={`font-mono tabular-nums ${
              r.coverage.ready ? 'text-fg' : 'text-warn'
            }`}
            title={`${r.sourcedCount} of ${r.chapterCount} chapters have acquirable sources`}
          >
            {r.sourcedCount}/{r.chapterCount}
          </span>
        ),
      },
      {
        id: 'sources',
        header: 'Sources',
        width: 150,
        render: (r) => (
          <div className="flex items-center gap-1 truncate">
            {r.sources.slice(0, 3).map((src) => (
              <span
                key={src}
                className="px-1.5 py-0.5 rounded bg-inset border border-line text-[10px] font-mono text-fg-muted"
              >
                {formatSourceName(src)}
              </span>
            ))}
            {r.sources.length > 3 && (
              <span className="text-[10px] font-mono text-fg-faint">+{r.sources.length - 3}</span>
            )}
          </div>
        ),
      },
      {
        id: 'languages',
        header: 'Lang',
        width: 96,
        render: (r) => (
          <span className="font-mono text-[11px] text-fg-muted uppercase truncate">
            {r.languages.slice(0, 3).join(', ') || '—'}
          </span>
        ),
      },
      {
        id: 'upload',
        header: 'Upload',
        width: 112,
        sortable: true,
        sortValue: (r) => r.uploadBadge.state,
        render: (r) => {
          if (r.isExcluded) return <Badge tone="neutral">Excluded</Badge>;
          if (r.uploadBadge.state === 'uploaded') {
            return <Badge tone="ok">Uploaded #{r.uploadBadge.mangaId}</Badge>;
          }
          if (r.uploadBadge.state === 'existing') {
            return <Badge tone="info">On MD #{r.uploadBadge.mangaId}</Badge>;
          }
          if (r.uploadBadge.state === 'new') {
            return <Badge tone="neutral">Not on MD</Badge>;
          }
          return <span className="text-[11px] text-fg-faint">Unchecked</span>;
        },
      },
      {
        id: 'missing',
        header: 'Missing',
        width: 100,
        sortable: true,
        sortValue: (r) => r.missingReport.items.length,
        render: (r) =>
          r.missingReport.items.length === 0 ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-ok">
              <CheckCircle2 className="w-3 h-3" />
              <span>OK</span>
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1 text-[11px] text-warn font-mono tabular-nums"
              title={r.missingReport.items.map((i) => i.label).join(', ')}
            >
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>{r.missingReport.items.length}</span>
            </span>
          ),
      },
      {
        id: 'curation',
        header: 'State',
        width: 115,
        sortable: true,
        sortValue: (r) => (r.curationStatus?.isStale ? 'stale' : r.curationStatus?.state ?? 'todo'),
        render: (r) => {
          if (!r.curationStatus) return <span className="text-[11px] text-fg-faint">—</span>;
          if (r.curationStatus.isStale) return <Badge tone="warn">Stale Done</Badge>;
          const st = r.curationStatus.state;
          if (st === 'done') return <Badge tone="ok">Done</Badge>;
          if (st === 'needs_attention') return <Badge tone="danger">Flagged</Badge>;
          if (st === 'in_progress') return <Badge tone="info">In progress</Badge>;
          if (st === 'excluded') return <Badge tone="neutral">Excluded</Badge>;
          return <span className="text-[11px] text-fg-faint">Todo</span>;
        },
      },
    ],
    []
  );

  const handleToggleRowSelect = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelectedIdsChange(next);
  };

  const handleSelectAllVisible = (checked: boolean) => {
    if (!checked) {
      onSelectedIdsChange(new Set());
    } else {
      onSelectedIdsChange(new Set(rows.map((r) => r.id)));
    }
  };

  return (
    <DataTable
      rows={rows}
      columns={columns}
      getRowId={(r) => r.id}
      selectedIds={selectedIds}
      onToggleRowSelect={handleToggleRowSelect}
      onSelectAllVisible={handleSelectAllVisible}
      activeRowId={activeRowId}
      onRowClick={onActivateRow}
      storageKey="catalog-main-table"
      renderRowActions={(r) => (
        <div className="inline-flex items-center gap-1">
          {r.series && onSelectSimilar && (
            <button
              type="button"
              onClick={() => onSelectSimilar(r.series!)}
              title="Select series with similar titles"
              className="h-6 px-1.5 rounded border border-line bg-panel text-[11px] text-fg-muted hover:text-fg hover:bg-hover inline-flex items-center gap-1 cursor-pointer"
            >
              <Sparkles className="w-3 h-3" />
              <span>Similar</span>
            </button>
          )}
          {r.series && r.isManualMerge && onUnmergeSeries && (
            <button
              type="button"
              onClick={() => onUnmergeSeries(r.series!)}
              title="Unmerge this series"
              className="h-6 px-1.5 rounded border border-line bg-panel text-[11px] text-fg-muted hover:text-fg hover:bg-hover inline-flex items-center gap-1 cursor-pointer"
            >
              <GitFork className="w-3 h-3" />
              <span>Unmerge</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onToggleExclude(r)}
            title={r.isExcluded ? 'Restore work' : 'Exclude work'}
            className="h-6 w-6 rounded border border-line bg-panel text-fg-muted hover:text-danger hover:bg-danger-bg inline-flex items-center justify-center cursor-pointer"
          >
            <Ban className="w-3 h-3" />
          </button>
        </div>
      )}
    />
  );
};

export function formatRowSubtitle(entry?: ArtistCatalogEntry, series?: ArtistSeriesGroup): string | undefined {
  if (series) {
    const primary = (series.chapters.find((c) => c.entryId === series.primaryChapterId) ?? series.chapters[0])?.entry;
    const id = primary ? formatPrimaryIdentifier(primary.identifiers) : null;
    return id ? `${id} · ${series.chapters.length} works` : `${series.chapters.length} works`;
  }
  if (entry) {
    return formatPrimaryIdentifier(entry.identifiers) ?? undefined;
  }
  return undefined;
}
