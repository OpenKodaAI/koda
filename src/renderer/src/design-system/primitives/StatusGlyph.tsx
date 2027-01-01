import { cn } from '@/shared/lib/cn';

export type AgentStatus = 'working' | 'needs-you' | 'done' | 'failed' | 'idle' | 'queued';

export interface StatusGlyphProps {
  status: AgentStatus;
  /** Pixel size of the square. */
  size?: number;
  /** Accessible label (translated status name); decorative when omitted. */
  label?: string;
  className?: string;
}

/** Shape + color icon for a task or agent state, readable without color. */
export function StatusGlyph({ status, size = 14, label, className }: StatusGlyphProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-status={status}
      className={cn('shrink-0', status === 'working' && 'animate-spin', className)}
    >
      <Shape status={status} />
    </svg>
  );
}

function Shape({ status }: { status: AgentStatus }) {
  switch (status) {
    case 'working':
      return (
        <>
          <circle cx="8" cy="8" r="6" strokeWidth="1.75" className="stroke-warning-line" />
          <path
            d="M8 2a6 6 0 0 1 6 6"
            strokeWidth="1.75"
            strokeLinecap="round"
            className="stroke-warning-mark"
          />
        </>
      );
    case 'needs-you':
      return (
        <>
          <circle
            cx="8"
            cy="8"
            r="6.25"
            strokeWidth="1.5"
            className="fill-warning-soft stroke-warning-mark"
          />
          <path
            d="M6.4 6.4a1.65 1.65 0 0 1 3.2.55c0 1.1-1.6 1.4-1.6 2.3"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="stroke-warning-mark"
          />
          <circle cx="8" cy="11.3" r="0.85" className="fill-warning-mark" />
        </>
      );
    case 'done':
      return (
        <>
          <circle cx="8" cy="8" r="7" className="fill-success-mark" />
          <path
            d="M5.2 8.2l1.9 1.9 3.7-3.9"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="stroke-canvas"
          />
        </>
      );
    case 'failed':
      return (
        <>
          <circle cx="8" cy="8" r="7" className="fill-danger-mark" />
          <path
            d="M5.9 5.9l4.2 4.2m0-4.2l-4.2 4.2"
            strokeWidth="1.6"
            strokeLinecap="round"
            className="stroke-canvas"
          />
        </>
      );
    case 'idle':
      return <circle cx="8" cy="8" r="3" className="fill-fg-faint" />;
    case 'queued':
      return (
        <circle
          cx="8"
          cy="8"
          r="6"
          strokeWidth="1.5"
          strokeDasharray="2.4 2.3"
          strokeLinecap="round"
          className="stroke-fg-muted"
        />
      );
  }
}
