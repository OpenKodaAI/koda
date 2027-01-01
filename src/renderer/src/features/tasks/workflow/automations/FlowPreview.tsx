import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/primitives';
import { StateGlyph } from '../../components/StateGlyph';
import { useStateName } from '../../lib/use-state-name';
import { orderedStates } from '../../lib/workflow';
import { useRules, useStates } from '../../store/use-team-workflow';
import { triggersByState } from '../lib/flow';

/**
 * The whole workflow at a glance: every state in board order, and under each one the triggers
 * that move a task into it. Wraps onto more lines in narrow columns.
 */
export function FlowPreview() {
  const { t } = useTranslation('tasks');
  const stateName = useStateName();
  const states = useStates();
  const rules = useRules();
  const byState = triggersByState(rules);
  const ordered = orderedStates(states);

  return (
    <section
      aria-labelledby="workflow-flow"
      className="flex flex-col gap-3 rounded-lg border border-line bg-surface px-4 pt-3 pb-4"
    >
      <h2
        id="workflow-flow"
        className="flex items-center gap-1.5 text-xs font-medium text-fg-secondary"
      >
        {t('workflow.automations.previewTitle')}
        <InfoTip>{t('workflow.automations.intro')}</InfoTip>
      </h2>
      <ol aria-label={t('workflow.automations.previewLabel')} className="flex flex-wrap gap-y-4">
        {ordered.map((state, index) => {
          const triggers = byState[state.id] ?? [];
          return (
            <li key={state.id} className="flex items-start">
              {index > 0 ? (
                <ChevronRight
                  aria-hidden
                  strokeWidth={1.75}
                  className="mx-1.5 mt-0.5 size-3.5 shrink-0 text-fg-faint"
                />
              ) : null}
              <div className="flex w-28 flex-col gap-1">
                <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-fg">
                  <StateGlyph state={state} size={12} />
                  <span className="truncate">{stateName(state)}</span>
                </span>
                {triggers.length ? (
                  <ul className="flex flex-col gap-0.5 pl-4.5 text-2xs text-fg-muted">
                    {triggers.map((trigger) => (
                      <li key={trigger}>{t(`workflow.triggers.${trigger}.short`)}</li>
                    ))}
                  </ul>
                ) : (
                  <span className="sr-only">{t('workflow.automations.manual')}</span>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
