import React from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert, Upload } from 'lucide-react';
import type { SeriesCurationState } from '../types/api';
import { Badge, Button, Modal } from '../ui';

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
  return (
    <Modal
      open={open}
      onClose={onCancel}
      size="md"
      title={
        <span className="inline-flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-warn shrink-0" />
          <span>Unverified or Stale Series Included in Upload</span>
        </span>
      }
      subtitle={`${unverifiedItems.length} of ${totalRequested} selected series ${
        unverifiedItems.length === 1 ? 'is' : 'are'
      } not marked Done or changed since verification.`}
      footer={
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          <Button variant="secondary" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            {doneVerifiedCount > 0 && (
              <Button variant="secondary" size="sm" onClick={onProceedOnlyDone}>
                <CheckCircle2 className="w-3.5 h-3.5 text-ok" />
                <span>Upload Only Verified Done ({doneVerifiedCount})</span>
              </Button>
            )}
            <Button variant="primary" size="sm" onClick={onProceedAll}>
              <Upload className="w-3.5 h-3.5" />
              <span>Proceed Anyway ({totalRequested})</span>
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-2">
        {unverifiedItems.map((item) => (
          <div
            key={item.id}
            className="px-3 py-2 rounded-md border border-line bg-inset flex items-center justify-between gap-3 text-[12px]"
          >
            <div className="min-w-0">
              <p className="font-medium text-fg truncate">{item.title}</p>
              <p className="text-[11px] text-warn flex items-center gap-1 mt-0.5">
                <AlertTriangle className="w-3 h-3 shrink-0" />
                <span>{item.reason}</span>
              </p>
            </div>
            <Badge tone={item.isStale ? 'warn' : 'neutral'} className="shrink-0">
              {item.isStale ? 'Stale Done' : item.state.replace('_', ' ')}
            </Badge>
          </div>
        ))}
      </div>
    </Modal>
  );
};
