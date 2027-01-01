import { Minus } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import { BrandIcon } from '@/design-system/brands';
import { Mascot, kodaMascot } from '@/design-system/mascots';
import { Link, type SelectOption } from '@/design-system/primitives';
import { StateGlyph } from '../../components/StateGlyph';
import { useStateName } from '../../lib/use-state-name';
import { orderedStates, triggerGroups } from '../../lib/workflow';
import { useStates } from '../../store/use-team-workflow';
import { FlowPreview } from './FlowPreview';
import { NOTHING } from './RuleRow';
import { TriggerSection } from './TriggerSection';

/** The Automations tab: what moves a task by itself, from agents and from Git. */
export function AutomationsTab() {
  const { t } = useTranslation('tasks');
  const stateName = useStateName();
  const states = useStates();
  const options = useMemo<SelectOption[]>(
    () => [
      {
        value: NOTHING,
        label: t('workflow.automations.nothing'),
        // A neutral mark, so "Do nothing" lines up with the states and doesn't look indented.
        icon: <Minus strokeWidth={1.75} aria-hidden className="size-3.5 text-fg-muted" />,
      },
      ...orderedStates(states).map((state) => ({
        value: state.id,
        label: stateName(state),
        icon: <StateGlyph state={state} />,
      })),
    ],
    [states, stateName, t],
  );

  return (
    <div className="flex flex-col gap-10">
      <FlowPreview />
      {triggerGroups.map((group) =>
        group.source === 'agent' ? (
          <TriggerSection
            key={group.source}
            id={group.source}
            title={t('workflow.automations.agent.title')}
            hint={t('workflow.automations.agent.hint')}
            icon={<Mascot spec={kodaMascot} size={18} animated={false} />}
            triggers={group.triggers}
            options={options}
          />
        ) : (
          <TriggerSection
            key={group.source}
            id={group.source}
            title={t('workflow.automations.git.title')}
            hint={t('workflow.automations.git.hint')}
            icon={<BrandIcon brand="github" size={14} label={null} />}
            actions={
              <Link asChild variant="muted" className="text-xs">
                <RouterLink to="/integrations">{t('workflow.automations.git.manage')}</RouterLink>
              </Link>
            }
            triggers={group.triggers}
            options={options}
          />
        ),
      )}
    </div>
  );
}
