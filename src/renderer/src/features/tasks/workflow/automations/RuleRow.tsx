import { ArrowRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowTrigger } from '@/domain';
import { InfoTip, Select, type SelectOption } from '@/design-system/primitives';
import type { TaskView } from '@/services';
import { cn } from '@/shared/lib/cn';
import { useRules } from '../../store/use-team-workflow';
import { changeWorkflow } from '../../store/workflow-commands';
import { SavedHint } from '../components/SavedHint';
import { TriggerGlyph } from './TriggerGlyph';

export const NOTHING = '__nothing';

export interface RuleRowProps {
  trigger: WorkflowTrigger;
  options: SelectOption[];
}

/** "When this happens" on the left, "move the task to" on the right; saves on change. */
export function RuleRow({ trigger, options }: RuleRowProps) {
  const { t } = useTranslation('tasks');
  const stateId = useRules().find((rule) => rule.trigger === trigger)?.stateId ?? null;
  // The user's choice until the Core answered it.
  const [picked, setPicked] = useState<string>();
  const [saved, setSaved] = useState(false);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const name = t(`workflow.triggers.${trigger}.name`);
  const current = options.some((option) => option.value === stateId) ? stateId! : NOTHING;

  const choose = async (next: string) => {
    setPicked(next);
    const done = await changeWorkflow('workflow.setRule', {
      trigger,
      stateId: next === NOTHING ? null : (next as TaskView['stateId']),
    });
    setPicked(undefined);
    if (!done) return;
    setSaved(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSaved(false), 1600);
  };

  return (
    <div data-tip-host className="group/tip flex min-h-12 items-center gap-3 py-1 max-sm:flex-wrap">
      <TriggerGlyph trigger={trigger} />
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-base text-fg max-sm:min-w-48">
        {name}
        <InfoTip>{t(`workflow.triggers.${trigger}.hint`)}</InfoTip>
      </span>
      <SavedHint visible={saved} />
      <ArrowRight
        aria-hidden
        strokeWidth={1.75}
        className={cn(
          'size-3.5 shrink-0 text-fg-muted max-sm:hidden',
          current === NOTHING && 'invisible',
        )}
      />
      <Select
        value={picked ?? current}
        disabled={picked !== undefined}
        onValueChange={(next) => void choose(next)}
        options={options}
        aria-label={t('workflow.automations.ruleLabel', { trigger: name })}
        variant="plain"
        className="w-44 shrink-0 max-sm:ml-7"
      />
    </div>
  );
}
