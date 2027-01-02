import type { Approval, ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { Translate } from './agents';
import { toolTitle } from './tool-title';
import { proposedRuleText } from './rule-text';

/** What a question is about when the name of its tool does not say it (L19 §3.5, L23 §5.5, §5.9). */
export type ApprovalAbout = 'fill' | 'screen' | 'agents' | 'channel' | 'invite';

type Row = { labelKey: string; value: string };
const START = 'computer.desktop.start_';
const TEAM = 'approval.team.';
/** The first row of a question about the team says which of the three it is. */
const TEAM_ABOUT: Readonly<Record<string, ApprovalAbout>> = {
  [`${TEAM}agent`]: 'agents',
  [`${TEAM}channel`]: 'channel',
  [`${TEAM}invite`]: 'invite',
};

export function approvalAbout(rows: Row[], toolName?: string | null): ApprovalAbout | undefined {
  if (toolName === 'browser_fill_secret') return 'fill';
  if (rows.some((row) => row.labelKey === 'computer.fill.site')) return 'fill';
  if (rows.some((row) => row.labelKey.startsWith(START))) return 'screen';
  return TEAM_ABOUT[rows[0]?.labelKey ?? ''];
}

/** A row in the words of the person. One that is a whole sentence has no value beside it. */
export function detailRow({ labelKey, value }: Row, translate: Translate) {
  return {
    label: translate({ key: labelKey }) || labelKey,
    value: labelKey.startsWith(START) ? '' : value,
  };
}

/** What the pending-request card shows for one approval (L09 §5.8, L30 §5.3). */
export interface ApprovalCardView {
  id: Approval['id'];
  kind: Approval['kind'];
  skillId?: Approval['skillId'];
  toolName: string | null;
  target: string | null;
  about?: ApprovalAbout;
  /** Why it asks, one line per reason code (`guardrails.reason.*`). */
  reasons: string[];
  details: { label: string; value: string }[];
  options: ApprovalAnswer[];
  /** Always allow is shown only when offered (L09 §5.8; never for spend or tainted egress). */
  alwaysOffered: boolean;
  /** The rule that Always allow would save (L09 §5.7.1). Absent for a question of a host. */
  rule?: string;
  expiresAt: string | null;
  pending: boolean;
  answer: ApprovalAnswer | null;
  /** The host whose question it is. "Always allow" counts only for that run (L24b §5.18). */
  hostId?: Approval['hostId'];
}

/** `guardrails.reason.<code>` for a reason code (`flag_*` and `mode_*` included). */
export function reasonKey(code: string): string {
  return `guardrails.reason.${code}`;
}

export function toApprovalCard(approval: Approval, translate: Translate): ApprovalCardView {
  const about = approvalAbout(approval.details.rows, approval.toolName);
  return {
    id: approval.id,
    kind: approval.kind,
    ...(approval.kind === 'skill.write' && approval.state === 'pending' && approval.skillId
      ? { skillId: approval.skillId }
      : {}),
    toolName: approval.toolName && toolTitle(approval.toolName),
    target: approval.target,
    ...(about ? { about } : {}),
    reasons: approval.reasonCodes
      .map((code) => translate({ key: reasonKey(code) }))
      .filter((line) => line.length > 0),
    details: [
      ...approval.details.rows.map((row) => detailRow(row, translate)),
      ...(approval.details.warning === 'memory.pin_limit'
        ? [
            {
              label: translate({ key: 'approval.memory.result' }),
              value: translate({ key: 'approval.memory.pinLimit' }),
            },
          ]
        : []),
    ],
    options: approval.alwaysOffered
      ? approval.options
      : approval.options.filter((option) => option !== 'always-allow'),
    alwaysOffered: approval.alwaysOffered,
    ...(approval.alwaysOffered && approval.proposedRule && !approval.hostId
      ? { rule: proposedRuleText(approval.proposedRule, translate) }
      : {}),
    expiresAt: approval.expiresAt,
    pending: approval.state === 'pending',
    answer: approval.answer,
    ...(approval.hostId ? { hostId: approval.hostId } : {}),
  };
}
