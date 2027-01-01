import { runCommand, type CoreAutomation } from '@/services';
import { SecretField } from './SecretField';

export interface WebhookSecretProps {
  automationId: CoreAutomation['id'];
  /** Id of the field, for its label. */
  id: string;
}

/** The signing secret of an automation's own webhook. */
export function WebhookSecret({ automationId, id }: WebhookSecretProps) {
  const ask = async (path: 'automations.revealWebhookSecret' | 'automations.rotateWebhookSecret') =>
    (await runCommand(path, { id: automationId })).secret;
  return (
    <SecretField
      id={id}
      reveal={() => ask('automations.revealWebhookSecret')}
      rotate={() => ask('automations.rotateWebhookSecret')}
    />
  );
}
