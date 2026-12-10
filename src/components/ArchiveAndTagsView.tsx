import { useRef, useState } from 'react';
import { AlertCircle, ArrowUpRight, FolderTree, Loader2, Play, Upload } from 'lucide-react';
import type { CanonicalMetadata, InternalChapter } from '../core/types';
import type {
  ArchiveInspectResponse,
  ArchiveSegmentResponse,
  TagNormalizeResponse,
} from '../types/api';

const SAMPLE_TREES: Record<string, { label: string; filename: string; entries: string }> = {
  subfolders: {
    label: 'Subfolder Chapters',
    filename: '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital].cbz',
    entries: [
      'Chapter 01 - The Forest/001.jpg',
      'Chapter 01 - The Forest/002.jpg',
      'Chapter 01 - The Forest/003.jpg',
      'Chapter 01 - The Forest/004.jpg',
      'Chapter 02 - The Cave/001.jpg',
      'Chapter 02 - The Cave/002.jpg',
      'Chapter 02 - The Cave/003.jpg',
      'Chapter 03 - Epilogue/001.png',
      'Chapter 03 - Epilogue/002.png',
      'ComicInfo.xml',
    ].join('\n'),
  },
  prefixes: {
    label: 'Filename Prefixes',
    filename: '(C102) [Circle Name] Flat Clumped Volume.zip',
    entries: [
      'ch01_001.jpg',
      'ch01_002.jpg',
      'ch01_003.jpg',
      'ch02_001.jpg',
      'ch02_002.jpg',
      'ch2.5_001.webp',
      'ch2.5_002.webp',
    ].join('\n'),
  },
  oneshot: {
    label: 'Unified One-Shot',
    filename: '[ArtistOnly] Midnight Shrine [Decensored].cbz',
    entries: ['001.jpg', '002.jpg', '003.jpg', '004.jpg', '005.jpg', 'credits.txt'].join('\n'),
  },
};

const SAMPLE_JP_TAGS = 'エルフ, 巨乳, 褐色, 催眠, フルカラー, 幼馴染, ツンデレ, NTR, Original, 未知タグ';

interface ArchiveAndTagsViewProps {
  onOpenMetadataInInspector: (
    filename: string,
    metadata: CanonicalMetadata,
    durationMs: number
  ) => void;
}

