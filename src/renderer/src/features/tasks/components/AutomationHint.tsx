import { ArrowRight, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Task } from '@/domain';
import { nextAutomation } from '../lib/development';
import { useStateName } from '../lib/use-state-name';
import { useRules, useStates } from '../store/use-team-workflow';
import { StateGlyph } from './StateGlyph';

export interface AutomationHintProps {
  task: Task;
}

/** One slim line: what the workflow will do next ("When the PR is merged → Staging"). */
export function AutomationHint({ task }: AutomationHintProps) {
  const { t } = useTranslation('tasks');
  const nameOf = useStateName();
  const states = useStates();
  const rules = useRules();
  const next = nextAutomation(task, { states, rules });
  return (
    <p className="flex min-h-6 items-center gap-1.5 text-xs text-fg-muted">
      <Zap strokeWidth={1.75} className="size-3.5 shrink-0" aria-hidden />
      {next ? (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">
            {t('automation.when', { event: t(`trigger.${next.trigger}`) })}
          </span>
          <ArrowRight
            strokeWidth={1.75}
            className="size-3 shrink-0"
            aria-label={t('automation.movesTo')}
          />
          <StateGlyph state={next.state} size={12} />
          <span className="shrink-0 text-fg-secondary">{nameOf(next.state)}</span>
        </span>
      ) : (
        <span className="truncate">{t('automation.none')}</span>
      )}
      <Link
        to="/tasks/workflow"
        className="ml-auto shrink-0 rounded-xs text-fg-muted underline-offset-2 outline-none hover:text-fg hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      >
        {t('automation.edit')}
      </Link>
    </p>
  );
}
