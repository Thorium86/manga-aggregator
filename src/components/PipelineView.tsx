import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { CanonicalMetadata } from '../core/types';
import type { ResolveResponse } from '../types/api';
import { MangaDotUploadWorkbench } from './MangaDotUploadWorkbench';

const DIRECT_PIPELINE_STORAGE_KEY = 'manga-metadata-hub:direct-pipeline:v1';

interface PipelineViewProps {
  activeMetadata: CanonicalMetadata | null;
  uploadToken?: string;
  onUploadTokenChange?: (token: string) => void;
  onMetadataResolved?: (rawInput: string, payload: ResolveResponse) => void;
}

export function PipelineView({
  activeMetadata,
  uploadToken,
  onUploadTokenChange,
  onMetadataResolved,
}: PipelineViewProps) {
  const [resetNonce, setResetNonce] = useState(0);
  const [useActiveMeta, setUseActiveMeta] = useState(false);

  const handleClearQueue = () => {
    try {
      localStorage.removeItem(DIRECT_PIPELINE_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    setUseActiveMeta(false);
    setResetNonce((n) => n + 1);
  };

  const handleLoadFromInspector = () => {
    if (!activeMetadata) return;
    setUseActiveMeta(true);
    setResetNonce((n) => n + 1);
  };

  return (
    <div className="space-y-4">
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-2">
            <h1 className="text-sm font-semibold text-slate-900 dark:text-[#F1F5F9]">
              Direct Acquisition &amp; MangaDot Upload Pipeline
            </h1>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 hidden md:inline">
              ·
            </span>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              nhentai · E-Hentai · ASMHentai · Hitomi.la · Local CBZ/ZIP → Stitch Chapters → Publish to MangaDot
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {activeMetadata && (
            <button
              type="button"
              onClick={handleLoadFromInspector}
              className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] bg-blue-50/70 dark:bg-blue-950/30 hover:bg-blue-100 dark:hover:bg-blue-950/50 border border-blue-200/80 dark:border-blue-900/60 rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              <span>Load Inspector Entry</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleClearQueue}
            className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-[#181C27] hover:bg-slate-100 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#262C3D] rounded-md transition-colors whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset Pipeline</span>
          </button>
        </div>
      </section>

      <MangaDotUploadWorkbench
        variant="page"
        contextKey={`direct-pipeline:${resetNonce}:${useActiveMeta ? activeMetadata?.title.display ?? '' : 'blank'}`}
        initialMetadata={useActiveMeta ? activeMetadata : null}
        storageKey={DIRECT_PIPELINE_STORAGE_KEY}
        uploadToken={uploadToken}
        onUploadTokenChange={onUploadTokenChange}
        onMetadataResolved={onMetadataResolved}
      />
    </div>
  );
}
