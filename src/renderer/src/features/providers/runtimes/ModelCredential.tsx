import { useTranslation } from 'react-i18next';
import type { Model, Provider } from '@/domain';
import { Select, Field } from '@/design-system/primitives';
import { useQuery, type AgentView } from '@/services';
import { modelRuntime } from '@/shared/models';
import {
  localTarget,
  matchesProvider,
  protocol,
  signedIn,
  type Installation,
} from './installations';

interface Props {
  model: Model;
  provider: Provider;
  value: AgentView['credentialId'];
  onChange: (id: NonNullable<AgentView['credentialId']> | null) => void;
}

export function modelAccounts(
  model: Model,
  provider: Provider,
  installations: readonly Installation[],
) {
  if (
    model.providerId !== provider.id ||
    !provider.enabled ||
    provider.status !== 'connected' ||
    !model.enabled ||
    !model.available
  )
    return [];
  const runtime = modelRuntime(model);
  const native =
    runtime === 'native' || (!runtime && provider.credentials.every((c) => c.kind !== 'cli'));
  const cli = installations
    .filter(
      (row) =>
        row.hostId === localTarget &&
        matchesProvider(row, provider) &&
        protocol(row.kind) === runtime,
    )
    .flatMap(signedIn);
  return provider.credentials.filter(
    (c) =>
      c.status === 'ok' &&
      c.connectionId === provider.id &&
      (c.kind === 'cli' ? cli.some((login) => login.id === c.id) : native),
  );
}

export function ModelCredential({ model, provider, value, onChange }: Props) {
  const { t } = useTranslation('agents');
  const { data, status, refetching } = useQuery('runtimes.list', {});
  const accounts = modelAccounts(
    model,
    provider,
    status === 'ready' && !refetching ? (data ?? []) : [],
  );
  const options = accounts.map((c) => ({ value: c.id, label: c.label, disabled: false }));
  if (value && !options.some((o) => o.value === value))
    options.push({ value, label: t('model.unavailable'), disabled: true });
  // With one account there is nothing to choose: the provider's default is that account.
  if (!value && options.length < 2) return null;
  return (
    <Field label={t('model.credential')}>
      <Select
        value={value ?? 'default'}
        options={[{ value: 'default', label: t('model.automatic') }, ...options]}
        onValueChange={(id) => {
          if (id === 'default') onChange(null);
          else if (accounts.some((account) => account.id === id))
            onChange(id as NonNullable<AgentView['credentialId']>);
        }}
      />
    </Field>
  );
}
