import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Circle,
  ExternalLink,
  ImageOff,
  Loader2,
  MinusCircle,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  ArtistCatalogEntry,
  ArtistSeriesGroup,
  CanonicalMetadata,
  CatalogSourceName,
  SourcerExecutionRecord,
} from '../core/types';
import { formatScanlatorSourceLabel } from '../modules/parsers/ScanlatorInferrer';
import { isSafeHttpUrl, type PipelineChapterDraft } from '../types/api';

const ALL_SOURCES: readonly CatalogSourceName[] = [
  'dlsite',
  'e-hentai',
  'mangaupdates',
  'nhentai',
  'mangadex',
];

function formatSourceLabel(source: string): string {
  switch (source) {
    case 'dlsite':
      return 'DLsite';
    case 'e-hentai':
      return 'E-Hentai';
    case 'mangaupdates':
      return 'MangaUpdates';
    case 'nhentai':
      return 'nhentai';
    case 'mangadex':
      return 'MangaDex';
    default:
      return source;
  }
}

function formatIdentifiers(ids: Record<string, string | number | undefined>): string {
  const parts: string[] = [];
  if (ids.dlsiteId) parts.push(`DLsite: ${ids.dlsiteId}`);
  if (ids.ehGalleryId) {
    parts.push(
      ids.ehGalleryToken
        ? `EH: ${ids.ehGalleryId}/${ids.ehGalleryToken}`
        : `EH: ${ids.ehGalleryId}`
    );
  }
  if (ids.mangaUpdatesId) parts.push(`MU: ${ids.mangaUpdatesId}`);
  if (ids.nhentaiId) parts.push(`nH: #${ids.nhentaiId}`);
  if (ids.mangaDexId) parts.push(`MD: ${String(ids.mangaDexId).slice(0, 8)}`);
  if (ids.anilistId) parts.push(`AniList: ${ids.anilistId}`);
  return parts.join(' · ');
}

interface MetadataSourcesPanelProps {
  metadata: CanonicalMetadata;
  series: ArtistSeriesGroup | null;
  primaryEntry: ArtistCatalogEntry | null;
  chapters: PipelineChapterDraft[];
  isHydrating: boolean;
  resolveError?: string;
  onRefreshMetadata?: () => void;
  onOpenSelectiveRegen?: () => void;
}

