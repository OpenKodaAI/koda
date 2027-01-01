import { AtSign, CircleCheck, CircleX, GitPullRequest, Hand, Info, Workflow } from 'lucide-react';
import type { InboxKind } from '../lib/inbox-view';
import { cn } from '@/shared/lib/cn';

const glyphs: Record<InboxKind, { icon: typeof Hand; tone: string }> = {
  decision: { icon: Hand, tone: 'text-warning' },
  finished: { icon: CircleCheck, tone: 'text-success' },
  failed: { icon: CircleX, tone: 'text-danger' },
  mention: { icon: AtSign, tone: 'text-fg-muted' },
  automation: { icon: Workflow, tone: 'text-fg-muted' },
  review: { icon: GitPullRequest, tone: 'text-fg-muted' },
  notice: { icon: Info, tone: 'text-fg-muted' },
};

export interface KindGlyphProps {
  kind: InboxKind;
  size?: 'sm' | 'md';
  /** Accessible name; decorative when omitted. */
  label?: string;
  className?: string;
}

/**
 * The item kind as a bare icon. Only states that matter are coloured (amber decision, green
 * finished, red failed); mentions, reviews, automations and notices stay neutral.
 */
export function KindGlyph({ kind, size = 'md', label, className }: KindGlyphProps) {
  const { icon: Icon, tone } = glyphs[kind];
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        'inline-flex shrink-0 items-center justify-center',
        size === 'md' ? 'size-7 rounded-md bg-hover' : 'size-3.5',
        tone,
        className,
      )}
    >
      <Icon strokeWidth={1.75} className={size === 'md' ? 'size-4' : 'size-3.5'} />
    </span>
  );
}
