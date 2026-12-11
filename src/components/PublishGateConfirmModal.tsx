import React from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert, Upload, X } from 'lucide-react';
import type { SeriesCurationState } from '../types/api';

export interface PublishGateUnverifiedItem {
  id: string;
  title: string;
  state: SeriesCurationState;
  isStale: boolean;
  reason: string;
}

interface PublishGateConfirmModalProps {
  open: boolean;
  totalRequested: number;
  doneVerifiedCount: number;
  unverifiedItems: PublishGateUnverifiedItem[];
  onProceedAll: () => void;
  onProceedOnlyDone: () => void;
  onCancel: () => void;
}

export const PublishGateConfirmModal: React.FC<PublishGateConfirmModalProps> = ({
  open,
  totalRequested,
  doneVerifiedCount,
  unverifiedItems,
  onProceedAll,
  onProceedOnlyDone,
  onCancel,
}) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Publish gate confirmation"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-xl border border-amber-300 dark:border-amber-800/70 bg-white dark:bg-[#12151E] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 bg-amber-50/80 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900/60 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <ShieldAlert className="w-5 h-5 text-[#D97706] dark:text-[#FBBF24] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-[#F1F5F9]">
                Unverified or Stale Series Included in Upload
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                {unverifiedItems.length} of {totalRequested} selected series{' '}
                {unverifiedItems.length === 1 ? 'is' : 'are'} not marked <strong>Done</strong> (or
                changed since verification).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close publish gate warning"
            className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-3.5 space-y-2">
          {unverifiedItems.map((item) => (
            <div
              key={item.id}
              className="px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242938] bg-slate-50/70 dark:bg-[#0D1017] flex items-center justify-between gap-3 text-xs"
            >
              <div className="min-w-0">
                <p className="font-medium text-slate-900 dark:text-[#F1F5F9] truncate">
                  {item.title}
                </p>
                <p className="text-[11px] text-amber-700 dark:text-amber-300 flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  <span>{item.reason}</span>
                </p>
              </div>
              <span className="font-mono text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400 shrink-0">
                {item.isStale ? 'Stale Done' : item.state.replace('_', ' ')}
              </span>
            </div>
          ))}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-[#242938] bg-slate-50/80 dark:bg-[#0E1119] flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-8 px-3 rounded-md text-xs font-medium border border-slate-300 dark:border-[#2A3042] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1B202E] cursor-pointer"
          >
            Cancel
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {doneVerifiedCount > 0 && (
              <button
                type="button"
                onClick={onProceedOnlyDone}
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md text-xs font-semibold bg-[#16A34A] hover:bg-[#15803D] text-white transition-colors cursor-pointer tabular-nums"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Upload Only Verified Done ({doneVerifiedCount})</span>
              </button>
            )}
            <button
              type="button"
              onClick={onProceedAll}
              className="h-8 px-3.5 inline-flex items-center gap-1.5 rounded-md text-xs font-semibold bg-[#D97706] hover:bg-[#B45309] text-white transition-colors cursor-pointer tabular-nums"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Proceed Anyway ({totalRequested})</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
