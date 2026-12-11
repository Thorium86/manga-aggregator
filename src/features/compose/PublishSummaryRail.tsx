import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ImageOff,
  KeyRound,
  Send,
  Settings,
} from 'lucide-react';
import type { MissingInfoKind, MissingInfoReport } from '../../modules/pipeline/MissingInfoAuditor';
import { isSafeHttpUrl } from '../../types/api';
import { Badge, Button, StatusDot } from '../../ui';

export interface PublishSummaryRailProps {
  title: string;
  coverUrl?: string | null;
  targetMode: 'create-new' | 'existing-id';
  existingMangaId: string;
  metadataOnly: boolean;
  chapterCount: number;
  sourcedChapterCount: number;
  estimatedPages: number;
  missingReport: MissingInfoReport;
  mangaDotConnected: boolean;
  hasSessionToken: boolean;
  publishing: boolean;
  blockReason: string | null;
  onPublish: () => void;
  onJumpToIssue: (kind: MissingInfoKind) => void;
  onOpenSettings: () => void;
  onDiscardDraft: () => void;
}

export const PublishSummaryRail: React.FC<PublishSummaryRailProps> = ({
  title,
  coverUrl,
  targetMode,
  existingMangaId,
  metadataOnly,
  chapterCount,
  sourcedChapterCount,
  estimatedPages,
  missingReport,
  mangaDotConnected,
  hasSessionToken,
  publishing,
  blockReason,
  onPublish,
  onJumpToIssue,
  onOpenSettings,
  onDiscardDraft,
}) => {
  const safeCover =
    coverUrl && (coverUrl.startsWith('data:image/') || isSafeHttpUrl(coverUrl)) ? coverUrl : null;

  return (
    <aside
      aria-label="Publish summary"
      className="w-full lg:w-[300px] xl:w-[320px] shrink-0 lg:sticky lg:top-3 space-y-3"
    >
      <div className="rounded-md border border-line bg-panel overflow-hidden">
        <div className="px-3 py-2 border-b border-line bg-raised flex items-center justify-between">
          <span className="text-[12px] font-semibold text-fg">Publish summary</span>
          <Badge tone={metadataOnly ? 'info' : 'accent'}>
            {metadataOnly
              ? 'Metadata only'
              : targetMode === 'existing-id'
                ? `Existing #${existingMangaId || '?'}`
                : 'New entry + chapters'}
          </Badge>
        </div>

        <div className="p-3 space-y-3">
          {/* Cover + Title preview */}
          <div className="flex items-start gap-2.5">
            <div className="w-12 h-16 rounded border border-line bg-inset overflow-hidden shrink-0 flex items-center justify-center">
              {safeCover ? (
                <img
                  src={safeCover}
                  alt={title || 'Cover preview'}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <ImageOff className="w-4 h-4 text-fg-faint" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold text-fg line-clamp-2">
                {title.trim() || 'Untitled entry'}
              </p>
              {!metadataOnly && (
                <p className="text-[11px] font-mono tabular-nums text-fg-muted mt-1">
                  {sourcedChapterCount}/{chapterCount} sourced ch
                  {estimatedPages > 0 ? ` · ${estimatedPages}p` : ''}
                </p>
              )}
            </div>
          </div>

          {/* Connection Status (token lives in Settings, NOT page body) */}
          <div className="rounded border border-line bg-inset px-2.5 py-2 flex items-center justify-between gap-2 text-[12px]">
            <span className="inline-flex items-center gap-1.5 text-fg-muted min-w-0">
              <StatusDot tone={mangaDotConnected ? 'ok' : 'warn'} />
              <span className="truncate">
                {mangaDotConnected
                  ? hasSessionToken
                    ? 'MangaDot (session token)'
                    : 'MangaDot (server env)'
                  : 'MangaDot not configured'}
              </span>
            </span>
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline shrink-0 cursor-pointer"
            >
              {hasSessionToken ? <Settings className="w-3 h-3" /> : <KeyRound className="w-3 h-3" />}
              <span>Settings</span>
            </button>
          </div>

          {/* Readiness Checklist */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-medium text-fg-muted">Readiness checklist</p>
            {missingReport.items.length === 0 ? (
              <div className="rounded border border-ok/35 bg-ok-bg px-2.5 py-2 text-[12px] text-ok flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>All required fields ready</span>
              </div>
            ) : (
              <div className="space-y-1">
                {missingReport.items.map((issue) => (
                  <button
                    key={issue.kind}
                    type="button"
                    onClick={() => onJumpToIssue(issue.kind)}
                    className="w-full text-left px-2.5 py-1.5 rounded border border-warn/35 bg-warn-bg text-[11px] text-warn hover:brightness-105 flex items-start gap-1.5 cursor-pointer"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span className="flex-1 min-w-0">
                      <strong className="font-semibold">{issue.label}:</strong> {issue.detail}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Primary Publish CTA + Explicit Disabled Reason */}
          <div className="space-y-1.5 pt-1">
            <Button
              variant="primary"
              size="md"
              className="w-full"
              loading={publishing}
              disabled={Boolean(blockReason) || publishing}
              onClick={onPublish}
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                {metadataOnly
                  ? 'Create MangaDot Entry'
                  : targetMode === 'existing-id'
                    ? `Upload ${sourcedChapterCount} Chapter${sourcedChapterCount === 1 ? '' : 's'}`
                    : 'Create & Upload to MangaDot'}
              </span>
            </Button>
            {blockReason && (
              <p className="text-[11px] text-warn leading-snug">{blockReason}</p>
            )}
          </div>

          <div className="pt-2 border-t border-line flex justify-end">
            <Button variant="ghost" size="xs" onClick={onDiscardDraft}>
              Discard draft
            </Button>
          </div>
        </div>
      </div>
    </aside>
  );
};