export function ArchiveAndTagsView({ onOpenMetadataInInspector }: ArchiveAndTagsViewProps) {
  const [archiveMode, setArchiveMode] = useState<'simulate' | 'upload'>('simulate');
  const [simFilename, setSimFilename] = useState(SAMPLE_TREES.subfolders.filename);
  const [simEntries, setSimEntries] = useState(SAMPLE_TREES.subfolders.entries);
  const [resolveUpload, setResolveUpload] = useState(false);

  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [chapters, setChapters] = useState<InternalChapter[] | null>(null);
  const [archiveSummary, setArchiveSummary] = useState<{
    filename: string;
    totalPages: number;
    durationMs: number;
    metadata?: CanonicalMetadata;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Tag normalizer state
  const [tagInput, setTagInput] = useState(SAMPLE_JP_TAGS);
  const [tagBusy, setTagBusy] = useState(false);
  const [tagError, setTagError] = useState<string | null>(null);
  const [tagResult, setTagResult] = useState<TagNormalizeResponse | null>(null);

  const runSimulatedSegment = async () => {
    const entryLines = simEntries
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (entryLines.length === 0) return;

    setArchiveBusy(true);
    setArchiveError(null);
    try {
      const res = await fetch('/api/archive/segment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: simFilename, entries: entryLines }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Segmentation failed (${res.status})`);
      }
      const payload = data as ArchiveSegmentResponse;
      setChapters(payload.chapters);
      setArchiveSummary({
        filename: payload.filename,
        totalPages: payload.totalPages,
        durationMs: payload.durationMs,
      });
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : 'Unable to segment archive entries.');
    } finally {
      setArchiveBusy(false);
    }
  };

  const handleFileUpload = async (file: File) => {
    if (!/\.(cbz|zip)$/i.test(file.name)) {
      setArchiveError('Select a .cbz or .zip archive file.');
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      setArchiveError('Archive exceeds the 25 MB browser upload limit.');
      return;
    }

    setArchiveBusy(true);
    setArchiveError(null);
    try {
      const buffer = await file.arrayBuffer();
      const res = await fetch(`/api/archive/inspect?resolve=${resolveUpload ? 'true' : 'false'}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'x-archive-filename': encodeURIComponent(file.name),
        },
        body: buffer,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Archive inspection failed (${res.status})`);
      }
      const payload = data as ArchiveInspectResponse;
      setChapters(payload.chapters);
      setArchiveSummary({
        filename: payload.filename,
        totalPages: payload.totalPages,
        durationMs: payload.durationMs,
        metadata: payload.metadata,
      });
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : 'Unable to inspect archive.');
    } finally {
      setArchiveBusy(false);
    }
  };

  const runTagNormalize = async () => {
    const tags = tagInput
      .split(/[,、\r\n]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (tags.length === 0) return;

    setTagBusy(true);
    setTagError(null);
    try {
      const res = await fetch('/api/tags/normalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tags }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Normalization failed (${res.status})`);
      }
      setTagResult(data as TagNormalizeResponse);
    } catch (err) {
      setTagError(err instanceof Error ? err.message : 'Unable to normalize tags.');
    } finally {
      setTagBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Section 1: Archive Chapter Inspector */}
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#242938]">
          <div>
            <h2 className="text-sm font-semibold text-slate-950 dark:text-slate-50">
              Archive Chapter Inspector
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Reads ZIP central directories via{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">yauzl</code> without
              unpacking to disk, segmenting clumped pages by subfolders or chapter filename prefixes.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Archive inspection mode"
            className="inline-flex items-center p-0.5 bg-slate-100 dark:bg-[#0B0D12] border border-slate-200 dark:border-[#242938] rounded-md self-start sm:self-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={archiveMode === 'simulate'}
              onClick={() => setArchiveMode('simulate')}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                archiveMode === 'simulate'
                  ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Simulate Tree
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={archiveMode === 'upload'}
              onClick={() => setArchiveMode('upload')}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                archiveMode === 'upload'
                  ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Upload CBZ / ZIP
            </button>
          </div>
        </div>

        {archiveMode === 'simulate' ? (
          <div className="pt-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {Object.entries(SAMPLE_TREES).map(([key, sample]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setSimFilename(sample.filename);
                      setSimEntries(sample.entries);
                    }}
                    className="h-7 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#242938] rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {sample.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={runSimulatedSegment}
                disabled={archiveBusy || !simEntries.trim()}
                className="h-8 inline-flex items-center gap-1.5 px-3.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
              >
                {archiveBusy ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Segmenting</span>
                  </>
                ) : (
                  <>
                    <FolderTree className="w-3.5 h-3.5" />
                    <span>Segment Chapters</span>
                  </>
                )}
              </button>
            </div>

            <div className="space-y-2.5">
              <div>
                <label
                  htmlFor="sim-filename"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
                >
                  Archive Filename
                </label>
                <input
                  id="sim-filename"
                  type="text"
                  value={simFilename}
                  onChange={(e) => setSimFilename(e.target.value)}
                  className="w-full h-9 px-3 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:bg-white dark:focus:bg-[#0E1118] focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                />
              </div>
              <div>
                <label
                  htmlFor="sim-entries"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
                >
                  Internal File Paths (one per line)
                </label>
                <textarea
                  id="sim-entries"
                  rows={6}
                  value={simEntries}
                  onChange={(e) => setSimEntries(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md font-mono text-xs leading-relaxed text-slate-900 dark:text-slate-100 focus:outline-none focus:bg-white dark:focus:bg-[#0E1118] focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="pt-3.5 space-y-3">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={resolveUpload}
                onChange={(e) => setResolveUpload(e.target.checked)}
                className="rounded border-slate-300 dark:border-[#2A3042] text-[#2563EB] focus:ring-[#2563EB]"
              />
              <span>Also resolve DLsite metadata and series graph using the uploaded filename</span>
            </label>

            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) handleFileUpload(dropped);
              }}
              className="border border-dashed border-slate-300 dark:border-[#2A3042] rounded-md bg-slate-50 dark:bg-[#0B0D12] p-6 text-center"
            >
              <Upload className="w-5 h-5 text-slate-400 dark:text-slate-500 mx-auto" />
              <p className="text-xs font-medium text-slate-800 dark:text-slate-200 mt-2">
                Drop a .cbz or .zip archive here
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                Central directory is scanned in memory up to 25 MB without extracting pages to disk.
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".cbz,.zip,application/zip"
                onChange={(e) => {
                  const picked = e.target.files?.[0];
                  if (picked) handleFileUpload(picked);
                  e.target.value = '';
                }}
                className="hidden"
              />
              <button
                type="button"
                disabled={archiveBusy}
                onClick={() => fileInputRef.current?.click()}
                className="mt-3.5 h-8 inline-flex items-center gap-1.5 px-3.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] disabled:opacity-40 rounded-md transition-colors cursor-pointer"
              >
                {archiveBusy ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Inspecting Archive</span>
                  </>
                ) : (
                  <span>Choose Archive File</span>
                )}
              </button>
            </div>
          </div>
        )}

        {archiveError && (
          <div
            role="alert"
            className="mt-3 flex items-start gap-2 text-xs text-[#DC2626] dark:text-[#F87171] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-md px-3 py-2"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{archiveError}</span>
          </div>
        )}

        {chapters && archiveSummary && (
          <div className="mt-4 pt-3.5 border-t border-slate-200 dark:border-[#242938] space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Detected Chapter Manifest
                </h3>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                  <span>{chapters.length} chapters</span>
                  <span aria-hidden="true" className="mx-2 text-slate-300 dark:text-slate-600">
                    ·
                  </span>
                  <span>{archiveSummary.totalPages} pages total</span>
                  <span aria-hidden="true" className="mx-2 text-slate-300 dark:text-slate-600">
                    ·
                  </span>
                  <span>{archiveSummary.durationMs} ms</span>
                </div>
              </div>

              {archiveSummary.metadata && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenMetadataInInspector(
                      archiveSummary.filename,
                      archiveSummary.metadata!,
                      archiveSummary.durationMs
                    )
                  }
                  className="h-8 inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] bg-blue-50 dark:bg-[#192338] hover:bg-blue-100 dark:hover:bg-[#1F2C47] rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  <span>View Full Canonical Metadata</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {chapters.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-3">
                No supported image entries (.jpg, .png, .webp, .avif, .bmp) were found in this
                archive.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#242938] text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 w-12 text-right">Index</th>
                      <th className="py-2 pr-3 w-16 text-right">Ch. #</th>
                      <th className="py-2 pr-3">Chapter Name</th>
                      <th className="py-2 pr-3 text-right">Page Offset</th>
                      <th className="py-2 text-right">Pages</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#1D2230] text-xs">
                    {chapters.map((ch) => (
                      <tr
                        key={ch.chapterIndex}
                        className="hover:bg-slate-50 dark:hover:bg-[#181C27]"
                      >
                        <td className="py-2 pr-3 text-right font-mono text-slate-400 dark:text-slate-500 tabular-nums">
                          {ch.chapterIndex}
                        </td>
                        <td className="py-2 pr-3 text-right font-mono text-slate-700 dark:text-slate-300 tabular-nums">
                          {ch.chapterNumber ?? '—'}
                        </td>
                        <td className="py-2 pr-3 font-medium text-slate-900 dark:text-slate-100">
                          {ch.name}
                        </td>
                        <td className="py-2 pr-3 text-right font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                          {ch.startPage} – {ch.endPage}
                        </td>
                        <td className="py-2 text-right font-mono font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                          {ch.pageCount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Section 2: Tag Normalization Engine */}
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-slate-200 dark:border-[#242938]">
          <div>
            <h2 className="text-sm font-semibold text-slate-950 dark:text-slate-50">
              Tag Normalization Engine
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Maps raw Japanese DLsite marketing tags to canonical English taxonomy while retaining
              native tags for indexing.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setTagInput(SAMPLE_JP_TAGS)}
            className="h-7 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#242938] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
          >
            Load Sample Tags
          </button>
        </div>

        <div className="pt-3.5 space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              aria-label="Comma-separated Japanese or English tags"
              placeholder="Enter comma-separated JP tags (e.g. エルフ, 巨乳, 褐色, 催眠)..."
              className="flex-1 h-9 px-3 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md font-mono text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0E1118] focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
            />
            <button
              type="button"
              onClick={runTagNormalize}
              disabled={tagBusy || !tagInput.trim()}
              className="h-9 px-4 inline-flex items-center justify-center gap-1.5 bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] disabled:opacity-40 text-white text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            >
              {tagBusy ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Normalizing</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>Normalize Tags</span>
                </>
              )}
            </button>
          </div>

          {tagError && (
            <div
              role="alert"
              className="text-xs text-[#DC2626] dark:text-[#F87171] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-md px-3 py-2"
            >
              {tagError}
            </div>
          )}

          {tagResult && (
            <div className="pt-3 border-t border-slate-200 dark:border-[#242938] space-y-3">
              <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                <span>{tagResult.englishTags.length} normalized English tags</span>
                <span aria-hidden="true" className="mx-2 text-slate-300 dark:text-slate-600">
                  ·
                </span>
                <span>{tagResult.nativeTags.length} native tags retained</span>
                <span aria-hidden="true" className="mx-2 text-slate-300 dark:text-slate-600">
                  ·
                </span>
                <span>{tagResult.dictionarySize} dictionary entries</span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#242938] text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3">Native Input Tag</th>
                      <th className="py-2 pr-3">Normalized English Tag</th>
                      <th className="py-2 text-right">Resolution</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#1D2230] text-xs">
                    {tagResult.mappings.map((row) => (
                      <tr key={row.native} className="hover:bg-slate-50 dark:hover:bg-[#181C27]">
                        <td className="py-2 pr-3 font-mono text-slate-800 dark:text-slate-200">
                          {row.native}
                        </td>
                        <td className="py-2 pr-3 font-mono font-medium text-slate-950 dark:text-slate-100">
                          {row.english ?? '—'}
                        </td>
                        <td className="py-2 text-right font-medium">
                          <span
                            className={
                              row.source === 'dictionary'
                                ? 'text-[#16A34A] dark:text-[#22C55E]'
                                : row.source === 'ascii-passthrough'
                                  ? 'text-[#2563EB] dark:text-[#60A5FA]'
                                  : 'text-slate-400 dark:text-slate-500'
                            }
                          >
                            {row.source === 'dictionary'
                              ? 'Dictionary Match'
                              : row.source === 'ascii-passthrough'
                                ? 'ASCII Passthrough'
                                : 'Native Only'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
