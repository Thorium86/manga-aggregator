import type { CatalogBatchItemState, LocalDownloadJobState } from '../types/api';

export type WorkbenchJobKind = 'pipeline' | 'batch' | 'load-all' | 'local-download';

export type WorkbenchJobStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'completed_with_errors'
  | 'failed'
  | 'cancelled';

export interface WorkbenchJob {
  id: string;
  kind: WorkbenchJobKind;
  title: string;
  ownerTabId?: string;
  ownerLabel?: string;
  status: WorkbenchJobStatus;
  completedUnits: number;
  totalUnits: number;
  progress?: number;
  currentStep?: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  /** Optional expanded details for 8-concurrent catalog batches */
  batchItems?: CatalogBatchItemState[];
  /** Optional expanded details for local downloads */
  localDownload?: LocalDownloadJobState;
  onCancel?: () => void;
  onRetryFailed?: () => void;
  onCancelItem?: (itemId: string) => void;
  onOpenOwner?: () => void;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  tone: 'neutral' | 'ok' | 'warn' | 'danger' | 'info';
  source: string;
  message: string;
}

export interface ProblemItem {
  id: string;
  sourceId: string;
  sourceLabel: string;
  severity: 'error' | 'warning';
  message: string;
  onOpen?: () => void;
}

export function isJobActive(status: WorkbenchJobStatus): boolean {
  return status === 'queued' || status === 'running';
}
