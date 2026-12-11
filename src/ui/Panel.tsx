import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

export interface PanelProps {
  children: React.ReactNode;
  className?: string;
}

export const Panel: React.FC<PanelProps> = ({ children, className = '' }) => (
  <div className={`bg-panel border border-line rounded-md ${className}`}>{children}</div>
);

export interface PanelHeaderProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

export const PanelHeader: React.FC<PanelHeaderProps> = ({
  title,
  subtitle,
  actions,
  className = '',
}) => (
  <div
    className={`px-3 py-2 border-b border-line flex items-center justify-between gap-2 shrink-0 ${className}`}
  >
    <div className="min-w-0">
      <div className="text-[13px] font-semibold text-fg truncate">{title}</div>
      {subtitle && <div className="text-[12px] text-fg-muted truncate">{subtitle}</div>}
    </div>
    {actions && <div className="flex items-center gap-1.5 shrink-0">{actions}</div>}
  </div>
);

export interface SectionProps {
  id?: string;
  title: string;
  summary?: React.ReactNode;
  status?: React.ReactNode;
  actions?: React.ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  children: React.ReactNode;
}

export const Section: React.FC<SectionProps> = ({
  id,
  title,
  summary,
  status,
  actions,
  defaultOpen = true,
  open: controlledOpen,
  onOpenChange,
  className = '',
  children,
}) => {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = controlledOpen !== undefined ? controlledOpen : internalOpen;

  const toggle = () => {
    const next = !isOpen;
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  return (
    <section
      id={id}
      className={`border border-line rounded-md bg-panel overflow-hidden ${className}`}
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-raised border-b border-line">
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={toggle}
          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
        >
          {isOpen ? (
            <ChevronDown className="w-4 h-4 text-fg-muted shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 text-fg-muted shrink-0" />
          )}
          <span className="text-[13px] font-semibold text-fg whitespace-nowrap">{title}</span>
          {status && <span className="inline-flex items-center shrink-0">{status}</span>}
          {!isOpen && summary && (
            <span className="text-[12px] text-fg-muted truncate ml-1">{summary}</span>
          )}
        </button>
        {actions && <div className="flex items-center gap-1.5 shrink-0">{actions}</div>}
      </div>
      {isOpen && <div className="p-3">{children}</div>}
    </section>
  );
};

export interface ToolbarProps {
  children: React.ReactNode;
  className?: string;
  ariaLabel?: string;
}

export const Toolbar: React.FC<ToolbarProps> = ({ children, className = '', ariaLabel }) => (
  <div
    role="toolbar"
    aria-label={ariaLabel}
    className={`flex flex-wrap items-center gap-2 px-3 py-2 border-b border-line bg-panel shrink-0 ${className}`}
  >
    {children}
  </div>
);

export interface SelectionBarProps {
  count: number;
  label?: string;
  onClear: () => void;
  children: React.ReactNode;
  className?: string;
}

export const SelectionBar: React.FC<SelectionBarProps> = ({
  count,
  label = 'selected',
  onClear,
  children,
  className = '',
}) => {
  if (count <= 0) return null;
  return (
    <div
      role="region"
      aria-label="Selection actions"
      className={`flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-accent-soft border-b border-accent/35 text-[12px] shrink-0 ${className}`}
    >
      <div className="flex items-center gap-2">
        <span className="font-semibold text-accent tabular-nums">
          {count} {label}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">{children}</div>
      </div>
      <button
        type="button"
        onClick={onClear}
        className="text-[12px] text-fg-muted hover:text-fg hover:underline cursor-pointer px-1.5 py-0.5"
      >
        Clear selection
      </button>
    </div>
  );
};

export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: React.ReactNode;
  count?: number;
  badge?: React.ReactNode;
}

export interface TabsProps<T extends string> {
  items: Array<TabItem<T>>;
  activeId: T;
  onChange: (id: T) => void;
  ariaLabel: string;
  className?: string;
}

export function Tabs<T extends string>({
  items,
  activeId,
  onChange,
  ariaLabel,
  className = '',
}: TabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`flex items-center gap-1 border-b border-line px-2 bg-panel shrink-0 overflow-x-auto ${className}`}
    >
      {items.map((item) => {
        const active = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className={`relative inline-flex items-center gap-1.5 px-2.5 py-2 text-[12px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              active ? 'text-fg' : 'text-fg-muted hover:text-fg'
            }`}
          >
            {item.icon && <span className="inline-flex shrink-0">{item.icon}</span>}
            <span>{item.label}</span>
            {item.count !== undefined && (
              <span className="text-[11px] font-mono tabular-nums text-fg-faint">
                ({item.count})
              </span>
            )}
            {item.badge}
            {active && (
              <span
                aria-hidden="true"
                className="absolute inset-x-1 bottom-0 h-[2px] bg-accent rounded-t"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
