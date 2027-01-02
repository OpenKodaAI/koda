import {
  useCallback,
  useLayoutEffect,
  useRef,
  type ChangeEvent,
  type Ref,
  type TextareaHTMLAttributes,
} from 'react';
import { cn } from '@/shared/lib/cn';
import { useField } from './Field';
import { controlFrame } from './Input';

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  /**
   * `filled` (default): a box of its own. `plain`: only the text, for a box that is the field
   * already (the composer, a comment). That box shows the focus.
   */
  variant?: 'filled' | 'plain';
  /** Grow with the content between `minRows` and `maxRows`. On by default. */
  autoGrow?: boolean;
  /** Height floor in rows (default 3). */
  minRows?: number;
  /** Past this many rows the textarea scrolls (default 12 while auto-growing). */
  maxRows?: number;
  invalid?: boolean;
  ref?: Ref<HTMLTextAreaElement>;
}

const variants = {
  filled: 'rounded-md px-3 py-2 text-sm',
  plain: 'w-full bg-transparent text-sm text-fg outline-none',
} as const;

/** Multi-line text input that can grow with its content. */
export function Textarea({
  variant = 'filled',
  autoGrow = true,
  minRows = 3,
  maxRows = autoGrow ? 12 : undefined,
  invalid,
  className,
  id,
  onChange,
  ref,
  'aria-describedby': describedBy,
  ...props
}: TextareaProps) {
  const field = useField();
  const isInvalid = invalid ?? field?.invalid ?? false;
  const inner = useRef<HTMLTextAreaElement | null>(null);

  const setRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      inner.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  const resize = useCallback(() => {
    const el = inner.current;
    if (!el || !autoGrow) return;
    const style = getComputedStyle(el);
    const line = parseFloat(style.lineHeight) || 20;
    const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    const chrome = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + border;
    const min = line * minRows + chrome;
    const max = maxRows ? line * maxRows + chrome : Number.POSITIVE_INFINITY;
    el.style.height = 'auto';
    const content = el.scrollHeight + border;
    el.style.height = `${Math.min(Math.max(content, min), max)}px`;
    el.style.overflowY = content > max ? 'auto' : 'hidden';
  }, [autoGrow, minRows, maxRows]);

  useLayoutEffect(resize, [resize, props.value]);

  return (
    <textarea
      ref={setRef}
      id={id ?? field?.id}
      rows={minRows}
      aria-invalid={isInvalid || undefined}
      aria-describedby={describedBy ?? field?.describedBy}
      onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
        onChange?.(event);
        resize();
      }}
      className={cn(
        variant === 'filled' && controlFrame({ invalid: isInvalid, focus: 'self' }),
        variants[variant],
        'block placeholder:text-fg-muted disabled:pointer-events-none disabled:opacity-40',
        autoGrow ? 'resize-none' : 'resize-y',
        className,
      )}
      {...props}
    />
  );
}
