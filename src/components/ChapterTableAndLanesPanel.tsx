import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Check,
  Columns3,
  GripVertical,
  Hash,
  Image as ImageIcon,
  ImageOff,
  Plus,
  Sparkles,
  Table2,
  Trash2,
  Wand2,
} from 'lucide-react';
import {
  isSafeHttpUrl,
  type ArtistSeriesGroup,
  type ChapterTypeKind,
  type ClassificationRule,
  type PipelineChapterDraft,
} from '../types/api';
import {
  LANGUAGE_OPTIONS,
  normalizeLanguageCode,
} from '../modules/normalizers/LanguageCatalog';
import {
  applyClassificationRulesToChapters,
  buildLanguageLaneMatrix,
  detectChapterDuplicatesAndGaps,
  inferChapterClassifications,
} from '../modules/pipeline/CurationWorkflowEngine';

interface ChapterTableAndLanesPanelProps {
  series: ArtistSeriesGroup;
  artistKey: string;
  chapters: PipelineChapterDraft[];
  currentTitle: string;
  currentCoverUrl: string;
  rules: ClassificationRule[];
  onChangeChapters: (nextChapters: PipelineChapterDraft[], actionLabel: string) => void;
  onSelectTitle: (nextTitle: string) => void;
  onSelectCover: (nextCoverUrl: string) => void;
  onSaveRules: (nextRules: ClassificationRule[]) => void;
}

const CHAPTER_TYPE_OPTIONS: Array<{ value: ChapterTypeKind; label: string }> = [
  { value: 'chapter', label: 'Chapter' },
  { value: 'volume', label: 'Volume' },
  { value: 'extra', label: 'Extra' },
  { value: 'complete', label: 'Complete' },
];

