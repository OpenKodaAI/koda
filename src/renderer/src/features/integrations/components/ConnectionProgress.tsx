import { useTranslation } from 'react-i18next';
import { Button, Field, Input, Timestamp, toast } from '@/design-system/primitives';
import { useCommand } from '@/services/data/hooks';
import { translateMessage } from '@/shared/i18n/translate-message';
import type { FlowEvent } from '../lib/flow';
import { httpsLink } from '../lib/connection';
import { McpAuthClient } from './mcp/McpAuthClient';
import { ConnectingStep } from './ConnectingStep';

interface Props {
  flowId: string;
  event?: FlowEvent;
  brand: string;
  name: string;
}
export function ConnectionProgress({ flowId, event, brand, name }: Props) {
  const { t } = useTranslation('integrations');
  const naming = useCommand('integrations.nameAccount');
  if (event?.state === 'needs-name')
    return (
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const values = new FormData(e.currentTarget);
          void naming.run({
            flowId,
            name: String(values.get('name')).trim(),
            handle: String(values.get('handle')).trim(),
          });
        }}
      >
        <Field label={t('core.name')}>
          <Input name="name" required maxLength={256} />
        </Field>
        <Field label={t('core.handle')}>
          <Input name="handle" maxLength={512} />
        </Field>
        {naming.error ? <p role="alert">{translateMessage(naming.error.messageRef)}</p> : null}
        <Button type="submit" variant="primary" loading={naming.state === 'pending'}>
          {t('common:actions.save')}
        </Button>
      </form>
    );
  if (event?.state === 'needs-client') return <McpAuthClient flowId={event.authFlowId} />;
  if (event?.state === 'awaiting-user' && event.deviceCode) {
    const { userCode, verificationUri, expiresAt } = event.deviceCode;
    const link = httpsLink(verificationUri);
    if (!link) return <p role="alert">{translateMessage({ key: 'net.blocked_scheme' })}</p>;
    return (
      <div className="flex flex-col gap-3 text-center" aria-live="polite">
        <code className="text-lg select-text">{userCode}</code>
        <span>
          {t('core.expires')} <Timestamp date={expiresAt} />
        </span>
        <Button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(userCode);
              toast({ title: t('core.copied') });
            } catch {
              toast({ title: t('core.copyFailed'), tone: 'danger' });
            }
          }}
        >
          {t('core.copy')}
        </Button>
        <Button asChild variant="primary">
          <a href={link.href} rel="noreferrer" target="_blank">
            {t('core.open', { host: link.host })}
          </a>
        </Button>
      </div>
    );
  }
  return (
    <ConnectingStep
      name={name}
      brand={brand}
      state={
        event?.state === 'awaiting-user' || event?.state === 'probing-identity'
          ? event.state
          : undefined
      }
    />
  );
}
