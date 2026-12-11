import React from 'react';
import { AlertCircle, X } from 'lucide-react';

export type SemanticTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger' | 'info' | 'run';

const TONE_BADGE_CLASSES: Record<SemanticTone, string> = {
  neutral: 'text-fg-muted bg-inset border-line',
  accent: 'text-accent bg-accent-soft border-accent/30',
  ok: 'text-ok bg-ok-bg border-ok/30',
  warn: 'text-warn bg-warn-bg border-warn/30',
  danger: 'text-danger bg-danger-bg border-danger/30',
  info: 'text-info bg-info-bg border-info/30',
  run: 'text-run bg-run-bg border-run/30',
};

const TONE_DOT_CLASSES: Record<SemanticTone, string> = {
  neutral: 'bg-fg-faint',
  accent: 'bg-accent',
  ok: 'bg-ok',
  warn: 'bg-warn',
  danger: 'bg-danger',
  info: 'bg-info',
  run: 'bg-run',
};

export interface BadgeProps {
  tone?: SemanticTone;
  icon?: React.ReactNode;
  children: React.ReactNode;
  title?: string;
  className?: string;
}

export const Badge: React.FC<BadgeProps> = ({
  tone = 'neutral',
  icon,
  children,
  title,
  className = '',
}) => (
  <span
    title={title}
    className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium rounded border whitespace-nowrap shrink-0 tabular-nums ${TONE_BADGE_CLASSES[tone]} ${className}`}
  >
    {icon && <span className="inline-flex shrink-0">{icon}</span>}
    <span>{children}</span>
  </span>
);

export interface StatusDotProps {
  tone?: SemanticTone;
  label?: string;
  className?: string;
}

export const StatusDot: React.FC<StatusDotProps> = ({ tone = 'neutral', label, className = '' }) => (
  <span className={`inline-flex items-center gap-1.5 text-[12px] text-fg-muted whitespace-nowrap ${className}`}>
    <span
      aria-hidden="true"
      className={`w-2 h-2 rounded-full shrink-0 ${TONE_DOT_CLASSES[tone]}`}
    />
    {label && <span>{label}</span>}
  </span>
);

export interface ChipProps {
  label: string;
  onRemove?: () => void;
  tone?: SemanticTone;
  className?: string;
}

export const Chip: React.FC<ChipProps> = ({
  label,
  onRemove,
  tone = 'neutral',
  className = '',
}) => (
  <span
    className={`inline-flex items-center gap-1 px-2 py-0.5 text-[12px] rounded border whitespace-nowrap shrink-0 ${TONE_BADGE_CLASSES[tone]} ${className}`}
  >
    <span>{label}</span>
    {onRemove && (
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${label}`}
        className="inline-flex items-center justify-center rounded hover:bg-hover p-0.5 cursor-pointer"
      >
        <X className="w-3 h-3" />
      </button>
    )}
  </span>
);

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
  secondaryAction?: React.ReactNode;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  secondaryAction,
  className = '',
}) => (
  <div
    className={`flex flex-col items-center justify-center text-center py-12 px-6 max-w-md mx-auto ${className}`}
  >
    {icon && (
      <div className="w-10 h-10 rounded-md bg-inset border border-line flex items-center justify-center text-fg-muted mb-3">
        {icon}
      </div>
    )}
    <h2 className="text-[14px] font-semibold text-fg">{title}</h2>
    <p className="text-[13px] text-fg-muted mt-1">{description}</p>
    {(action || secondaryAction) && (
      <div className="flex flex-wrap items-center justify-center gap-2 mt-4">
        {action}
        {secondaryAction}
      </div>
    )}
  </div>
);

export interface SkeletonProps {
  className?: string;
  rows?: number;
}

export const Skeleton: React.FC<SkeletonProps> = ({ className = '', rows = 1 }) => {
  if (rows <= 1) {
    return <div className={`animate-pulse bg-inset rounded h-4 ${className}`} />;
  }
  return (
    <div className="space-y-2">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className={`animate-pulse bg-inset rounded wb-row ${className}`} />
      ))}
    </div>
  );
};

export interface ErrorBannerProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  onDismiss?: () => void;
  className?: string;
}

export const ErrorBanner: React.FC<ErrorBannerProps> = ({
  title,
  message,
  onRetry,
  onDismiss,
  className = '',
}) => (
  <div
    role="alert"
    className={`flex items-start justify-between gap-3 px-3 py-2.5 rounded border border-danger/35 bg-danger-bg text-danger text-[13px] ${className}`}
  >
    <div className="flex items-start gap-2 min-w-0">
      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
      <div className="min-w-0">
        {title && <p className="font-semibold">{title}</p>}
        <p className="break-words">{message}</p>
      </div>
    </div>
    <div className="flex items-center gap-1.5 shrink-0">
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="px-2 py-1 text-[12px] font-medium rounded border border-danger/40 hover:bg-danger hover:text-accent-fg transition-colors cursor-pointer"
        >
          Retry
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss error"
          className="p-1 rounded hover:bg-danger/15 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  </div>
);
