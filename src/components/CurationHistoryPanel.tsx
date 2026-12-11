import React, { useState } from 'react';
import {
  ArchiveRestore,
  Clock,
  HardDrive,
  History,
  RotateCcw,
  X,
} from 'lucide-react';
import type { CurationBackupSummary, CurationHistoryEntry } from '../types/api';

interface CurationHistoryPanelProps {
  artistLabel: string;
  history: CurationHistoryEntry[];
  backups: CurationBackupSummary[];
  restoringBackup?: boolean;
  onRestoreBefore: (entryId: string) => void;
  onRestoreBackup: (filename: string) => void;
  onClose: () => void;
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString();
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const CurationHistoryPanel: React.FC<CurationHistoryPanelProps> = ({
  artistLabel,
  history,
  backups,
  restoringBackup = false,
  onRestoreBefore,
  onRestoreBackup,
  onClose,
}) => {
  const [tab, setTab] = useState<'actions' | 'backups'>('actions');
  const reversed = [...history].reverse();

  return (
    <section
      aria-label="Curation action history and rolling backups"
      className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg overflow-hidden"
    >
      <div className="px-3.5 py-2.5 bg-slate-50/80 dark:bg-[#151926] border-b border-slate-200 dark:border-[#242938] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <History className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9]">
                Curation History
              </h3>
              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {artistLabel} · {history.length}/50 saved
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#0B0D12] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setTab('actions')}
              className={`px-2 py-0.5 rounded font-medium transition-colors cursor-pointer tabular-nums ${
                tab === 'actions'
                  ? 'bg-slate-900 dark:bg-[#2563EB] text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Actions ({history.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('backups')}
              className={`px-2 py-0.5 rounded font-medium transition-colors cursor-pointer tabular-nums ${
                tab === 'backups'
                  ? 'bg-slate-900 dark:bg-[#2563EB] text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Disk Backups ({backups.length})
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close history panel"
            className="h-7 w-7 inline-flex items-center justify-center rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {tab === 'actions' ? (
        reversed.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No recorded curation actions for this artist yet. Merges, splits, borderline decisions,
            and Done changes are automatically snapshotted here.
          </div>
        ) : (
          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1E2330]">
            {reversed.map((entry, idx) => (
              <div
                key={entry.id}
                className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs hover:bg-slate-50/70 dark:hover:bg-[#171B26]/70 transition-colors"
              >
                <div className="min-w-0 flex items-center gap-2.5">
                  <span className="font-mono text-[10px] text-slate-400 dark:text-slate-500 tabular-nums w-5 shrink-0">
                    #{history.length - idx}
                  </span>
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900 dark:text-[#F1F5F9] truncate">
                      {entry.label}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums flex items-center gap-1.5">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span>{formatRelativeTime(entry.timestamp)}</span>
                      {entry.affectedMemberIds && entry.affectedMemberIds.length > 0 && (
                        <span>· {entry.affectedMemberIds.length} member(s)</span>
                      )}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onRestoreBefore(entry.id)}
                  className="h-7 px-2.5 inline-flex items-center gap-1 text-[11px] font-medium rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-700 dark:text-slate-200 hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Restore to before this</span>
                </button>
              </div>
            ))}
          </div>
        )
      ) : backups.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
          Rolling timestamped disk backups appear here automatically as curation changes are saved.
        </div>
      ) : (
        <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1E2330]">
          {backups.map((b) => (
            <div
              key={b.filename}
              className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs hover:bg-slate-50/70 dark:hover:bg-[#171B26]/70 transition-colors"
            >
              <div className="min-w-0 flex items-center gap-2">
                <HardDrive className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <div className="min-w-0">
                  <p className="font-mono text-[11px] font-medium text-slate-900 dark:text-[#F1F5F9] truncate">
                    {b.filename}
                  </p>
                  <p className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {new Date(b.createdAt).toLocaleString()} · {formatBytes(b.sizeBytes)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={restoringBackup}
                onClick={() => onRestoreBackup(b.filename)}
                className="h-7 px-2.5 inline-flex items-center gap-1 text-[11px] font-medium rounded border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/50 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <ArchiveRestore className="w-3 h-3" />
                <span>Restore Backup</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
