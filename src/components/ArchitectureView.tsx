import type { InfoResponse } from '../types/api';

interface ArchitectureViewProps {
  info: InfoResponse | null;
}

const PIPELINE_STAGES = [
  {
    step: '01. Archive Chapter Inspection',
    module: 'ArchiveInspector (yauzl)',
    file: 'src/modules/inspectors/ArchiveInspector.ts',
    summary:
      'Reads CBZ/ZIP central directories via random-access seeking without unpacking to disk, segmenting clumped pages by subfolders, filename chapter prefixes, or single unified chapters.',
  },
  {
    step: '02. Filename & Direct URL Parsing',
    module: 'TitleParser (IParserModule)',
    file: 'src/modules/parsers/TitleParser.ts',
    summary:
      'Normalizes paths, strips archive extensions, extracts RJ/RE/BJ/VJ codes, E-Hentai/MangaUpdates/nhentai/MangaDex URLs, events, creator blocks, parodies, languages, and release flags.',
  },
  {
    step: '03. DLsite & E-Hentai Primary Sourcers',
    module: 'DLsiteSourcer (priority: 1) · EHentaiSourcer (priority: 2)',
    file: 'src/modules/sourcers/DLsiteSourcer.ts',
    summary:
      'Primary sourcers for official Japanese/English titles, covers, product descriptions, DLsite series graphs, and structured E-Hentai namespaced tags (male, female, mixed, other).',
  },
  {
    step: '04. MangaUpdates, nhentai v2 & MangaDex Sourcers',
    module: 'MangaUpdates (3) · nhentai (4) · MangaDex (5)',
    file: 'src/modules/sourcers/MangaUpdatesSourcer.ts',
    summary:
      'Resolves scanlation aliases, authoritative English descriptions, publication status, MangaUpdates/AniList IDs, nhentai categorized v2 tags, and deduplicated MangaDex chapter feeds.',
  },
  {
    step: '05. Artist Catalog & Chapter Resolution',
    module: 'ArtistCatalogAggregator + ChapterResolver',
    file: 'src/modules/aggregators/ArtistCatalogAggregator.ts',
    summary:
      'Discovers complete author/circle bibliographies across all 5 sources with Japanese alias bridging, cross-source deduplication, and automatic multi-volume chapter grouping with merge/split overrides.',
  },
  {
    step: '06. Tag Normalization, Translation & Synthesis',
    module: 'TagNormalizer · Description Translator · MasterClient',
    file: 'src/core/MasterClient.ts',
    summary:
      'Merges all sourcer outputs in strict priority order (DLsite > E-Hentai > MangaUpdates > nhentai > MangaDex), always prioritizes DLsite descriptions, normalizes JP→EN tags, translates descriptions, and pre-fills MangaDot drafts.',
  },
];

const EXTENSION_MODULES = [
  {
    name: 'CBZReceiver (ComicInfo.xml)',
    contract: 'Pre-Pipeline Metadata & Cover Reader',
    detail:
      'Reads existing ComicInfo.xml descriptors and Page 1–2 cover buffers from local archives alongside ArchiveInspector chapter manifests.',
  },
  {
    name: 'AniListSourcer',
    contract: 'ISourcerModule (priority: 6)',
    detail:
      'Can register alongside the 5 active sourcers to enrich mainstream serialized manga with AniList IDs, staff credits, and cover banners.',
  },
];

export function ArchitectureView({ info }: ArchitectureViewProps) {
  return (
    <div className="space-y-4">
      {/* Live Registry */}
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4">
        <div className="pb-3 border-b border-slate-200 dark:border-[#242938]">
          <h2 className="text-sm font-semibold text-slate-950 dark:text-slate-50">
            Active MasterClient Registry
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Live module configuration loaded from the running server instance.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 pt-3.5">
          <div>
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Registered Parser
            </div>
            <div className="mt-1 font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
              {info?.parser ?? 'default-title-parser'}
            </div>
          </div>

          <div>
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Registered Sourcers
            </div>
            <div className="mt-1 space-y-0.5">
              {(
                info?.sourcers ?? [
                  { name: 'dlsite', priority: 1 },
                  { name: 'e-hentai', priority: 2 },
                  { name: 'mangaupdates', priority: 3 },
                  { name: 'nhentai', priority: 4 },
                  { name: 'mangadex', priority: 5 },
                ]
              ).map((s) => (
                <div
                  key={s.name}
                  className="font-mono text-xs text-slate-900 dark:text-slate-100 tabular-nums"
                >
                  {s.name}{' '}
                  <span className="text-slate-300 dark:text-slate-600">·</span>{' '}
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    priority {s.priority}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Tag Dictionary
            </div>
            <div className="mt-1 font-mono text-xs font-medium text-slate-900 dark:text-slate-100 tabular-nums">
              {info?.tagDictionarySize ?? 80} JP → EN entries
            </div>
          </div>

          <div>
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Server Safety Limits
            </div>
            <div className="mt-1 text-xs text-slate-700 dark:text-slate-300 space-y-0.5 tabular-nums">
              <div>Archive upload cap: {info?.limits.maxArchiveMb ?? 25} MB</div>
              <div>
                Batch caps: {info?.limits.maxParseBatch ?? 25} offline ·{' '}
                {info?.limits.maxResolveBatch ?? 10} live
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Pipeline Architecture */}
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4">
        <div className="pb-3 border-b border-slate-200 dark:border-[#242938]">
          <h2 className="text-sm font-semibold text-slate-950 dark:text-slate-50">
            Orchestration Pipeline
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Six modular stages uniting internal archive segmentation, 5-source metadata resolution,
            artist catalog chapter grouping, and MangaDot publishing.
          </p>
        </div>

        <div className="divide-y divide-slate-100 dark:divide-[#1D2230] mt-1">
          {PIPELINE_STAGES.map((stage) => (
            <div
              key={stage.step}
              className="py-3 grid grid-cols-1 lg:grid-cols-12 gap-2 lg:gap-5 items-start"
            >
              <div className="lg:col-span-4">
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  {stage.step}
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                  {stage.module}
                </div>
                <code className="block font-mono text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {stage.file}
                </code>
              </div>
              <p className="lg:col-span-8 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {stage.summary}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Extension Roadmap */}
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4">
        <div className="pb-3 border-b border-slate-200 dark:border-[#242938]">
          <h2 className="text-sm font-semibold text-slate-950 dark:text-slate-50">
            Next Pluggable Modules
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Designed to snap directly into the existing contracts without modifying{' '}
            <code className="font-mono text-slate-700 dark:text-slate-300">MasterClient</code>.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3.5">
          {EXTENSION_MODULES.map((mod) => (
            <div key={mod.name} className="space-y-1">
              <div className="flex flex-wrap items-baseline gap-1.5">
                <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-mono">
                  {mod.name}
                </span>
                <span className="text-xs text-slate-300 dark:text-slate-600">·</span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {mod.contract}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {mod.detail}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