export function MetadataSourcesPanel({
  metadata,
  series,
  primaryEntry,
  chapters,
  isHydrating,
  resolveError,
  onRefreshMetadata,
  onOpenSelectiveRegen,
}: MetadataSourcesPanelProps) {
  const responsesBySource = new Map<string, SourcerExecutionRecord>(
    metadata.sourcerResponses.map((r) => [r.sourceName, r])
  );
  const matchedResponses = metadata.sourcerResponses.filter(
    (r) => r.status === 'matched' && r.result
  );

  // Compute field winners deterministically from matched sourcer responses (priority order)
  const primaryMatched = matchedResponses[0];
  const titleWinner =
    matchedResponses.find((r) => Boolean(r.result?.titleEnglish?.trim())) ??
    matchedResponses.find((r) => Boolean(r.result?.titleNative?.trim()));
  const coverWinner = matchedResponses.find((r) => Boolean(r.result?.coverUrl));
  const creatorsWinner = matchedResponses.find(
    (r) => Boolean(r.result?.circle?.trim() || (r.result?.artists?.length ?? 0) > 0)
  );
  const dateWinner = matchedResponses.find((r) => Boolean(r.result?.releaseDate));
  const tagContributors = matchedResponses.filter(
    (r) => (r.result?.tags?.length ?? 0) > 0 || Boolean(r.result?.namespacedTags)
  );

  const descWinnerSource =
    metadata.description.sourceName ||
    matchedResponses.find(
      (r) =>
        r.sourceName !== 'mangadex' &&
        Boolean(r.result?.description?.trim() || r.result?.descriptionEnglish?.trim())
    )?.sourceName;
  const hasDescText = Boolean(
    metadata.description.english?.trim() || metadata.description.native?.trim()
  );

  const descriptionDetail = hasDescText
    ? metadata.description.translatedFromNative
      ? `${formatSourceLabel(descWinnerSource || 'dlsite')} · Translated JP → EN (MangaDex excluded)`
      : `${formatSourceLabel(descWinnerSource || 'dlsite')} · English (MangaDex excluded)`
    : 'Blank — no non-MangaDex source provided a description (MangaDex excluded)';

  const fieldRows: Array<{ field: string; winner: string; value: string }> = [
    {
      field: 'Display Title',
      winner: metadata.title.sourceName
        ? formatSourceLabel(metadata.title.sourceName)
        : titleWinner
          ? formatSourceLabel(titleWinner.sourceName)
          : primaryMatched
            ? formatSourceLabel(primaryMatched.sourceName)
            : 'Catalog Index',
      value: metadata.title.translatedFromNative
        ? `${metadata.title.display || '—'} · Translated JP → EN`
        : metadata.title.display || '—',
    },
    {
      field: 'Description',
      winner: hasDescText ? formatSourceLabel(descWinnerSource || 'dlsite') : 'None',
      value: descriptionDetail,
    },
    {
      field: 'Cover Image',
      winner: coverWinner
        ? formatSourceLabel(coverWinner.sourceName)
        : metadata.coverUrl
          ? 'Catalog Index'
          : 'None',
      value: metadata.coverUrl ? 'HTTPS image resolved' : 'No cover URL',
    },
    {
      field: 'Creators',
      winner: creatorsWinner
        ? formatSourceLabel(creatorsWinner.sourceName)
        : 'Catalog Index',
      value:
        [metadata.creators.circle, ...metadata.creators.artists].filter(Boolean).join(' · ') ||
        '—',
    },
    {
      field: 'Release Date',
      winner: dateWinner
        ? formatSourceLabel(dateWinner.sourceName)
        : metadata.releaseDate
          ? 'Catalog Index'
          : 'None',
      value: metadata.releaseDate || '—',
    },
    {
      field: 'Tags & Taxonomies',
      winner:
        tagContributors.length > 0
          ? tagContributors.map((r) => formatSourceLabel(r.sourceName)).join(', ')
          : 'Catalog Index',
      value: `${metadata.taxonomies.tags.length} merged tags`,
    },
    {
      field: 'Identifiers',
      winner:
        matchedResponses.length > 0
          ? `${matchedResponses.length} matched source${matchedResponses.length === 1 ? '' : 's'}`
          : 'Catalog Index',
      value: formatIdentifiers(metadata.identifiers) || '—',
    },
  ];

  const catalogEntriesForChapters = series
    ? series.chapters
    : primaryEntry
      ? [
          {
            entryId: primaryEntry.id,
            entry: primaryEntry,
            chapterKind: 'main' as const,
            chapterNumber: 1,
            chapterLabel: 'Ch. 1',
            sortOrder: 1,
            isPrimary: true,
          },
        ]
      : [];

  return (
    <div className="space-y-4">
      {/* Hydration Header Banner */}
      {metadata.sourcerResponses.length === 0 && (
        <div className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
            {isHydrating ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2563EB] dark:text-[#60A5FA]" />
                <span>Querying all 5 metadata providers (DLsite, E-Hentai, MangaUpdates, nhentai, MangaDex)...</span>
              </>
            ) : (
              <>
                <Circle className="w-3.5 h-3.5 text-slate-400" />
                <span>Showing initial catalog discovery data. Hydrate to inspect full 5-source metadata responses.</span>
              </>
            )}
          </div>
          {onRefreshMetadata && !isHydrating && (
            <button
              type="button"
              onClick={onRefreshMetadata}
              className="h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] bg-blue-50 dark:bg-[#192338] hover:bg-blue-100 dark:hover:bg-[#1F2C47] rounded transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Hydrate Sources</span>
            </button>
          )}
        </div>
      )}

      {resolveError && (
        <div
          role="alert"
          className="flex items-start gap-2 text-xs text-[#DC2626] dark:text-[#F87171] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-md px-3 py-2"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{resolveError}</span>
        </div>
      )}

      {metadata.conflicts && metadata.conflicts.length > 0 && (
        <div className="bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/50 rounded-md px-3.5 py-2.5 space-y-1.5 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-[#B45309] dark:text-[#FBBF24]">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Needs Review — Source Field Conflicts ({metadata.conflicts.length})</span>
          </div>
          <div className="space-y-1">
            {metadata.conflicts.map((conflict, idx) => (
              <div
                key={`${conflict.field}-${idx}`}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px] text-amber-900 dark:text-amber-200"
              >
                <span className="font-mono font-semibold uppercase text-[10px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40">
                  {conflict.field}
                </span>
                <span>{conflict.reason}:</span>
                <span className="font-mono text-amber-800 dark:text-amber-300">
                  {conflict.values.map((v) => `${formatSourceLabel(v.source)}=${v.value}`).join(' vs ')}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 1. Field Winners Matrix */}
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-200 dark:border-[#242938] flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
            Field Winners Matrix
          </h3>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Priority: DLsite → E-Hentai → MangaUpdates → nhentai → MangaDex
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-100 dark:border-[#1D2230] text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2 px-4 w-36">Field</th>
                <th className="py-2 px-3 w-40">Winning Source</th>
                <th className="py-2 px-4">Resolved Value / Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#1D2230]">
              {fieldRows.map((row) => (
                <tr key={row.field} className="align-top">
                  <td className="py-2 px-4 font-medium text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {row.field}
                  </td>
                  <td className="py-2 px-3 font-medium text-[#2563EB] dark:text-[#60A5FA] whitespace-nowrap">
                    {row.winner}
                  </td>
                  <td className="py-2 px-4 text-slate-600 dark:text-slate-300 break-words">
                    {row.value}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. Per-Source Breakdown across all 5 providers */}
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-200 dark:border-[#242938] flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
            Per-Source Breakdown (5 Providers)
          </h3>
          <div className="flex items-center gap-3">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {matchedResponses.length} / {ALL_SOURCES.length} deep-matched
            </span>
            {onOpenSelectiveRegen && (
              <button
                type="button"
                onClick={onOpenSelectiveRegen}
                className="h-6.5 px-2 inline-flex items-center gap-1 text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA] bg-blue-50 dark:bg-[#192338] hover:bg-blue-100 dark:hover:bg-[#1F2C47] rounded transition-colors cursor-pointer whitespace-nowrap"
              >
                <SlidersHorizontal className="w-3 h-3" />
                <span>Select Sources &amp; Regenerate</span>
              </button>
            )}
          </div>
        </div>

        <div className="divide-y divide-slate-100 dark:divide-[#1D2230]">
          {ALL_SOURCES.map((sourceName) => {
            const rec = responsesBySource.get(sourceName);
            const fallbackUrl =
              metadata.sourceUrls.find((s) => s.source === sourceName)?.url ||
              primaryEntry?.editions.find((ed) => ed.source === sourceName)?.url;
            const sourceUrl = rec?.result?.sourceUrl || fallbackUrl;
            const isMangaDex = sourceName === 'mangadex';
            const rawDesc =
              rec?.result?.descriptionEnglish?.trim() || rec?.result?.description?.trim() || '';
            const extractedIds = rec?.result ? formatIdentifiers(rec.result.identifiers) : '';

            return (
              <div key={sourceName} className="px-4 py-3 space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {formatSourceLabel(sourceName)}
                    </span>

                    {rec ? (
                      rec.status === 'matched' ? (
                        <span className="inline-flex items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#16A34A] dark:text-[#22C55E]">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Matched</span>
                          </span>
                          {rec.recoveredInPass2 && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-blue-50 dark:bg-blue-950/50 text-[#2563EB] dark:text-[#60A5FA] border border-blue-200/80 dark:border-blue-800/60">
                              Recovered Pass 2
                            </span>
                          )}
                        </span>
                      ) : rec.status === 'rejected' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#D97706] dark:text-[#F59E0B]">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          <span>Rejected</span>
                        </span>
                      ) : rec.status === 'error' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#DC2626] dark:text-[#F87171]">
                          <AlertCircle className="w-3.5 h-3.5" />
                          <span>Error</span>
                        </span>
                      ) : rec.status === 'skipped' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 dark:text-slate-500">
                          <MinusCircle className="w-3.5 h-3.5" />
                          <span>Skipped</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                          <Circle className="w-3.5 h-3.5" />
                          <span>Unmatched</span>
                        </span>
                      )
                    ) : fallbackUrl ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA]">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Found in Catalog</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 dark:text-slate-500">
                        <Circle className="w-3.5 h-3.5" />
                        <span>Not queried yet</span>
                      </span>
                    )}

                    {isMangaDex && (
                      <span className="text-[11px] text-[#D97706] dark:text-[#F59E0B] font-medium">
                        · Excluded from description
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                    {rec && rec.durationMs > 0 && <span>{rec.durationMs} ms</span>}
                    {rec?.result && (
                      <span>{Math.round(rec.result.confidence * 100)}% conf</span>
                    )}
                    {rec?.result && (
                      <span>{rec.result.tags.length} tags</span>
                    )}
                    {sourceUrl && isSafeHttpUrl(sourceUrl) && (
                      <a
                        href={sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                      >
                        <span>Open Source</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>

                {rec?.error && (
                  <p className="text-[11px] text-[#DC2626] dark:text-[#F87171]">{rec.error}</p>
                )}

                {rec?.status === 'rejected' && rec.rejectionReason && (
                  <p className="text-[11px] text-[#B45309] dark:text-[#FBBF24] bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/50 rounded px-2.5 py-1">
                    Excluded from synthesis: {rec.rejectionReason}
                  </p>
                )}

                {rec?.result && (
                  <div className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-slate-400 dark:text-slate-500">Title:</span>
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        {rec.result.titleEnglish || rec.result.titleNative}
                      </span>
                      {rec.result.titleEnglish &&
                        rec.result.titleNative &&
                        rec.result.titleEnglish !== rec.result.titleNative && (
                          <span className="text-slate-400 dark:text-slate-500">
                            ({rec.result.titleNative})
                          </span>
                        )}
                    </div>

                    {extractedIds && (
                      <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                        {extractedIds}
                      </div>
                    )}

                    {rawDesc ? (
                      <p
                        className={`text-[11px] leading-relaxed whitespace-pre-line line-clamp-3 ${
                          isMangaDex
                            ? 'text-slate-400 dark:text-slate-500 line-through decoration-slate-400/50'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {rawDesc}
                      </p>
                    ) : (
                      <p className="text-[11px] text-slate-400 dark:text-slate-500">
                        No description text returned by this source.
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {metadata.errors.length > 0 && (
          <div className="px-4 py-2.5 bg-red-50/50 dark:bg-red-950/20 border-t border-slate-200 dark:border-[#242938] space-y-1">
            <p className="text-[11px] font-semibold text-[#DC2626] dark:text-[#F87171]">
              Hydration &amp; Translation Diagnostics ({metadata.errors.length})
            </p>
            {metadata.errors.map((err, idx) => (
              <p
                key={`${err.source}-${idx}`}
                className="text-[11px] text-slate-700 dark:text-slate-300"
              >
                <span className="font-mono text-slate-500 dark:text-slate-400 mr-1.5">
                  [{err.source}]
                </span>
                {err.message}
              </p>
            ))}
          </div>
        )}
      </section>

      {/* 3. Chapter Provenance & Scanlator Table */}
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-200 dark:border-[#242938] flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
            Chapter Sources &amp; Inferred Scanlators ({catalogEntriesForChapters.length})
          </h3>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-100 dark:border-[#1D2230] text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2 px-4">Chapter</th>
                <th className="py-2 px-3">Inferred Scanlator</th>
                <th className="py-2 px-4">Source Editions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#1D2230]">
              {catalogEntriesForChapters.map((item, idx) => {
                const draftCh =
                  chapters.find((c) => c.id === `ch-${item.entryId}`) ?? chapters[idx];
                const scanlator = draftCh?.scanlationGroup?.trim() || '';
                const isRawJp = (draftCh?.language || '').toLowerCase() === 'ja';
                const prov = scanlator
                  ? formatScanlatorSourceLabel(draftCh?.scanlatorSource)
                  : '';

                const chCover =
                  item.entry.coverUrl ||
                  item.entry.editions.find((e) => e.coverUrl && isSafeHttpUrl(e.coverUrl))
                    ?.coverUrl ||
                  draftCh?.segments.find((s) => s.coverUrl && isSafeHttpUrl(s.coverUrl))
                    ?.coverUrl ||
                  null;

                return (
                  <tr key={item.entryId} className="align-top">
                    <td className="py-2.5 px-4">
                      <div className="flex items-start gap-2.5">
                        <div className="w-9 h-12 rounded overflow-hidden border border-slate-200 dark:border-[#242938] bg-slate-100 dark:bg-[#0D1017] shrink-0 flex items-center justify-center">
                          {chCover && isSafeHttpUrl(chCover) ? (
                            <img
                              src={chCover}
                              alt={`${item.chapterLabel || `Ch. ${idx + 1}`} cover`}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <ImageOff className="w-3.5 h-3.5 text-slate-400 dark:text-slate-600" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {item.chapterLabel || `Ch. ${idx + 1}`}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[220px]">
                            {item.entry.displayTitle}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="py-2.5 px-3 whitespace-nowrap">
                      {scanlator ? (
                        <div className="space-y-0.5">
                          <div className="font-medium text-slate-800 dark:text-slate-200">
                            {scanlator}
                          </div>
                          {prov && (
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              {prov}
                            </div>
                          )}
                        </div>
                      ) : isRawJp ? (
                        <span className="text-[11px] text-slate-400 dark:text-slate-500">
                          Raw / Original
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#D97706] dark:text-[#F59E0B]">
                          <AlertTriangle className="w-3 h-3" />
                          <span>Needs scanlator</span>
                        </span>
                      )}
                    </td>

                    <td className="py-2.5 px-4">
                      {item.entry.editions.length === 0 ? (
                        <span className="text-[11px] text-slate-400">No edition links</span>
                      ) : (
                        <div className="flex flex-wrap gap-x-3 gap-y-1">
                          {item.entry.editions.map((ed) => (
                            <span
                              key={`${ed.source}:${ed.sourceId}`}
                              className="inline-flex items-center gap-1 text-[11px]"
                            >
                              {isSafeHttpUrl(ed.url) ? (
                                <a
                                  href={ed.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                                >
                                  <span>{formatSourceLabel(ed.source)}</span>
                                  <span className="text-slate-400 dark:text-slate-500 font-normal">
                                    ({ed.language})
                                  </span>
                                  <ExternalLink className="w-2.5 h-2.5" />
                                </a>
                              ) : (
                                <span className="text-slate-600 dark:text-slate-300">
                                  {formatSourceLabel(ed.source)} ({ed.language})
                                </span>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
