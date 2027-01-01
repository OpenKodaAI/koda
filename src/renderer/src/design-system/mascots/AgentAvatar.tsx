import type { AgentMood, ID, MascotSpec } from '@/domain';
import { useLiveMood } from '@/shared/agents';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { mascotPalette } from './color';
import { Mascot } from './Mascot';
import { mascotPixels, type MascotSize } from './sizes';

/** The parts of an agent an avatar needs. */
export interface AvatarAgent {
  /** With an id the avatar follows the agent's live state (`@/shared/agents`). */
  id?: ID;
  name: string;
  mascot: MascotSpec;
  /** Stored mood, shown while nothing live overrides it. */
  mood?: AgentMood;
}

export interface AgentAvatarProps {
  agent: AvatarAgent;
  /**
   * Force a mood instead of the agent's live one: a message's own state in a transcript, a run's
   * outcome, a picker that should stay calm. Leave it out to follow the agent live.
   */
  mood?: AgentMood;
  size?: MascotSize;
  /**
   * Show the small status mark for the agent's mood. Default true. Turn it off wherever the
   * avatar is an identity rather than a live view: pickers, menus, filters, future runs.
   */
  showStatus?: boolean;
  /** Animate the mascot itself. Default true. Off in pickers and long lists. */
  animated?: boolean;
  /**
   * A paused or unavailable agent: the mascot fades and the status mark is hidden. Dim the
   * avatar this way and keep the row's text at full opacity (`text-fg-muted`) for contrast.
   */
  dimmed?: boolean;
  /** Ring around the status mark, in the colour of the surface behind. */
  ringClassName?: string;
  /** Fill of the status mark, matching the surface behind. */
  surfaceClassName?: string;
  /** Accessible name; defaults to the agent's name. Pass `null` for decorative avatars. */
  label?: string | null;
  className?: string;
}

/** Busy moods pulse in the agent's colour; each mood moves in its own rhythm. */
const busy: Partial<Record<AgentMood, string>> = {
  thinking: 'km-dot-think',
  working: 'km-dot-work',
  speaking: 'km-dot-talk',
};

/** Moods that need a glance get one quiet dot. */
const single: Partial<Record<AgentMood, string>> = {
  waiting: 'bg-warning-mark',
  error: 'bg-danger-mark',
  success: 'bg-success-mark km-status-fade',
};

/** Below this the avatar has no room for a status mark that would not cover the face. */
export const STATUS_MIN = 24;
/** From this size the busy mark is a pill of three dots; below it, one dot. */
const PILL_MIN = 30;
/** Width of the surface ring around the mark. The mark is inset by it, so it never overflows. */
const RING = 2;

/** Pixel metrics of the status mark for an avatar of `px`. Exported for tests. */
export function statusMetrics(px: number) {
  const dot = Math.min(6, Math.max(3, Math.round(px * 0.09)));
  const flag = Math.min(12, Math.max(6, Math.round(px * 0.17)));
  return { dot, flag, gap: Math.max(1, Math.round(dot / 2.5)), inset: RING, pill: px >= PILL_MIN };
}

/**
 * An agent's mascot plus a small, quiet status mark in the bottom-right corner. The mark stays
 * inside the avatar's box at every size and sits below the eye line, so it never covers the face.
 */
export function AgentAvatar({
  agent,
  mood: moodOverride,
  size = 'md',
  showStatus = true,
  animated = true,
  dimmed = false,
  ringClassName = 'ring-canvas',
  surfaceClassName = 'bg-canvas',
  label,
  className,
}: AgentAvatarProps) {
  const reduced = useReducedMotion();
  const px = mascotPixels(size);
  const liveMood = useLiveMood(agent.id, agent.mood ?? 'idle');
  const mood = moodOverride ?? liveMood;
  const name = label === null ? undefined : (label ?? agent.name);
  const status = showStatus && !dimmed && px >= STATUS_MIN;
  const metrics = statusMetrics(px);
  const dots = status ? busy[mood] : undefined;
  const flag = status ? single[mood] : undefined;
  const color = mascotPalette(agent.mascot.hue).ring;
  const corner = { right: metrics.inset, bottom: metrics.inset };

  return (
    <span
      className={cn('relative inline-flex shrink-0', className)}
      style={{ width: px, height: px }}
      role={name ? 'img' : undefined}
      aria-label={name}
      aria-hidden={name ? undefined : true}
      data-dimmed={dimmed || undefined}
    >
      <Mascot
        spec={agent.mascot}
        mood={mood}
        size={px}
        animated={animated && !dimmed}
        extras={false}
        className={cn(
          dimmed ? 'opacity-50 saturate-50' : showStatus && mood === 'sleeping' && 'opacity-60',
        )}
      />
      {dots ? (
        <span
          className={cn(
            'absolute inline-flex items-center rounded-full ring-2',
            surfaceClassName,
            ringClassName,
          )}
          style={{
            ...corner,
            gap: metrics.gap,
            padding: metrics.pill
              ? `${Math.round(metrics.dot * 0.55)}px ${Math.round(metrics.dot * 0.7)}px`
              : 1,
          }}
          aria-hidden
        >
          {(metrics.pill ? [0, 1, 2] : [0]).map((i) => (
            <span
              key={i}
              className={cn('rounded-full', !reduced && (metrics.pill ? dots : 'km-dot-think'))}
              style={{
                width: metrics.pill ? metrics.dot : metrics.flag - 2,
                height: metrics.pill ? metrics.dot : metrics.flag - 2,
                background: color,
                // Negative delays: the rhythm is already under way when the mark appears.
                animationDelay: `${(i - 3) * (mood === 'speaking' ? 200 : 160)}ms`,
              }}
            />
          ))}
        </span>
      ) : null}
      {flag ? (
        <span
          className={cn('absolute rounded-full ring-2', ringClassName, flag)}
          style={{ ...corner, width: metrics.flag, height: metrics.flag }}
          aria-hidden
        />
      ) : null}
    </span>
  );
}
