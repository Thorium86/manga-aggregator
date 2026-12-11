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
  onOpenMetadataInInspector?: (
    filename: string,
    metadata: CanonicalMetadata,
    durationMs: number
  ) => void;
}

export function ArchiveAndTagsView({ onOpenMetadataInInspector }: ArchiveAndTagsViewProps) {
  const [archiveMode, setArchiveMode] = useState<'simulate' | 'upload'>('simulate');
  const [simFilename, setSimFilename] = useState('');
  const [simEntries, setSimEntries] = useState('');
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
  const [tagInput, setTagInput] = useState('');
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
        body: JSON.stringify({ filename: simFilename || 'archive.cbz', entries: entryLines }),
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
      <section className="bg-panel border border-line rounded-md p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-line">
          <div>
            <h2 className="text-[14px] font-semibold text-fg">Archive Chapter Inspector</h2>
            <p className="text-[12px] text-fg-muted mt-0.5">
              Reads ZIP central directories via{' '}
              <code className="font-mono text-fg">yauzl</code> without unpacking to disk, segmenting
              clumped pages by subfolders or chapter filename prefixes.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Archive inspection mode"
            className="inline-flex items-center p-0.5 bg-inset border border-line rounded-md self-start sm:self-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={archiveMode === 'simulate'}
              onClick={() => setArchiveMode('simulate')}
              className={`px-2.5 py-1 text-[12px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                archiveMode === 'simulate'
                  ? 'bg-raised text-fg shadow-2xs'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              Simulate Tree
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={archiveMode === 'upload'}
              onClick={() => setArchiveMode('upload')}
              className={`px-2.5 py-1 text-[12px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                archiveMode === 'upload'
                  ? 'bg-raised text-fg shadow-2xs'
                  : 'text-fg-muted hover:text-fg'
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
                <span className="text-[12px] text-fg-muted mr-1">Samples:</span>
                {Object.entries(SAMPLE_TREES).map(([key, sample]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setSimFilename(sample.filename);
                      setSimEntries(sample.entries);
                    }}
                    className="h-7 px-2.5 text-[12px] font-medium text-fg bg-raised hover:bg-hover border border-line rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {sample.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={runSimulatedSegment}
                disabled={archiveBusy || !simEntries.trim()}
                className="h-8 inline-flex items-center gap-1.5 px-3.5 text-[12px] font-medium text-accent-fg bg-accent hover:bg-accent-hover disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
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
                  className="block text-[12px] font-medium text-fg-muted mb-1"
                >
                  Archive Filename
                </label>
                <input
                  id="sim-filename"
                  type="text"
                  value={simFilename}
                  onChange={(e) => setSimFilename(e.target.value)}
                  placeholder="e.g. [Artist] Work Title [Digital].cbz"
                  className="w-full h-9 px-3 bg-inset border border-line rounded-md font-mono text-[12px] text-fg placeholder:text-fg-faint focus:outline-none focus:border-accent"
                />
              </div>
              <div>
                <label
                  htmlFor="sim-entries"
                  className="block text-[12px] font-medium text-fg-muted mb-1"
                >
                  Internal File Paths (one per line)
                </label>
                <textarea
                  id="sim-entries"
                  rows={6}
                  value={simEntries}
                  onChange={(e) => setSimEntries(e.target.value)}
                  placeholder="Chapter 01/001.jpg&#10;Chapter 01/002.jpg&#10;Chapter 02/001.jpg"
                  className="w-full p-2.5 bg-inset border border-line rounded-md font-mono text-[12px] leading-relaxed text-fg placeholder:text-fg-faint focus:outline-none focus:border-accent"
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="pt-3.5 space-y-3">
            <label className="inline-flex items-center gap-2 text-[12px] text-fg cursor-pointer select-none">
              <input
                type="checkbox"
                checked={resolveUpload}
                onChange={(e) => setResolveUpload(e.target.checked)}
                className="rounded border-line accent-accent"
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
              className="border border-dashed border-line-strong rounded-md bg-inset p-6 text-center"
            >
              <Upload className="w-5 h-5 text-fg-faint mx-auto" />
              <p className="text-[13px] font-medium text-fg mt-2">
                Drop a .cbz or .zip archive here
              </p>
              <p className="text-[12px] text-fg-muted mt-1">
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
                className="mt-3.5 h-8 inline-flex items-center gap-1.5 px-3.5 text-[12px] font-medium text-accent-fg bg-accent hover:bg-accent-hover disabled:opacity-40 rounded-md transition-colors cursor-pointer"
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
            className="mt-3 flex items-start gap-2 text-[12px] text-danger bg-danger-bg border border-danger/30 rounded-md px-3 py-2"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{archiveError}</span>
          </div>
        )}

        {chapters && archiveSummary && (
          <div className="mt-4 pt-3.5 border-t border-line space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <h3 className="text-[13px] font-semibold text-fg">Detected Chapter Manifest</h3>
                <div className="text-[12px] text-fg-muted mt-0.5 tabular-nums">
                  <span>{chapters.length} chapters</span>
                  <span aria-hidden="true" className="mx-2 text-fg-faint">
                    ·
                  </span>
                  <span>{archiveSummary.totalPages} pages total</span>
                  <span aria-hidden="true" className="mx-2 text-fg-faint">
                    ·
                  </span>
                  <span>{archiveSummary.durationMs} ms</span>
                </div>
              </div>

              {archiveSummary.metadata && onOpenMetadataInInspector && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenMetadataInInspector(
                      archiveSummary.filename,
                      archiveSummary.metadata!,
                      archiveSummary.durationMs
                    )
                  }
                  className="h-8 inline-flex items-center gap-1.5 px-2.5 text-[12px] font-medium text-accent bg-accent-soft hover:bg-selected rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  <span>Open in Compose</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {chapters.length === 0 ? (
              <p className="text-[12px] text-fg-muted py-3">
                No supported image entries (.jpg, .png, .webp, .avif, .bmp) were found in this
                archive.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-line text-[11px] font-medium text-fg-muted">
                      <th className="py-2 pr-3 w-12 text-right">Index</th>
                      <th className="py-2 pr-3 w-16 text-right">Ch. #</th>
                      <th className="py-2 pr-3">Chapter Name</th>
                      <th className="py-2 pr-3 text-right">Page Offset</th>
                      <th className="py-2 text-right">Pages</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-[12px]">
                    {chapters.map((ch) => (
                      <tr key={ch.chapterIndex} className="hover:bg-hover">
                        <td className="py-2 pr-3 text-right font-mono text-fg-faint tabular-nums">
                          {ch.chapterIndex}
                        </td>
                        <td className="py-2 pr-3 text-right font-mono text-fg-muted tabular-nums">
                          {ch.chapterNumber ?? '—'}
                        </td>
                        <td className="py-2 pr-3 font-medium text-fg">{ch.name}</td>
                        <td className="py-2 pr-3 text-right font-mono text-fg-muted tabular-nums">
                          {ch.startPage} – {ch.endPage}
                        </td>
                        <td className="py-2 text-right font-mono font-medium text-fg tabular-nums">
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
      <section className="bg-panel border border-line rounded-md p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-line">
          <div>
            <h2 className="text-[14px] font-semibold text-fg">Tag Normalization Engine</h2>
            <p className="text-[12px] text-fg-muted mt-0.5">
              Maps raw Japanese DLsite marketing tags to canonical English taxonomy while retaining
              native tags for indexing.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setTagInput(SAMPLE_JP_TAGS)}
            className="h-7 px-2.5 text-[12px] font-medium text-fg bg-raised hover:bg-hover border border-line rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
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
              className="flex-1 h-9 px-3 bg-inset border border-line rounded-md font-mono text-[12px] text-fg placeholder:text-fg-faint focus:outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={runTagNormalize}
              disabled={tagBusy || !tagInput.trim()}
              className="h-9 px-4 inline-flex items-center justify-center gap-1.5 bg-accent hover:bg-accent-hover disabled:opacity-40 text-accent-fg text-[12px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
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
              className="text-[12px] text-danger bg-danger-bg border border-danger/30 rounded-md px-3 py-2"
            >
              {tagError}
            </div>
          )}

          {tagResult && (
            <div className="pt-3 border-t border-line space-y-3">
              <div className="text-[12px] text-fg-muted tabular-nums">
                <span>{tagResult.englishTags.length} normalized English tags</span>
                <span aria-hidden="true" className="mx-2 text-fg-faint">
                  ·
                </span>
                <span>{tagResult.nativeTags.length} native tags retained</span>
                <span aria-hidden="true" className="mx-2 text-fg-faint">
                  ·
                </span>
                <span>{tagResult.dictionarySize} dictionary entries</span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-line text-[11px] font-medium text-fg-muted">
                      <th className="py-2 pr-3">Native Input Tag</th>
                      <th className="py-2 pr-3">Normalized English Tag</th>
                      <th className="py-2 text-right">Resolution</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-[12px]">
                    {tagResult.mappings.map((row) => (
                      <tr key={row.native} className="hover:bg-hover">
                        <td className="py-2 pr-3 font-mono text-fg">{row.native}</td>
                        <td className="py-2 pr-3 font-mono font-medium text-fg">
                          {row.english ?? '—'}
                        </td>
                        <td className="py-2 text-right font-medium">
                          <span
                            className={
                              row.source === 'dictionary'
                                ? 'text-ok'
                                : row.source === 'ascii-passthrough'
                                  ? 'text-accent'
                                  : 'text-fg-faint'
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
