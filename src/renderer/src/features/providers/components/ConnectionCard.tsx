import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  Field,
  Input,
  toast,
} from '@/design-system/primitives';
import {
  REVEAL_OFFERED,
  connectWithKey,
  errorCode,
  providerCommands,
  revealCredentialKey,
  uniqueLabel,
} from '@/services';
import { useDates } from '@/shared/preferences';
import { errorText, reportError, setBaseUrl } from '../lib/actions';
import { defaultBaseUrl } from '../lib/catalog';
import { ApiKeyField } from './ApiKeyField';
import { CredentialList } from './CredentialList';
import { AuthMethodControl, SubscriptionAccount, useAuthView } from './SubscriptionAccount';
import { TestCliConnection } from '../runtimes/ProbeLogin';
import { TestConnectionButton } from './TestConnectionButton';

export interface ConnectionCardProps {
  provider: Provider;
}

/**
 * The connection's sign-in method, its key (masked hint, reveal, replace), its credentials, base
 * URL and "Test connection" (L04 §9 item 5).
 */
export function ConnectionCard({ provider }: ConnectionCardProps) {
  const { t } = useTranslation('providers');
  const dates = useDates();
  const [editing, setEditing] = useState(false);
  const auth = useAuthView(provider);
  const error = provider.status === 'error';
  const current = provider.credentials.find((credential) => credential.isDefault);

  const onSave = async (key: string): Promise<boolean> => {
    try {
      const outcome = await connectWithKey({
        connectionId: provider.id,
        brand: provider.brand,
        key,
        label: uniqueLabel(
          t('connection.apiKey'),
          provider.credentials.map((credential) => credential.label),
        ),
        ...(provider.brand === 'custom' && provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
        ...(current?.kind === 'api-key' ? { replace: current.id } : {}),
      });
      if (!outcome.ok) {
        toast({ tone: 'danger', title: errorText(outcome.code, outcome.params) });
        return false;
      }
      setEditing(false);
      toast({ tone: 'success', title: t('toast.keySaved', { name: provider.name }) });
      return true;
    } catch (caught) {
      reportError(caught);
      return false;
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('connection.title')}</CardTitle>
        <AuthMethodControl provider={provider} />
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
        {error && current?.kind !== 'cli' && auth !== 'subscription' ? (
          <div className="flex items-start gap-2.5 rounded-lg border border-danger-line bg-danger-soft p-3">
            <TriangleAlert strokeWidth={1.75} className="mt-0.5 size-4 shrink-0 text-danger" />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-sm font-medium text-danger">
                {current ? t('connection.invalidKey') : t('choose_default_credential')}
              </span>
              {current ? (
                <span className="text-xs text-fg-secondary">
                  {t('connection.invalidKeyHint', { name: provider.name })}
                </span>
              ) : null}
            </div>
            {!editing && current ? (
              <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
                {t('connection.updateKey')}
              </Button>
            ) : null}
          </div>
        ) : null}

        {auth === 'subscription' ? (
          <SubscriptionAccount provider={provider} />
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-fg-secondary">
                {t('connection.apiKey')}
              </span>
              <ApiKeyField
                maskedKey={provider.maskedKey}
                editing={editing}
                onEditingChange={setEditing}
                onSave={onSave}
                invalid={error}
                {...(REVEAL_OFFERED && current?.kind === 'api-key'
                  ? { onReveal: () => reveal(current.id) }
                  : {})}
              />
            </div>
            <BaseUrlField provider={provider} />
          </>
        )}
        <CredentialList provider={provider} />
        {current?.kind === 'cli' ? (
          <TestCliConnection
            key={current.id + '-' + current.status}
            provider={provider}
            id={current.id}
          />
        ) : current ? (
          <TestConnectionButton
            resetKey={`${provider.maskedKey}-${current.id}`}
            run={() =>
              providerCommands.testConnection({ credentialId: current.id }).catch((caught) => {
                reportError(caught);
                return undefined;
              })
            }
          />
        ) : null}
        {current?.lastTestedAt ? (
          <p className="text-xs text-fg-muted">
            {t('connection.lastTested', { date: dates.dateTime(current.lastTestedAt) })}
          </p>
        ) : null}
      </CardBody>
    </Card>
  );
}

/** The base URL, saved when the field loses focus (`providers.updateConnection`). */
export function BaseUrlField({ provider, hint }: { provider: Provider; hint?: string }) {
  const { t } = useTranslation('providers');
  const [draft, setDraft] = useState(provider.baseUrl ?? '');
  const [error, setError] = useState<string | null>(null);
  const optional = provider.brand !== 'custom';
  return (
    <Field
      label={t('connection.baseUrl')}
      optional={optional && !hint && !error}
      optionalLabel={t('common:optional')}
      hint={hint}
      error={error === null ? undefined : t(error, { ns: 'errors' })}
    >
      <Input
        value={draft}
        placeholder={defaultBaseUrl(provider.brand)}
        spellCheck={false}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
        onBlur={() => {
          if (draft.trim() !== (provider.baseUrl ?? ''))
            void setBaseUrl(provider.id, draft).then(setError);
        }}
        className="font-mono text-xs"
      />
    </Field>
  );
}

/** `secrets.reveal` for a credential's key; a declined confirm is not an error to show. */
async function reveal(credentialId: string): Promise<string | undefined> {
  try {
    return await revealCredentialKey(credentialId);
  } catch (caught) {
    if (errorCode(caught) !== 'rpc.cancelled') reportError(caught);
    return undefined;
  }
}
