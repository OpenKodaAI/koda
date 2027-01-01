import { createContext, use, useId, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { InfoTip } from './InfoTip';

interface FieldContextValue {
  id: string;
  describedBy: string | undefined;
  invalid: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

/** Lets controls inside a `Field` pick up its id, description and error state. */
export function useField(): FieldContextValue | null {
  return use(FieldContext);
}

export interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  /** Background that few people need: behind a mark after the label. */
  info?: ReactNode;
  /** Replaces the hint and marks the control invalid. */
  error?: ReactNode;
  optional?: boolean;
  /** Text of the optional tag; pass the translated word. */
  optionalLabel?: string;
  /** Id of the control; generated when omitted (primitives inside pick it up). */
  htmlFor?: string;
  className?: string;
  children: ReactNode;
}

/** Form field: label above the control, hint or error below. */
export function Field({
  label,
  hint,
  info,
  error,
  optional = false,
  optionalLabel = 'Optional',
  htmlFor,
  className,
  children,
}: FieldProps) {
  const generated = useId();
  const id = htmlFor ?? generated;
  const messageId = `${id}-message`;
  const message = error ?? hint;

  return (
    <FieldContext
      value={{ id, describedBy: message ? messageId : undefined, invalid: Boolean(error) }}
    >
      <div data-tip-host className={cn('group/tip flex flex-col gap-1.5', className)}>
        <div className="flex items-baseline justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            <label htmlFor={id} className="text-xs text-fg-muted">
              {label}
            </label>
            <InfoTip>{info}</InfoTip>
          </span>
          {optional ? <span className="text-xs text-fg-muted">{optionalLabel}</span> : null}
        </div>
        {children}
        {message ? (
          <p
            id={messageId}
            className={cn('text-xs', error ? 'text-danger' : 'text-fg-muted')}
            role={error ? 'alert' : undefined}
          >
            {message}
          </p>
        ) : null}
      </div>
    </FieldContext>
  );
}
