import React from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'xs' | 'sm' | 'md';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: React.ReactNode;
  iconRight?: React.ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-accent text-accent-fg border-accent hover:bg-accent-hover disabled:bg-inset disabled:text-fg-faint disabled:border-line',
  secondary:
    'bg-raised text-fg border-line hover:bg-hover hover:border-line-strong disabled:opacity-50',
  ghost:
    'bg-transparent text-fg-muted border-transparent hover:bg-hover hover:text-fg disabled:opacity-50',
  danger:
    'bg-danger-bg text-danger border-danger/30 hover:bg-danger hover:text-accent-fg disabled:opacity-50',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'min-h-[24px] px-2 py-0.5 text-[11px] gap-1',
  sm: 'min-h-[28px] px-2.5 py-1 text-[12px] gap-1.5',
  md: 'min-h-[32px] px-3 py-1.5 text-[13px] gap-1.5',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'secondary',
      size = 'md',
      loading = false,
      icon,
      iconRight,
      disabled,
      className = '',
      type = 'button',
      children,
      ...rest
    },
    ref
  ) => {
    const isDisabled = Boolean(disabled || loading);
    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        className={`inline-flex items-center justify-center font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
        {...rest}
      >
        {loading ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
        ) : (
          icon && <span className="inline-flex shrink-0">{icon}</span>
        )}
        {children}
        {!loading && iconRight && <span className="inline-flex shrink-0">{iconRight}</span>}
      </button>
    );
  }
);
Button.displayName = 'Button';

export interface IconButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  label: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  active?: boolean;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  (
    {
      label,
      variant = 'ghost',
      size = 'sm',
      active = false,
      className = '',
      type = 'button',
      title,
      children,
      ...rest
    },
    ref
  ) => {
    const dim = size === 'sm' ? 'h-7 w-7 min-h-[28px] min-w-[28px]' : 'h-8 w-8 min-h-[32px] min-w-[32px]';
    const activeCls = active
      ? 'bg-accent-soft text-accent border-accent/40'
      : VARIANT_CLASSES[variant];
    return (
      <button
        ref={ref}
        type={type}
        aria-label={label}
        title={title ?? label}
        className={`inline-flex items-center justify-center rounded border transition-colors shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${dim} ${activeCls} ${className}`}
        {...rest}
      >
        {children}
      </button>
    );
  }
);
IconButton.displayName = 'IconButton';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  count?: number;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: Array<SegmentedOption<T>>;
  ariaLabel: string;
  size?: 'sm' | 'md';
  className?: string;
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  size = 'sm',
  className = '',
}: SegmentedControlProps<T>) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`inline-flex items-center p-0.5 bg-inset border border-line rounded shrink-0 ${className}`}
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(opt.value)}
            className={`inline-flex items-center justify-center gap-1.5 rounded font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              size === 'sm' ? 'min-h-[24px] px-2.5 py-0.5 text-[12px]' : 'min-h-[28px] px-3 py-1 text-[13px]'
            } ${
              selected
                ? 'bg-panel text-fg shadow-2xs border border-line'
                : 'text-fg-muted border border-transparent hover:text-fg'
            }`}
          >
            {opt.icon && <span className="inline-flex shrink-0">{opt.icon}</span>}
            <span>{opt.label}</span>
            {opt.count !== undefined && (
              <span className="text-[11px] font-mono tabular-nums text-fg-faint">{opt.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
