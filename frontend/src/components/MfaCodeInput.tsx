/**
 * MfaCodeInput — 6-digit TOTP input with auto-focus and paste support.
 * The input is constrained to 6 digits; on each keystroke it
 * auto-advances; on full entry it calls `onComplete(code)`.
 */
import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';

export function MfaCodeInput({
  value,
  onChange,
  onComplete,
  autoFocus = true,
  disabled = false,
}: {
  value: string;
  onChange: (v: string) => void;
  onComplete: (v: string) => void;
  autoFocus?: boolean;
  disabled?: boolean;
}) {
  const refs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    if (autoFocus && refs.current[0]) refs.current[0]?.focus();
  }, [autoFocus]);

  const setDigit = (idx: number, ch: string) => {
    const next = (value.padEnd(6, ' ').split('') as string[]).map((c) => (c === ' ' ? '' : c));
    next[idx] = ch.replace(/\D/g, '').slice(0, 1);
    const v = next.join('').slice(0, 6);
    onChange(v);
    if (v.length === 6) onComplete(v);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (text.length === 6) {
      e.preventDefault();
      onChange(text);
      onComplete(text);
    }
  };

  return (
    <div className="flex justify-center gap-2">
      {Array.from({ length: 6 }).map((_, i) => (
        <input
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={1}
          autoComplete="one-time-code"
          value={value[i] ?? ''}
          disabled={disabled}
          onChange={(e) => {
            setDigit(i, e.target.value);
            if (e.target.value && refs.current[i + 1]) refs.current[i + 1]?.focus();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' && !value[i] && refs.current[i - 1]) {
              refs.current[i - 1]?.focus();
            }
          }}
          onPaste={handlePaste}
          className={cn(
            'h-12 w-10 rounded-md border border-border bg-background text-center text-xl font-semibold shadow-sm',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            'disabled:opacity-50',
          )}
        />
      ))}
    </div>
  );
}
