import { useTranslation } from 'react-i18next';
import { Button, EmptyState } from '@/design-system/primitives';
import { Mascot } from '@/design-system/mascots';
import type { AgentView } from '@/services';
import { templateIds, type TemplateId } from '../lib/templates';

export interface AutomationsEmptyProps {
  lead?: AgentView | undefined;
  onTemplate: (id: TemplateId) => void;
}

/** Sleeping mascot, one line, and template chips to start from. */
export function AutomationsEmpty({ lead, onTemplate }: AutomationsEmptyProps) {
  const { t } = useTranslation('automations');
  return (
    <EmptyState
      icon={lead ? <Mascot spec={lead.mascot} mood="sleeping" size="xl" /> : undefined}
      title={t('empty.title')}
      description={t('empty.hint')}
      action={
        <div className="flex max-w-md flex-wrap justify-center gap-1.5">
          {templateIds.map((id) => (
            <Button
              key={id}
              size="sm"
              variant={id === 'blank' ? 'ghost' : 'secondary'}
              onClick={() => onTemplate(id)}
            >
              {t(`templates.${id}.name`)}
            </Button>
          ))}
        </div>
      }
    />
  );
}
