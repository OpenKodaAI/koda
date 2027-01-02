import type { ToolCall } from '@/domain';
import type { Translate } from './agents';
import { toolTitle } from './tool-title';

type ToolCallRow = Omit<ToolCall, 'label'> & { label: string; labelKey?: string };

const CODE = /^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/;

/**
 * Tool rows and activity lines (L08 §9.2–§9.3, L30 §5.3): the Core sends message keys; the
 * renderer shows them translated. A row without a key keeps the label it came with.
 */
export function toolCallView(row: ToolCallRow, translate: Translate): ToolCall {
  if (!row.labelKey) return row;
  const label = translate({ key: row.labelKey, params: { tool: toolTitle(row.label) } });
  // The output of a failed row is the code of its error, or what the tool of a CLI said.
  const code = row.status === 'failed' && CODE.test(row.output ?? '') ? row.output : undefined;
  const reason = code ? translate({ key: code }) : '';
  return { ...row, label: label || row.label, ...(reason ? { output: reason } : {}) };
}

/** An activity reference (`tool.activity.*`, `agent.activity.*`) as one line, or null. */
export function activityLine(
  ref: { key: string; params?: Record<string, string | number> } | null | undefined,
  translate: Translate,
): string | null {
  if (!ref) return null;
  const tool = ref.params?.['tool'];
  const shown =
    typeof tool === 'string' ? { ...ref, params: { ...ref.params, tool: toolTitle(tool) } } : ref;
  return translate(shown) || null;
}
