import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { AgentTemplate } from '@/domain';
import { toast } from '@/design-system/primitives';
import type { FormLike } from '@/services';
import { saveTemplate } from '../store/templates-store';

/**
 * Saves a template (`agents.saveTemplate`) and confirms with a toast that opens the Templates tab.
 * Resolves undefined when the Core refused it (the data layer already said why).
 */
export function useSaveTemplate(): (
  source: { agentId: string } | { form: FormLike },
  name: string,
) => Promise<AgentTemplate | undefined> {
  const { t } = useTranslation('agents');
  const navigate = useNavigate();
  return async (source, name) => {
    const template = await saveTemplate(source, name).catch(() => undefined);
    if (!template) return undefined;
    toast({
      tone: 'success',
      title: t('templates.savedToast', { name: template.name }),
      action: {
        label: t('templates.viewTemplates'),
        onClick: () => void navigate('/agents?tab=templates'),
      },
    });
    return template;
  };
}
