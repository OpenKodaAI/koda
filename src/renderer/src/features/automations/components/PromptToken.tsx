import type { Agent } from '@/domain';
import { AgentAvatar, AgentMention } from '@/design-system/mascots';
import { conceptIcons, ICON_STROKE } from '@/design-system/icons';
import { cn } from '@/shared/lib/cn';
import { SKILL_PREFIX, skillLabel, type PromptSegment } from '../lib/prompt-tokens';

export interface PromptTokenProps {
  segment: Exclude<PromptSegment, { kind: 'text' }>;
  /** The mentioned agent, for its avatar (agent tokens only). */
  agent?: Agent;
  /**
   * `text`: read-only views — `AgentMention` for agents, the skill icon then the slug for skills.
   * `field`: drawn behind the textarea, so it must keep the exact width of the typed text: the
   * avatar covers the `@`, the skill icon covers `@/`, and nothing changes weight or spacing.
   * Tokens never wrap (the field's text carries word joiners inside skill slugs to match).
   */
  variant: 'text' | 'field';
}

const SkillIcon = conceptIcons.skill;

const variableClass = 'rounded-xs bg-selected text-fg ring-2 ring-selected box-decoration-clone';
const inline = 'inline-flex items-baseline gap-1 align-baseline font-medium';
const cover = 'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2';

/** An agent mention, a skill or a variable inside the instructions. */
export function PromptToken({ segment, agent, variant }: PromptTokenProps) {
  if (segment.kind === 'variable') return <span className={variableClass}>{segment.text}</span>;
  if (variant === 'text' && segment.kind === 'agent' && agent)
    return <AgentMention agent={agent} />;

  const mark =
    segment.kind === 'agent' && agent ? (
      <AgentAvatar
        agent={agent}
        size={variant === 'field' ? 16 : 18}
        showStatus={false}
        animated={false}
        label={null}
        className={variant === 'field' ? cover : 'self-center'}
      />
    ) : (
      <SkillIcon
        strokeWidth={ICON_STROKE}
        aria-hidden
        className={cn('size-3.5 shrink-0', variant === 'field' ? cover : 'self-center')}
      />
    );
  const tone = segment.kind === 'agent' ? 'text-info' : 'text-ai';
  const body = segment.text.slice(1);

  if (variant === 'text') {
    return (
      <span className={cn(inline, 'whitespace-nowrap', tone)}>
        {mark}
        {segment.kind === 'agent' ? body : skillLabel(segment)}
      </span>
    );
  }
  // `@/` is two characters wide: room for the icon. An older `@skill:` keeps its prefix visible.
  const covered =
    segment.kind === 'skill' && body.startsWith(SKILL_PREFIX) ? `@${SKILL_PREFIX}` : '@';
  const rest = segment.text.slice(covered.length);
  const legacy = segment.kind === 'skill' && covered === '@' ? rest.indexOf(':') + 1 : 0;
  return (
    <span className={cn(tone, 'whitespace-nowrap')}>
      <span className="relative">
        <span className="text-transparent">{covered}</span>
        {mark}
      </span>
      {legacy > 0 ? <span className="opacity-60">{rest.slice(0, legacy)}</span> : null}
      {rest.slice(legacy)}
    </span>
  );
}