export const ChapterTableAndLanesPanel: React.FC<ChapterTableAndLanesPanelProps> = ({
  series,
  artistKey,
  chapters,
  currentTitle,
  currentCoverUrl,
  rules,
  onChangeChapters,
  onSelectTitle,
  onSelectCover,
  onSaveRules,
}) => {
  const [mode, setMode] = useState<'table' | 'lanes'>('table');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkLang, setBulkLang] = useState('');
  const [bulkScanlator, setBulkScanlator] = useState('');
  const [bulkType, setBulkType] = useState<'' | ChapterTypeKind>('');
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [showRulesPanel, setShowRulesPanel] = useState(false);
  const [showPickers, setShowPickers] = useState(false);

  // New rule form state
  const [ruleScope, setRuleScope] = useState<'artist' | 'global'>('artist');
  const [ruleField, setRuleField] = useState<'title' | 'source' | 'scanlator'>('title');
  const [ruleOp, setRuleOp] = useState<'contains' | 'regex' | 'equals'>('contains');
  const [rulePattern, setRulePattern] = useState('');
  const [ruleActionLang, setRuleActionLang] = useState('');
  const [ruleActionScanlator, setRuleActionScanlator] = useState('');
  const [ruleActionType, setRuleActionType] = useState<'' | ChapterTypeKind>('');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const inferencesById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof inferChapterClassifications>>();
    for (const ch of chapters) {
      map.set(ch.id, inferChapterClassifications(ch));
    }
    return map;
  }, [chapters]);

  const diagnostics = useMemo(() => detectChapterDuplicatesAndGaps(chapters), [chapters]);
  const laneMatrix = useMemo(() => buildLanguageLaneMatrix(chapters), [chapters]);

  // Title & cover candidates from all sources/chapters in this series
  const sourceCandidates = useMemo(() => {
    const titles: Array<{ title: string; source: string }> = [];
    const seenTitle = new Set<string>();
    const covers: Array<{ url: string; label: string }> = [];
    const seenCover = new Set<string>();

    const pushTitle = (t: string | undefined, source: string) => {
      const clean = t?.trim();
      if (!clean || seenTitle.has(clean.toLowerCase())) return;
      seenTitle.add(clean.toLowerCase());
      titles.push({ title: clean, source });
    };
    const pushCover = (u: string | null | undefined, label: string) => {
      const clean = u?.trim();
      if (!clean || !isSafeHttpUrl(clean) || seenCover.has(clean)) return;
      seenCover.add(clean);
      covers.push({ url: clean, label });
    };

    pushTitle(series.baseTitle, 'Series');
    if (series.nativeBaseTitle) pushTitle(series.nativeBaseTitle, 'Native');
    pushCover(series.coverUrl, 'Series Cover');

    for (const ch of series.chapters) {
      pushTitle(ch.entry.displayTitle, ch.entry.sources[0] || 'Entry');
      pushCover(ch.entry.coverUrl, `${ch.chapterLabel}`);
      for (const ed of ch.entry.editions) {
        pushTitle(ed.title, ed.source);
        pushCover(ed.coverUrl, `${ch.chapterLabel} (${ed.source})`);
      }
    }
    return { titles: titles.slice(0, 12), covers: covers.slice(0, 16) };
  }, [series]);

  const activeRules = useMemo(
    () =>
      rules.filter(
        (r) =>
          r.scope === 'global' ||
          (r.scope === 'artist' && r.artistKey?.toLowerCase() === artistKey.toLowerCase())
      ),
    [rules, artistKey]
  );

  const toggleRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (selectedIds.size === chapters.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(chapters.map((c) => c.id)));
    }
  };

  const updateChapter = (id: string, patch: Partial<PipelineChapterDraft>) => {
    const next = chapters.map((c) => (c.id === id ? { ...c, ...patch } : c));
    onChangeChapters(next, 'Edited chapter metadata');
  };

  const handleBulkApply = () => {
    if (selectedIds.size === 0) return;
    if (!bulkLang && !bulkScanlator.trim() && !bulkType) return;
    const next = chapters.map((c) => {
      if (!selectedIds.has(c.id)) return c;
      return {
        ...c,
        ...(bulkLang ? { language: bulkLang } : {}),
        ...(bulkScanlator.trim() ? { scanlationGroup: bulkScanlator.trim() } : {}),
        ...(bulkType ? { chapterType: bulkType } : {}),
      };
    });
    onChangeChapters(next, `Bulk updated ${selectedIds.size} chapters`);
    setBulkLang('');
    setBulkScanlator('');
    setBulkType('');
  };

  const handleRenumberFromOrder = () => {
    let counter = 1;
    const next = chapters.map((c) => {
      if (c.chapterType === 'complete' || c.chapterNumber.trim() === '00') {
        return { ...c, chapterNumber: '00' };
      }
      const num = String(counter);
      counter += 1;
      return { ...c, chapterNumber: num };
    });
    onChangeChapters(next, 'Renumbered chapters from order');
  };

  const handleAutoSort = (by: 'number' | 'date') => {
    const entryDateById = new Map<string, string>();
    for (const sc of series.chapters) {
      if (sc.entry.releaseDate) {
        entryDateById.set(`ch-${sc.entryId}`, sc.entry.releaseDate);
      }
    }
    const sorted = [...chapters].sort((a, b) => {
      if (by === 'date') {
        const da = entryDateById.get(a.id) || '9999-99-99';
        const db = entryDateById.get(b.id) || '9999-99-99';
        if (da !== db) return da.localeCompare(db);
      }
      const na = a.chapterNumber.trim() === '00' ? -1 : Number.parseFloat(a.chapterNumber) || 9999;
      const nb = b.chapterNumber.trim() === '00' ? -1 : Number.parseFloat(b.chapterNumber) || 9999;
      if (na !== nb) return na - nb;
      return normalizeLanguageCode(a.language, 'zz').localeCompare(
        normalizeLanguageCode(b.language, 'zz')
      );
    });
    onChangeChapters(sorted, by === 'date' ? 'Sorted chapters by date' : 'Sorted chapters by number');
  };

  const handleAcceptAllInferred = () => {
    let changed = 0;
    const next = chapters.map((ch) => {
      const inf = inferencesById.get(ch.id);
      if (!inf) return ch;
      const patch: Partial<PipelineChapterDraft> = {};
      if (inf.suggestedLanguage && (!ch.language || ch.language === 'unknown' || inf.languageConfidence >= 0.85)) {
        if (inf.suggestedLanguage !== ch.language) patch.language = inf.suggestedLanguage;
      }
      if (
        inf.suggestedScanlator &&
        !ch.scanlationGroup.trim() &&
        normalizeLanguageCode(patch.language || ch.language, '') !== 'ja'
      ) {
        patch.scanlationGroup = inf.suggestedScanlator;
      }
      if (inf.suggestedType && !ch.chapterType) {
        patch.chapterType = inf.suggestedType;
      }
      if (Object.keys(patch).length > 0) {
        changed += 1;
        return { ...ch, ...patch };
      }
      return ch;
    });
    if (changed > 0) {
      onChangeChapters(next, `Accepted inferred fields on ${changed} chapter(s)`);
    }
  };

  const handleDropRow = (targetIdx: number) => {
    if (dragIdx === null || dragIdx === targetIdx) {
      setDragIdx(null);
      return;
    }
    const next = [...chapters];
    const [moved] = next.splice(dragIdx, 1);
    next.splice(targetIdx, 0, moved);
    setDragIdx(null);
    onChangeChapters(next, 'Reordered chapters');
  };

  const handleAddRule = () => {
    setRuleError(null);
    const pattern = rulePattern.trim();
    if (!pattern) {
      setRuleError('Enter a match pattern (e.g. [Chinese]).');
      return;
    }
    if (!ruleActionLang && !ruleActionScanlator.trim() && !ruleActionType) {
      setRuleError('Choose at least one action (language, scanlator, or chapter type).');
      return;
    }
    if (ruleOp === 'regex') {
      if (pattern.length > 160 || /\([^)]*[+*?]\s*\)[+*?{]/.test(pattern)) {
        setRuleError('Regex pattern is too long or uses unsafe nested quantifiers.');
        return;
      }
      try {
        // eslint-disable-next-line no-new
        new RegExp(pattern, 'i');
      } catch {
        setRuleError('Invalid regular expression syntax.');
        return;
      }
    }

    const newRule: ClassificationRule = {
      id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      scope: ruleScope,
      ...(ruleScope === 'artist' ? { artistKey } : {}),
      matchField: ruleField,
      operator: ruleOp,
      pattern,
      actions: {
        ...(ruleActionLang ? { language: ruleActionLang } : {}),
        ...(ruleActionScanlator.trim() ? { scanlator: ruleActionScanlator.trim() } : {}),
        ...(ruleActionType ? { chapterType: ruleActionType } : {}),
      },
      enabled: true,
      createdAt: new Date().toISOString(),
    };
    const nextRules = [...rules, newRule];
    onSaveRules(nextRules);

    // Immediately apply to current chapters
    const applied = applyClassificationRulesToChapters(chapters, nextRules, artistKey);
    if (applied.appliedCount > 0) {
      onChangeChapters(applied.chapters, `Applied new rule “${pattern}”`);
    }
    setRulePattern('');
    setRuleActionLang('');
    setRuleActionScanlator('');
    setRuleActionType('');
  };

  const handleRunRulesNow = () => {
    const applied = applyClassificationRulesToChapters(chapters, rules, artistKey);
    if (applied.appliedCount > 0) {
      onChangeChapters(applied.chapters, `Applied saved rules to ${applied.appliedCount} chapter(s)`);
    }
  };

  return (
    <section
      aria-label="Chapter classification table and language-lane matrix"
      className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg overflow-hidden"
    >
      {/* Top Bar */}
      <div className="px-3.5 py-2.5 bg-slate-50/80 dark:bg-[#151926] border-b border-slate-200 dark:border-[#242938] flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#0B0D12] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setMode('table')}
              className={`px-2 py-0.5 rounded inline-flex items-center gap-1 font-medium cursor-pointer ${
                mode === 'table'
                  ? 'bg-slate-900 dark:bg-[#2563EB] text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Table2 className="w-3 h-3" />
              <span>Chapter Table</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('lanes')}
              className={`px-2 py-0.5 rounded inline-flex items-center gap-1 font-medium cursor-pointer ${
                mode === 'lanes'
                  ? 'bg-slate-900 dark:bg-[#2563EB] text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Columns3 className="w-3 h-3" />
              <span>Language Lanes ({laneMatrix.languages.length})</span>
            </button>
          </div>

          {(diagnostics.duplicateIssues.length > 0 || diagnostics.gapNumbers.length > 0) && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#D97706] dark:text-[#FBBF24] font-mono tabular-nums">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              {diagnostics.duplicateIssues.length > 0 && (
                <span>{diagnostics.duplicateIssues.length} dup</span>
              )}
              {diagnostics.gapNumbers.length > 0 && (
                <span>
                  {diagnostics.duplicateIssues.length > 0 ? ' · ' : ''}
                  {diagnostics.gapNumbers.length} gap
                </span>
              )}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <button
            type="button"
            onClick={handleAcceptAllInferred}
            className="h-7 px-2 inline-flex items-center gap-1 rounded border border-emerald-300 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 font-medium hover:bg-emerald-100 dark:hover:bg-emerald-950/50 cursor-pointer whitespace-nowrap"
          >
            <Sparkles className="w-3 h-3" />
            <span>Accept All Inferred</span>
          </button>
          <button
            type="button"
            onClick={handleRenumberFromOrder}
            className="h-7 px-2 inline-flex items-center gap-1 rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-100 dark:hover:bg-[#1E2330] cursor-pointer whitespace-nowrap"
          >
            <Hash className="w-3 h-3" />
            <span>Renumber</span>
          </button>
          <button
            type="button"
            onClick={() => handleAutoSort('number')}
            title="Auto-sort chapters by number"
            className="h-7 px-2 inline-flex items-center gap-1 rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-100 dark:hover:bg-[#1E2330] cursor-pointer whitespace-nowrap"
          >
            <ArrowUpDown className="w-3 h-3" />
            <span>Sort #</span>
          </button>
          <button
            type="button"
            onClick={() => handleAutoSort('date')}
            title="Auto-sort chapters by release date"
            className="h-7 px-2 inline-flex items-center gap-1 rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-100 dark:hover:bg-[#1E2330] cursor-pointer whitespace-nowrap"
          >
            <span>Sort Date</span>
          </button>
          <button
            type="button"
            onClick={() => setShowPickers((prev) => !prev)}
            className={`h-7 px-2 inline-flex items-center gap-1 rounded border font-medium cursor-pointer whitespace-nowrap ${
              showPickers
                ? 'border-[#2563EB] bg-[#2563EB] text-white'
                : 'border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1E2330]'
            }`}
          >
            <ImageIcon className="w-3 h-3" />
            <span>Title &amp; Cover</span>
          </button>
          <button
            type="button"
            onClick={() => setShowRulesPanel((prev) => !prev)}
            className={`h-7 px-2 inline-flex items-center gap-1 rounded border font-medium cursor-pointer whitespace-nowrap tabular-nums ${
              showRulesPanel
                ? 'border-[#2563EB] bg-[#2563EB] text-white'
                : 'border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1E2330]'
            }`}
          >
            <Wand2 className="w-3 h-3" />
            <span>Rules ({activeRules.length})</span>
          </button>
        </div>
      </div>

      {/* Title & Cover Pickers across Sources */}
      {showPickers && (
        <div className="px-3.5 py-3 border-b border-slate-200 dark:border-[#242938] bg-slate-50/50 dark:bg-[#0D1017] space-y-3">
          {sourceCandidates.titles.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Pick Series Title from Sources
              </p>
              <div className="flex flex-wrap gap-1.5">
                {sourceCandidates.titles.map((opt) => {
                  const active = currentTitle.trim() === opt.title.trim();
                  return (
                    <button
                      key={`${opt.source}-${opt.title}`}
                      type="button"
                      onClick={() => onSelectTitle(opt.title)}
                      className={`px-2 py-1 rounded border text-[11px] text-left max-w-xs truncate transition-colors cursor-pointer ${
                        active
                          ? 'border-[#2563EB] bg-blue-50 dark:bg-blue-950/40 text-[#1D4ED8] dark:text-[#93C5FD] font-semibold'
                          : 'border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-700 dark:text-slate-300 hover:border-[#2563EB]'
                      }`}
                      title={`${opt.source}: ${opt.title}`}
                    >
                      <span className="font-mono text-[10px] text-slate-400 mr-1">
                        [{opt.source}]
                      </span>
                      {opt.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {sourceCandidates.covers.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Pick Series Cover from Sources ({sourceCandidates.covers.length})
              </p>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {sourceCandidates.covers.map((cov) => {
                  const picked = currentCoverUrl.trim() === cov.url.trim();
                  return (
                    <button
                      key={cov.url}
                      type="button"
                      onClick={() => onSelectCover(cov.url)}
                      title={cov.label}
                      className={`relative w-14 h-20 rounded border overflow-hidden shrink-0 cursor-pointer transition-all ${
                        picked
                          ? 'border-[#2563EB] ring-2 ring-[#2563EB]/40'
                          : 'border-slate-200 dark:border-[#262C3D] opacity-85 hover:opacity-100'
                      }`}
                    >
                      <img
                        src={cov.url}
                        alt={cov.label}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                      {picked && (
                        <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-[#2563EB] text-white flex items-center justify-center">
                          <Check className="w-2.5 h-2.5" />
                        </span>
                      )}
                      <span className="absolute inset-x-0 bottom-0 bg-black/75 text-[9px] text-white px-1 py-0.5 truncate">
                        {cov.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Saved Classification Rules Panel */}
      {showRulesPanel && (
        <div className="px-3.5 py-3 border-b border-slate-200 dark:border-[#242938] bg-slate-50/70 dark:bg-[#0E1119] space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold text-slate-900 dark:text-[#F1F5F9]">
              Saved Classification Rules (Auto-Applied on Future Loads)
            </p>
            {activeRules.length > 0 && (
              <button
                type="button"
                onClick={handleRunRulesNow}
                className="h-6 px-2 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-medium cursor-pointer"
              >
                Apply Now
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-6 gap-1.5 items-center">
            <select
              value={ruleScope}
              onChange={(e) => setRuleScope(e.target.value as 'artist' | 'global')}
              className="h-7 px-2 rounded border border-slate-300 dark:border-[#2A3042] bg-white dark:bg-[#0B0D12] text-xs"
            >
              <option value="artist">This Artist</option>
              <option value="global">Global</option>
            </select>
            <select
              value={ruleField}
              onChange={(e) => setRuleField(e.target.value as 'title' | 'source' | 'scanlator')}
              className="h-7 px-2 rounded border border-slate-300 dark:border-[#2A3042] bg-white dark:bg-[#0B0D12] text-xs"
            >
              <option value="title">Title</option>
              <option value="source">Source URL</option>
              <option value="scanlator">Scanlator</option>
            </select>
            <select
              value={ruleOp}
              onChange={(e) => setRuleOp(e.target.value as 'contains' | 'regex' | 'equals')}
              className="h-7 px-2 rounded border border-slate-300 dark:border-[#2A3042] bg-white dark:bg-[#0B0D12] text-xs"
            >
              <option value="contains">contains</option>
              <option value="equals">equals</option>
              <option value="regex">regex</option>
            </select>
            <input
              type="text"
              value={rulePattern}
              onChange={(e) => setRulePattern(e.target.value)}
              placeholder="e.g. [Chinese]"
              className="sm:col-span-3 h-7 px-2 rounded border border-slate-300 dark:border-[#2A3042] bg-white dark:bg-[#0B0D12] text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-500">Then set:</span>
            <select
              value={ruleActionLang}
              onChange={(e) => setRuleActionLang(e.target.value)}
              className="h-7 px-2 rounded border border-slate-300 dark:border-[#2A3042] bg-white dark:bg-[#0B0D12] text-xs"
            >
              <option value="">Language (unchanged)</option>
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label} ({opt.code})
                </option>
              ))}
            </select>
            <input
              type="text"
              value={ruleActionScanlator}
              onChange={(e) => setRuleActionScanlator(e.target.value)}
              placeholder="Scanlator (optional)"
              className="h-7 w-40 px-2 rounded border border-slate-300 dark:border-[#2A3042] bg-white dark:bg-[#0B0D12] text-xs"
            />
            <select
              value={ruleActionType}
              onChange={(e) => setRuleActionType(e.target.value as '' | ChapterTypeKind)}
              className="h-7 px-2 rounded border border-slate-300 dark:border-[#2A3042] bg-white dark:bg-[#0B0D12] text-xs"
            >
              <option value="">Type (unchanged)</option>
              {CHAPTER_TYPE_OPTIONS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleAddRule}
              className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-medium cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              <span>Save Rule</span>
            </button>
          </div>

          {ruleError && <p className="text-[11px] text-[#DC2626] dark:text-[#FCA5A5]">{ruleError}</p>}

          {activeRules.length > 0 && (
            <div className="divide-y divide-slate-200/70 dark:divide-[#1E2330] rounded border border-slate-200 dark:border-[#242938] bg-white dark:bg-[#12151E]">
              {activeRules.map((r) => (
                <div key={r.id} className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]">
                  <span className="truncate font-mono">
                    <span className="text-slate-400 mr-1">[{r.scope}]</span>
                    {r.matchField} {r.operator} “{r.pattern}” →{' '}
                    {[
                      r.actions.language ? `lang:${r.actions.language}` : '',
                      r.actions.scanlator ? `tl:${r.actions.scanlator}` : '',
                      r.actions.chapterType ? `type:${r.actions.chapterType}` : '',
                    ]
                      .filter(Boolean)
                      .join(', ')}
                  </span>
                  <button
                    type="button"
                    onClick={() => onSaveRules(rules.filter((item) => item.id !== r.id))}
                    aria-label="Delete rule"
                    className="p-1 text-slate-400 hover:text-[#DC2626] cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Bulk Set Bar when >= 1 row selected in Table Mode */}
      {mode === 'table' && selectedIds.size > 0 && (
        <div className="px-3.5 py-2 bg-blue-50/70 dark:bg-blue-950/25 border-b border-blue-200/80 dark:border-blue-900/50 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-[#1D4ED8] dark:text-[#93C5FD] tabular-nums">
            {selectedIds.size} selected
          </span>
          <select
            aria-label="Bulk set language"
            value={bulkLang}
            onChange={(e) => setBulkLang(e.target.value)}
            className="h-7 px-2 rounded border border-blue-200 dark:border-blue-900 bg-white dark:bg-[#0B0D12] text-xs"
          >
            <option value="">Set Language…</option>
            {LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label} ({opt.code})
              </option>
            ))}
          </select>
          <input
            type="text"
            value={bulkScanlator}
            onChange={(e) => setBulkScanlator(e.target.value)}
            placeholder="Set scanlator…"
            className="h-7 w-36 px-2 rounded border border-blue-200 dark:border-blue-900 bg-white dark:bg-[#0B0D12] text-xs"
          />
          <select
            aria-label="Bulk set chapter type"
            value={bulkType}
            onChange={(e) => setBulkType(e.target.value as '' | ChapterTypeKind)}
            className="h-7 px-2 rounded border border-blue-200 dark:border-blue-900 bg-white dark:bg-[#0B0D12] text-xs"
          >
            <option value="">Set Type…</option>
            {CHAPTER_TYPE_OPTIONS.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleBulkApply}
            className="h-7 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold cursor-pointer"
          >
            Apply to {selectedIds.size}
          </button>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            className="h-7 px-2 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            Clear
          </button>
        </div>
      )}

      {/* Main Content: Table Mode vs Language-Lane Matrix */}
      {mode === 'table' ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-[#0E1119] text-[11px] font-semibold text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-[#242938]">
              <tr>
                <th className="px-2 py-2 w-7">
                  <input
                    type="checkbox"
                    aria-label="Select all chapters"
                    checked={chapters.length > 0 && selectedIds.size === chapters.length}
                    onChange={toggleAll}
                    className="rounded accent-[#2563EB]"
                  />
                </th>
                <th className="px-1 py-2 w-5"></th>
                <th className="px-2 py-2 w-16">Ch. #</th>
                <th className="px-2 py-2 w-32">Language</th>
                <th className="px-2 py-2 w-44">Scanlator</th>
                <th className="px-2 py-2 w-24">Type</th>
                <th className="px-2 py-2">Title &amp; Inferred Hints</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#1E2330]">
              {chapters.map((ch, idx) => {
                const inf = inferencesById.get(ch.id);
                const checked = selectedIds.has(ch.id);
                return (
                  <tr
                    key={ch.id}
                    draggable
                    onDragStart={() => setDragIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => handleDropRow(idx)}
                    className={`transition-colors ${
                      checked
                        ? 'bg-blue-50/50 dark:bg-blue-950/20'
                        : 'hover:bg-slate-50/70 dark:hover:bg-[#171B26]/70'
                    }`}
                  >
                    <td className="px-2 py-1.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleRow(ch.id)}
                        className="rounded accent-[#2563EB]"
                      />
                    </td>
                    <td className="px-1 py-1.5 text-slate-400 cursor-grab" title="Drag to reorder">
                      <GripVertical className="w-3.5 h-3.5" />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        type="text"
                        value={ch.chapterNumber}
                        onChange={(e) => updateChapter(ch.id, { chapterNumber: e.target.value })}
                        className="w-14 h-7 px-1.5 rounded border border-slate-200 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] font-mono text-xs text-center tabular-nums"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <select
                        value={normalizeLanguageCode(ch.language, 'en')}
                        onChange={(e) => updateChapter(ch.id, { language: e.target.value })}
                        className="w-full h-7 px-1.5 rounded border border-slate-200 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] text-xs"
                      >
                        {LANGUAGE_OPTIONS.map((opt) => (
                          <option key={opt.code} value={opt.code}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        type="text"
                        value={ch.scanlationGroup}
                        placeholder={
                          normalizeLanguageCode(ch.language, '') === 'ja'
                            ? 'Raw (exempt)'
                            : inf?.suggestedScanlator
                              ? `Inferred: ${inf.suggestedScanlator}`
                              : 'Scanlator…'
                        }
                        onChange={(e) => updateChapter(ch.id, { scanlationGroup: e.target.value })}
                        className="w-full h-7 px-2 rounded border border-slate-200 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] text-xs"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <select
                        value={ch.chapterType ?? (ch.chapterNumber.trim() === '00' ? 'complete' : 'chapter')}
                        onChange={(e) =>
                          updateChapter(ch.id, { chapterType: e.target.value as ChapterTypeKind })
                        }
                        className="w-full h-7 px-1.5 rounded border border-slate-200 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] text-xs"
                      >
                        {CHAPTER_TYPE_OPTIONS.map((t) => (
                          <option key={t.value} value={t.value}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-1.5 min-w-[180px]">
                      <p className="font-medium text-slate-900 dark:text-[#F1F5F9] truncate max-w-xs">
                        {ch.title || `Chapter ${ch.chapterNumber}`}
                      </p>
                      {inf && (inf.suggestedLanguage || inf.suggestedScanlator) && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {inf.suggestedLanguage && inf.languageConfidence > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                updateChapter(ch.id, { language: inf.suggestedLanguage! })
                              }
                              className="hover:text-[#2563EB] cursor-pointer"
                            >
                              lang:{inf.suggestedLanguage} ({Math.round(inf.languageConfidence * 100)}%)
                            </button>
                          )}
                          {inf.suggestedScanlator && inf.scanlatorConfidence > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                updateChapter(ch.id, { scanlationGroup: inf.suggestedScanlator! })
                              }
                              className="hover:text-[#2563EB] cursor-pointer"
                            >
                              · tl:{inf.suggestedScanlator} ({Math.round(inf.scanlatorConfidence * 100)}%)
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        /* Language-Lane Matrix View */
        <div className="p-3.5 space-y-2.5 overflow-x-auto">
          {(laneMatrix.duplicateIssues.length > 0 || laneMatrix.gapNumbers.length > 0) && (
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#B45309] dark:text-[#FBBF24] bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/50 rounded px-3 py-1.5 font-mono tabular-nums">
              {laneMatrix.duplicateIssues.length > 0 && (
                <span>Duplicates: {laneMatrix.duplicateIssues.join(', ')}</span>
              )}
              {laneMatrix.gapNumbers.length > 0 && (
                <span>Missing chapter numbers: {laneMatrix.gapNumbers.join(', ')}</span>
              )}
            </div>
          )}

          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-[#242938] text-[11px] text-slate-500 dark:text-slate-400">
                <th className="py-1.5 pr-3 font-mono w-20">Chapter</th>
                {laneMatrix.languages.map((lang) => (
                  <th key={lang} className="py-1.5 px-2 font-mono uppercase">
                    {lang}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#1E2330]">
              {laneMatrix.rows.map((row) => (
                <tr key={row.chapterKey}>
                  <td className="py-2 pr-3 font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                    Ch. {row.chapterKey}
                    {row.hasDuplicateInLane && (
                      <span className="ml-1 text-[10px] text-[#DC2626] dark:text-[#FCA5A5]">
                        (dup)
                      </span>
                    )}
                  </td>
                  {laneMatrix.languages.map((lang) => {
                    const cellItems = row.cells[lang] ?? [];
                    if (cellItems.length === 0) {
                      return (
                        <td key={lang} className="py-2 px-2">
                          <div className="px-2 py-1 rounded border border-dashed border-amber-300/80 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/15 text-[10px] font-mono text-amber-700 dark:text-amber-300">
                            Missing {lang.toUpperCase()}
                          </div>
                        </td>
                      );
                    }
                    return (
                      <td key={lang} className="py-2 px-2 space-y-1">
                        {cellItems.map((c) => {
                          const pages = c.segments.reduce((s, seg) => s + (seg.pageCount || 0), 0);
                          return (
                            <div
                              key={c.id}
                              className="px-2 py-1 rounded border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 text-[11px]"
                            >
                              <p className="font-medium text-slate-900 dark:text-slate-100 truncate max-w-[180px]">
                                {c.scanlationGroup || (lang === 'ja' ? 'Raw' : 'Unassigned TL')}
                              </p>
                              <p className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                {pages > 0 ? `${pages}p` : 'No pages'}
                                {c.segments.length === 0 ? ' · No URL' : ''}
                              </p>
                            </div>
                          );
                        })}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
