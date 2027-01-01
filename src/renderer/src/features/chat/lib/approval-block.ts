import type { MessageBlock } from '@/domain';
import type { PendingApproval } from './pending';

type DecisionBlock = Extract<MessageBlock, { type: 'decision' }>;
type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * The decision an approval stands for, in the person's language: the title names the tool, the
 * options are the approval's (Always allow only when offered). Built for the pending card and for
 * an approval whose transcript block is not there yet (L09 §5.8).
 */
export function approvalBlock(
  card: PendingApproval,
  t: Translate,
  hostName: (id: string) => string,
): DecisionBlock {
  // What the approval is about comes first in the line under the title: the host of a network
  // request, the target of a tool call. The pending card is compact and shows the detail rows only
  // of a question that has an `about`. The rows of another host are its own words: they never take
  // the place of a line of this computer, whatever they say (R5449).
  const inRows = card.about !== undefined && !card.hostId;
  const target =
    card.target && !inRows
      ? t(card.kind === 'egress' ? 'pending.target.egress' : 'pending.target.default', {
          target: card.target,
        })
      : undefined;
  const lines = [
    ...(card.hostId ? [t('pending.onHost', { host: hostName(card.hostId) })] : []),
    ...(target ? [target] : []),
    ...card.reasons,
  ];
  return {
    type: 'decision',
    id: card.id,
    expiresAt: card.expiresAt,
    title: t(`pending.approval.${card.about ?? card.kind}`, { tool: card.toolName ?? '' }),
    ...(lines.length > 0 ? { description: lines.join(' ') } : {}),
    details: card.details,
    options: card.options.map((answer) => ({
      id: answer,
      label:
        answer === 'always-allow' && card.hostId
          ? t('pending.option.always-allow-host', { host: hostName(card.hostId) })
          : t(`pending.option.${answer}`),
      ...(answer === 'always-allow' && card.rule ? { description: card.rule } : {}),
      ...(answer === 'deny' || answer === 'stop' ? { tone: 'danger' as const } : {}),
      ...(answer === 'allow-once' || answer === 'continue' || answer === 'happened'
        ? { recommended: true }
        : {}),
    })),
  };
}
