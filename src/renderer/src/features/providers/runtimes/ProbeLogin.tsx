import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { Button } from '@/design-system/primitives';
import { runCommand, type OutputOf } from '@/services';
import type { RuntimeLogin } from './installations';
import { useProviderLogins } from './use-provider-logins';
import { useRuntimeAction } from './use-runtime-action';

export function TestCliConnection({ provider, id }: { provider: Provider; id: string }) {
  const { t } = useTranslation('providers');
  const { logins, refetch } = useProviderLogins(provider);
  const login = logins.find((c) => c.id === id);
  const action = useLoginProbe(login, () => void refetch());
  return <ProbeLogin label={t('connection.test')} action={action} disabled={!login} />;
}

export function useLoginProbe(login: RuntimeLogin | undefined, onChanged: () => void) {
  const { pending, failure, run } = useRuntimeAction();
  const [probe, setProbe] = useState<OutputOf<'runtimes.probe'>['value']>();
  const check = () => {
    if (!login) return;
    setProbe(undefined);
    void run(
      () => runCommand('runtimes.probe', { credentialId: login.id }),
      (result) => {
        setProbe(result);
        onChanged();
      },
    );
  };
  return { pending, failure, probe, check, clear: () => setProbe(undefined) };
}

interface ProbeProps {
  label: string;
  action: ReturnType<typeof useLoginProbe>;
  disabled: boolean;
}
export function ProbeLogin({ action, disabled, label }: ProbeProps) {
  const { t } = useTranslation('providers');
  const { pending, failure, probe, check } = action;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="ghost" disabled={disabled} loading={pending} onClick={check}>
        {label}
      </Button>
      {failure && (
        <p role="alert" className="text-xs text-danger">
          {failure}
        </p>
      )}
      {!disabled && probe && (
        <p role="status" className="text-xs text-fg-secondary">
          {probe.signedIn
            ? [probe.account, probe.plan, t('runtime.models', { count: probe.models })]
                .filter(Boolean)
                .join(' · ')
            : t('runtime.state.signed-out')}
        </p>
      )}
    </div>
  );
}
