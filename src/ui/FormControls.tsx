import React, { useState } from 'react';
import { Check, Copy, Minus, Plus } from 'lucide-react';

export interface FieldProps {
  label: string;
  htmlFor?: string;
  hint?: string;
  error?: string;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}

export const Field: React.FC<FieldProps> = ({
  label,
  htmlFor,
  hint,
  error,
  required,
  className = '',
  children,
}) => (
  <div className={`space-y-1 ${className}`}>
    <div className="flex items-center justify-between gap-2">
      <label htmlFor={htmlFor} className="text-[12px] font-medium text-fg-muted">
        {label}
        {required && <span className="text-danger ml-0.5">*</span>}
      </label>
      {hint && <span className="text-[11px] text-fg-faint">{hint}</span>}
    </div>
    {children}
    {error && <p className="text-[12px] text-danger">{error}</p>}
  </div>
);

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className = '', invalid = false, ...rest }, ref) => (
    <input
      ref={ref}
      aria-invalid={invalid || undefined}
      className={`w-full wb-control min-h-[28px] px-2.5 text-[13px] bg-inset text-fg placeholder:text-fg-faint border rounded focus:outline-none disabled:opacity-55 ${
        invalid ? 'border-danger focus:border-danger' : 'border-line focus:border-accent'
      } ${className}`}
      {...rest}
    />
  )
);
Input.displayName = 'Input';

export const Select = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(({ className = '', children, ...rest }, ref) => (
  <select
    ref={ref}
    className={`wb-control min-h-[28px] px-2 text-[13px] bg-inset text-fg border border-line rounded focus:border-accent focus:outline-none disabled:opacity-55 cursor-pointer ${className}`}
    {...rest}
  >
    {children}
  </select>
));
Select.displayName = 'Select';

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className = '', ...rest }, ref) => (
  <textarea
    ref={ref}
    className={`w-full px-2.5 py-2 text-[13px] bg-inset text-fg placeholder:text-fg-faint border border-line rounded focus:border-accent focus:outline-none disabled:opacity-55 ${className}`}
    {...rest}
  />
));
Textarea.displayName = 'Textarea';

export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label?: string;
}

export const Checkbox: React.FC<CheckboxProps> = ({ label, className = '', id, ...rest }) => (
  <label
    htmlFor={id}
    className={`inline-flex items-center gap-2 text-[13px] text-fg cursor-pointer select-none ${className}`}
  >
    <input
      id={id}
      type="checkbox"
      className="h-4 w-4 rounded border-line-strong bg-inset text-accent accent-accent cursor-pointer shrink-0"
      {...rest}
    />
    {label && <span className="truncate">{label}</span>}
  </label>
);

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
}

export const Switch: React.FC<SwitchProps> = ({
  checked,
  onChange,
  label,
  disabled = false,
  id,
  className = '',
}) => (
  <label
    htmlFor={id}
    className={`inline-flex items-center gap-2 text-[12px] text-fg-muted select-none ${
      disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
    } ${className}`}
  >
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:cursor-not-allowed ${
        checked ? 'bg-accent border-accent' : 'bg-inset border-line-strong'
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-block h-3.5 w-3.5 rounded-full bg-panel shadow-xs transition-transform ${
          checked ? 'translate-x-4.5' : 'translate-x-0.5'
        }`}
      />
    </button>
    {label && <span className="whitespace-nowrap">{label}</span>}
  </label>
);

export interface NumberStepperProps {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  label: string;
  className?: string;
}

export const NumberStepper: React.FC<NumberStepperProps> = ({
  value,
  onChange,
  min = 1,
  max = 100,
  step = 1,
  label,
  className = '',
}) => {
  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  return (
    <div
      className={`inline-flex items-center border border-line rounded bg-inset overflow-hidden ${className}`}
      aria-label={label}
    >
      <button
        type="button"
        aria-label={`Decrease ${label}`}
        disabled={value <= min}
        onClick={() => onChange(clamp(value - step))}
        className="h-7 w-7 inline-flex items-center justify-center text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
      >
        <Minus className="w-3 h-3" />
      </button>
      <span className="px-2 min-w-[2.25rem] text-center font-mono text-[12px] tabular-nums text-fg">
        {value}
      </span>
      <button
        type="button"
        aria-label={`Increase ${label}`}
        disabled={value >= max}
        onClick={() => onChange(clamp(value + step))}
        className="h-7 w-7 inline-flex items-center justify-center text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
      >
        <Plus className="w-3 h-3" />
      </button>
    </div>
  );
};

export interface CopyButtonProps {
  text: string;
  label?: string;
  size?: 'sm' | 'md';
  className?: string;
}

export const CopyButton: React.FC<CopyButtonProps> = ({
  text,
  label = 'Copy',
  size = 'sm',
  className = '',
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={copied ? 'Copied to clipboard' : label}
      title={copied ? 'Copied' : label}
      className={`inline-flex items-center gap-1 rounded border border-line bg-raised hover:bg-hover text-fg-muted hover:text-fg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
        size === 'sm' ? 'min-h-[26px] px-2 text-[11px]' : 'min-h-[30px] px-2.5 text-[12px]'
      } ${className}`}
    >
      {copied ? (
        <Check className="w-3 h-3 text-ok shrink-0" />
      ) : (
        <Copy className="w-3 h-3 shrink-0" />
      )}
      <span>{copied ? 'Copied' : label}</span>
    </button>
  );
};
