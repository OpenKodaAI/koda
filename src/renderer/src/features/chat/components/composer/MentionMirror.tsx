import { useLayoutEffect, useRef, type RefObject } from 'react';
import { AgentAvatar, type AvatarAgent } from '@/design-system/mascots';
import { cn } from '@/shared/lib/cn';
import type { ChatReference, MentionSegment } from '../model';
import { MENTION_AVATAR_PX } from '../mention/ChatMention';
import { ReferenceIcon } from '../mention/ReferenceIcon';

type MirrorTarget =
  (AvatarAgent & { id: string; name: string; reference?: undefined }) | ChatReference;

const overAt = 'absolute top-1/2 right-0.5 -translate-y-1/2';

export interface MentionMirrorProps {
  segments: MentionSegment<MirrorTarget>[];
  /** The textarea it mirrors: width and scroll follow it. */
  input: RefObject<HTMLTextAreaElement | null>;
  className?: string;
}

/**
 * Paints the composer's text behind a transparent textarea, drawing each `@Name` as a mention:
 * the `@` gives its room to the agent's tiny mascot, or to the logo of what else it names, and the
 * name takes the info colour (same weight, so nothing drifts). The picture sits 2px before the name, as in the transcript
 * (`ChatMention`), reaching into the space before the `@` rather than widening it. The text is
 * character-for-character the textarea's, so the caret, selection and wrapping line up; the
 * textarea stays the real (and only accessible) input.
 */
export function MentionMirror({ segments, input, className }: MentionMirrorProps) {
  const mirror = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const field = input.current;
    const box = mirror.current;
    if (!field || !box) return;
    const sync = () => {
      box.style.width = `${field.clientWidth}px`;
      box.style.height = `${field.clientHeight}px`;
      box.scrollTop = field.scrollTop;
    };
    sync();
    field.addEventListener('scroll', sync);
    const observer = new ResizeObserver(sync);
    observer.observe(field);
    return () => {
      field.removeEventListener('scroll', sync);
      observer.disconnect();
    };
  });

  const last = segments.at(-1);
  return (
    <div
      ref={mirror}
      aria-hidden
      className={cn(
        'pointer-events-none absolute top-0 left-0 overflow-hidden wrap-break-word whitespace-pre-wrap text-fg',
        className,
      )}
    >
      {segments.map((segment, index) =>
        segment.kind === 'mention' ? (
          <span key={index} className="text-info">
            <span className="relative">
              <span className="invisible">@</span>
              {segment.target.reference === undefined ? (
                <AgentAvatar
                  agent={segment.target}
                  size={MENTION_AVATAR_PX}
                  mood="idle"
                  animated={false}
                  showStatus={false}
                  label={null}
                  className={overAt}
                />
              ) : (
                <ReferenceIcon
                  reference={segment.target}
                  size={MENTION_AVATAR_PX}
                  className={overAt}
                />
              )}
            </span>
            {segment.text.slice(1)}
          </span>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
      {/* A trailing newline needs something after it to take up its line. */}
      {last?.kind === 'text' && last.text.endsWith('\n') ? '​' : null}
    </div>
  );
}
