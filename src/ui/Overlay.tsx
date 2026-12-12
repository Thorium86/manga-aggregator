import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { Button } from './Button';
import type { SemanticTone } from './Status';

function useDialogFocusTrap(open: boolean, containerRef: React.RefObject<HTMLElement | null>, onClose: () => void) {
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    prevFocusRef.current = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const el = containerRef.current;
    if (el) {
      const focusable = el.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      focusable?.focus();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && containerRef.current) {
        const nodes = Array.from(
          containerRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (nodes.length === 0) return;
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
      prevFocusRef.current?.focus();
    };
  }, [open, containerRef]);
}

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl' | 'workspace';

const MODAL_SIZE_CLASSES: Record<ModalSize, string> = {
  sm: 'max-w-md',
  md: 'max-w-xl',
  lg: 'max-w-3xl',
  xl: 'max-w-5xl',
  workspace: 'max-w-[96vw] h-[92vh]',
};

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  size?: ModalSize;
  footer?: React.ReactNode;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  size = 'md',
  footer,
  headerActions,
  children,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogFocusTrap(open, dialogRef, onClose);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-[1px] animate-backdrop-in"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={dialogRef}
        className={`relative z-10 w-full ${MODAL_SIZE_CLASSES[size]} max-h-[92vh] flex flex-col bg-panel border border-line-strong rounded-md shadow-2xl overflow-hidden animate-modal-in`}
      >
        <div className="px-4 py-3 border-b border-line bg-raised flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[14px] font-semibold text-fg leading-snug">
              {title}
            </h2>
            {subtitle && <p className="text-[12px] text-fg-muted mt-0.5">{subtitle}</p>}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {headerActions}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close dialog"
              className="h-7 w-7 inline-flex items-center justify-center rounded border border-line text-fg-muted hover:text-fg hover:bg-hover cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-4">{children}</div>
        {footer && (
          <div className="px-4 py-2.5 border-t border-line bg-raised flex flex-wrap items-center justify-end gap-2 shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  loading?: boolean;
  confirmDisabled?: boolean;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  loading = false,
  confirmDisabled = false,
}) => (
  <Modal
    open={open}
    onClose={onClose}
    title={title}
    size="sm"
    footer={
      <>
        <Button variant="secondary" size="sm" onClick={onClose} disabled={loading}>
          {cancelLabel}
        </Button>
        <Button
          variant={danger ? 'danger' : 'primary'}
          size="sm"
          onClick={onConfirm}
          loading={loading}
          disabled={confirmDisabled}
        >
          {confirmLabel}
        </Button>
      </>
    }
  >
    <div className="text-[13px] text-fg-muted space-y-2">{description}</div>
  </Modal>
);

export interface SidePanelProps {
  open: boolean;
  onClose: () => void;
  side?: 'left' | 'right';
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  widthClass?: string;
  headerActions?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export const SidePanel: React.FC<SidePanelProps> = ({
  open,
  onClose,
  side = 'right',
  title,
  subtitle,
  widthClass = 'w-[480px] max-w-[94vw]',
  headerActions,
  footer,
  children,
}) => {
  const titleId = useId();
  const panelRef = useRef<HTMLElement | null>(null);
  useDialogFocusTrap(open, panelRef, onClose);

  if (!open) return null;

  return (
    <div
      className={`fixed inset-0 z-50 flex ${side === 'right' ? 'justify-end' : 'justify-start'}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <div
        className="fixed inset-0 bg-black/55 animate-backdrop-in"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        ref={panelRef}
        className={`relative z-10 h-full ${widthClass} bg-panel ${
          side === 'right' ? 'border-l' : 'border-r'
        } border-line-strong shadow-2xl flex flex-col animate-drawer-in`}
      >
        <div className="px-4 py-3 border-b border-line bg-raised flex items-start justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[14px] font-semibold text-fg truncate">
              {title}
            </h2>
            {subtitle && <p className="text-[12px] text-fg-muted truncate">{subtitle}</p>}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {headerActions}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close panel"
              className="h-7 w-7 inline-flex items-center justify-center rounded border border-line text-fg-muted hover:text-fg hover:bg-hover cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-4">{children}</div>
        {footer && (
          <div className="px-4 py-2.5 border-t border-line bg-raised flex items-center justify-end gap-2 shrink-0">
            {footer}
          </div>
        )}
      </aside>
    </div>
  );
};

export interface PopoverProps {
  trigger: React.ReactNode;
  align?: 'left' | 'right';
  className?: string;
  children: (close: () => void) => React.ReactNode;
}

export const Popover: React.FC<PopoverProps> = ({
  trigger,
  align = 'left',
  className = '',
  children,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative inline-flex">
      <div onClick={() => setOpen((prev) => !prev)}>{trigger}</div>
      {open && (
        <div
          className={`absolute top-full mt-1 z-40 min-w-[200px] bg-panel border border-line-strong rounded-md shadow-xl p-2 animate-modal-in ${
            align === 'right' ? 'right-0' : 'left-0'
          } ${className}`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
};

export interface TooltipProps {
  content: string;
  children: React.ReactNode;
}

export const Tooltip: React.FC<TooltipProps> = ({ content, children }) => (
  <span title={content} className="inline-flex items-center">
    {children}
  </span>
);

export interface ToastItem {
  id: string;
  message: string;
  tone?: SemanticTone;
  actionLabel?: string;
  onAction?: () => void;
}

export interface ToastViewportProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export const ToastViewport: React.FC<ToastViewportProps> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="Notifications"
      aria-live="polite"
      className="fixed bottom-8 right-4 z-50 flex flex-col gap-2 max-w-md pointer-events-none"
    >
      {toasts.map((toast) => {
        const tone = toast.tone ?? 'neutral';
        const Icon =
          tone === 'ok'
            ? CheckCircle2
            : tone === 'warn'
              ? AlertTriangle
              : tone === 'danger'
                ? XCircle
                : Info;
        const iconColor =
          tone === 'ok'
            ? 'text-ok'
            : tone === 'warn'
              ? 'text-warn'
              : tone === 'danger'
                ? 'text-danger'
                : 'text-info';

        return (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-center gap-2.5 px-3 py-2 rounded-md bg-panel border border-line-strong shadow-xl text-[13px] text-fg animate-modal-in"
          >
            <Icon className={`w-4 h-4 shrink-0 ${iconColor}`} aria-hidden="true" />
            <span className="flex-1 min-w-0 break-words">{toast.message}</span>
            {toast.actionLabel && toast.onAction && (
              <button
                type="button"
                onClick={() => {
                  toast.onAction?.();
                  onDismiss(toast.id);
                }}
                className="px-2 py-0.5 text-[12px] font-semibold rounded bg-accent-soft text-accent border border-accent/35 hover:bg-accent hover:text-accent-fg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {toast.actionLabel}
              </button>
            )}
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="p-0.5 text-fg-faint hover:text-fg rounded cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
