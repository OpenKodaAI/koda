import type { ToolCall } from '@/domain';
import { summarizeWork } from '../../../lib/work-summary';
import { useBlocksT } from '../use-blocks-t';
import { toolIcons } from './tool-icons';

export interface WorkResultProps {
  calls: readonly ToolCall[];
  /** Whether the tools are shown, and not only what came of them. */
  tools?: boolean;
}

/** What finished work did, at a glance: its tools with their counts, changed lines and failures. */
export function WorkResult({ calls, tools = true }: WorkResultProps) {
  const { t } = useBlocksT();
  const { kinds, added, removed, failed } = summarizeWork(calls);
  const steps = t('work.steps', { count: calls.length });
  return (
    <span className="flex min-w-0 items-center gap-2.5 tabular" title={steps}>
      <span className="sr-only">{steps}</span>
      <span aria-hidden className="flex min-w-0 items-center gap-2 overflow-hidden">
        {(tools ? kinds : []).map(({ kind, count }) => {
          const Icon = toolIcons[kind];
          return (
            <span key={kind} className="flex shrink-0 items-center gap-0.5">
              <Icon strokeWidth={1.75} className="size-3.5" />
              {count > 1 ? count : null}
            </span>
          );
        })}
      </span>
      {added || removed ? (
        <span className="flex shrink-0 gap-1.5 font-mono">
          {added ? <span className="text-success">+{added}</span> : null}
          {removed ? <span className="text-danger">−{removed}</span> : null}
        </span>
      ) : null}
      {failed > 0 ? (
        <span className="shrink-0 text-danger">{t('work.failed', { count: failed })}</span>
      ) : null}
    </span>
  );
}
