import React from 'react';
import { LayoutGrid, List, Table2, X } from 'lucide-react';
import { LANGUAGE_OPTIONS } from '../../modules/normalizers/LanguageCatalog';
import {
  MISSING_INFO_KIND_LABELS,
  type MissingInfoKind,
} from '../../modules/pipeline/MissingInfoAuditor';
import { Chip, SegmentedControl, Select, Switch } from '../../ui';
import {
  MISSING_KIND_ORDER,
  type CatalogDisplayLayout,
  type CatalogViewMode,
  type CurationFilterMode,
  type SortMode,
  type UploadStatusFilter,
} from './catalogUtils';

export interface CatalogFilterBarProps {
  viewMode: CatalogViewMode;
  onViewModeChange: (mode: CatalogViewMode) => void;
  displayLayout: CatalogDisplayLayout;
  onDisplayLayoutChange: (layout: CatalogDisplayLayout) => void;
  uploadFilter: UploadStatusFilter;
  onUploadFilterChange: (val: UploadStatusFilter) => void;
  missingFilter: 'all' | 'any-missing' | 'complete' | MissingInfoKind;
  onMissingFilterChange: (val: 'all' | 'any-missing' | 'complete' | MissingInfoKind) => void;
  languageFilter: string;
  onLanguageFilterChange: (val: string) => void;
  curationFilter: CurationFilterMode;
  onCurationFilterChange: (val: CurationFilterMode) => void;
  sortMode: SortMode;
  onSortModeChange: (val: SortMode) => void;
  availableLanguages: string[];
  shownCount: number;
  totalCount: number;
  missingCount: number;
}

export const CatalogFilterBar: React.FC<CatalogFilterBarProps> = ({
  viewMode,
  onViewModeChange,
  displayLayout,
  onDisplayLayoutChange,
  uploadFilter,
  onUploadFilterChange,
  missingFilter,
  onMissingFilterChange,
  languageFilter,
  onLanguageFilterChange,
  curationFilter,
  onCurationFilterChange,
  sortMode,
  onSortModeChange,
  availableLanguages,
  shownCount,
  totalCount,
  missingCount,
}) => {
  const activeChips: Array<{ id: string; label: string; onClear: () => void }> = [];
  if (uploadFilter !== 'all') {
    activeChips.push({
      id: 'upload',
      label: `Status: ${uploadFilter}`,
      onClear: () => onUploadFilterChange('all'),
    });
  }
  if (missingFilter !== 'all') {
    activeChips.push({
      id: 'missing',
      label:
        missingFilter === 'any-missing'
          ? 'Missing info'
          : missingFilter === 'complete'
            ? 'No missing info'
            : `Missing: ${MISSING_INFO_KIND_LABELS[missingFilter]}`,
      onClear: () => onMissingFilterChange('all'),
    });
  }
  if (languageFilter !== 'all') {
    activeChips.push({
      id: 'lang',
      label: `Lang: ${languageFilter.toUpperCase()}`,
      onClear: () => onLanguageFilterChange('all'),
    });
  }
  if (curationFilter !== 'all') {
    activeChips.push({
      id: 'curation',
      label: `State: ${curationFilter.replace('_', ' ')}`,
      onClear: () => onCurationFilterChange('all'),
    });
  }

  return (
    <div className="px-3 py-1.5 border-b border-line bg-raised flex flex-col gap-1.5 shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Select
            aria-label="Filter by upload status"
            value={uploadFilter}
            onChange={(e) => onUploadFilterChange(e.target.value as UploadStatusFilter)}
            className="w-auto min-w-[125px] text-[12px]"
          >
            <option value="all">All status</option>
            <option value="ready">Ready to upload</option>
            <option value="needs-source">Needs source</option>
            <option value="on-mangadot">On MangaDot</option>
            <option value="uploaded">Uploaded</option>
            <option value="excluded">Excluded</option>
          </Select>

          <Select
            aria-label="Filter by missing info"
            value={missingFilter}
            onChange={(e) =>
              onMissingFilterChange(
                e.target.value as 'all' | 'any-missing' | 'complete' | MissingInfoKind
              )
            }
            className="w-auto min-w-[135px] text-[12px]"
          >
            <option value="all">All completeness</option>
            <option value="any-missing">Missing info ({missingCount})</option>
            <option value="complete">Complete metadata</option>
            {MISSING_KIND_ORDER.map((kind) => (
              <option key={kind} value={kind}>
                Missing: {MISSING_INFO_KIND_LABELS[kind]}
              </option>
            ))}
          </Select>

          <Select
            aria-label="Filter by language"
            value={languageFilter}
            onChange={(e) => onLanguageFilterChange(e.target.value)}
            className="w-auto min-w-[115px] text-[12px]"
          >
            <option value="all">All languages</option>
            {availableLanguages.map((code) => {
              const opt = LANGUAGE_OPTIONS.find((l) => l.code === code);
              return (
                <option key={code} value={code}>
                  {opt ? `${opt.label} (${opt.fullName})` : code.toUpperCase()}
                </option>
              );
            })}
          </Select>

          {viewMode === 'grouped' && (
            <Select
              aria-label="Filter by curation state"
              value={curationFilter}
              onChange={(e) => onCurationFilterChange(e.target.value as CurationFilterMode)}
              className="w-auto min-w-[125px] text-[12px]"
            >
              <option value="all">All curation</option>
              <option value="todo">Todo</option>
              <option value="in_progress">In progress</option>
              <option value="needs_attention">Needs attention</option>
              <option value="done">Done</option>
              <option value="stale">Stale Done</option>
            </Select>
          )}

          <Select
            aria-label="Sort catalog results"
            value={sortMode}
            onChange={(e) => onSortModeChange(e.target.value as SortMode)}
            className="w-auto min-w-[125px] text-[12px]"
          >
            <option value="ready">Sort: Ready first</option>
            <option value="missing">Sort: Missing info</option>
            <option value="chapters">Sort: Most chapters</option>
            <option value="newest">Sort: Newest</option>
            <option value="oldest">Sort: Oldest</option>
            <option value="title">Sort: Title A–Z</option>
          </Select>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <Switch
            checked={viewMode === 'grouped'}
            onChange={(checked) => onViewModeChange(checked ? 'grouped' : 'flat')}
            label="Group by series"
          />

          <SegmentedControl<CatalogDisplayLayout>
            ariaLabel="Catalog display layout"
            value={displayLayout}
            onChange={onDisplayLayoutChange}
            options={[
              { value: 'table', label: 'Table', icon: <Table2 className="w-3.5 h-3.5" /> },
              { value: 'grid', label: 'Grid', icon: <LayoutGrid className="w-3.5 h-3.5" /> },
              { value: 'compact', label: 'Compact', icon: <List className="w-3.5 h-3.5" /> },
            ]}
          />

          <span className="text-[11px] font-mono tabular-nums text-fg-muted whitespace-nowrap">
            {shownCount} / {totalCount}
          </span>
        </div>
      </div>

      {activeChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {activeChips.map((chip) => (
            <Chip key={chip.id} label={chip.label} onRemove={chip.onClear} />
          ))}
          <button
            type="button"
            onClick={() => {
              onUploadFilterChange('all');
              onMissingFilterChange('all');
              onLanguageFilterChange('all');
              onCurationFilterChange('all');
            }}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] text-fg-faint hover:text-fg cursor-pointer"
          >
            <X className="w-3 h-3" />
            <span>Reset filters</span>
          </button>
        </div>
      )}
    </div>
  );
};
