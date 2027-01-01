import type { ReactNode } from 'react';
import type { WorkflowTrigger } from '@/domain';
import type { SelectOption } from '@/design-system/primitives';
import { RowCard } from '../components/RowCard';
import { SectionHeading } from '../components/SectionHeading';
import { RuleRow } from './RuleRow';

export interface TriggerSectionProps {
  id: string;
  title: string;
  hint: ReactNode;
  icon: ReactNode;
  actions?: ReactNode;
  triggers: WorkflowTrigger[];
  options: SelectOption[];
}

/** One source of triggers (agents, GitHub) as a card of rule rows. */
export function TriggerSection({
  id,
  title,
  hint,
  icon,
  actions,
  triggers,
  options,
}: TriggerSectionProps) {
  const headingId = `workflow-triggers-${id}`;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <SectionHeading id={headingId} title={title} hint={hint} icon={icon} actions={actions} />
      <RowCard aria-labelledby={headingId}>
        {triggers.map((trigger) => (
          <li key={trigger}>
            <RuleRow trigger={trigger} options={options} />
          </li>
        ))}
      </RowCard>
    </section>
  );
}
