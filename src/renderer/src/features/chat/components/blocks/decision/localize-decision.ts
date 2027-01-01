import type { MessageBlock, MessageRef } from '@/domain';
import { approvalAbout, detailRow } from '@/services';

type DecisionBlock = Extract<MessageBlock, { type: 'decision' }>;
type Translate = (key: string, params?: Record<string, unknown>) => string;

/** The ways an approval closes without an answer (`resolvedOptionId` of the projected block). */
const CLOSED = new Set([
  'expired',
  'cancelled',
  'superseded',
  'run_stopped',
  'kill_switch',
  'agent_deleted',
  'core_restart',
]);

/**
 * A decision block the Core projected into the transcript carries message keys, never prose
 * (`pending.approval.<kind>`, `pending.option.<answer>`, detail `labelKey`s). Translates them for
 * the transcript; the tool name comes from the block's own `tool` detail row. Any other block, and
 * a block already in prose, comes back as it is.
 */
export function localizeDecision(
  block: DecisionBlock,
  t: Translate,
  translate: (ref: MessageRef) => string,
): DecisionBlock {
  if (block.id.startsWith('eli_'))
    return {
      ...block,
      title: translate({ key: block.title }),
      options: block.options.map((option) => ({
        ...option,
        label: translate({ key: option.label }),
      })),
    };
  if (!block.id.startsWith('apr_') || !block.title.startsWith('pending.approval.')) return block;
  const tool = block.details?.find((row) => row.label === 'guardrails.detail.tool')?.value ?? '';
  const rows = (block.details ?? []).map(({ label, value }) => ({ labelKey: label, value }));
  const about = approvalAbout(rows, tool);
  const options = block.options.map((option) =>
    option.label.startsWith('pending.option.') ? { ...option, label: t(option.label) } : option,
  );
  const closed = block.resolvedOptionId;
  if (closed !== undefined && CLOSED.has(closed) && !options.some((o) => o.id === closed)) {
    options.push({ id: closed, label: t(`pending.resolution.${closed}`) });
  }
  return {
    ...block,
    title: t(about ? `pending.approval.${about}` : block.title, { tool }),
    ...(block.details
      ? {
          details: block.details.map((row) =>
            row.label.includes('.')
              ? detailRow({ labelKey: row.label, value: row.value }, translate)
              : row,
          ),
        }
      : {}),
    options,
  };
}
