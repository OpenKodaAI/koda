import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHostName } from '@/features/hosts';
import { ConfirmDialog } from '@/design-system/primitives';
import { runCommand, useDataLayer } from '@/services';
import { AcpReview } from './AcpReview';
import {
  active,
  detected,
  family,
  needsReview,
  protocol,
  targetOf,
  usable,
  type Installation,
} from './installations';
import { LoginForm } from './LoginForm';
import { LoginRow } from './LoginRow';
import { RuntimeDisclosure } from './RuntimeDisclosure';
import { RuntimeStatus } from './RuntimeStatus';
import { RuntimeTools } from './RuntimeTools';
import { useRuntimeAction } from './use-runtime-action';

interface RuntimeRowProps {
  entry: Installation;
  labs: boolean;
  away?: boolean;
  onChanged: () => void;
  onTerminal?: (id: string) => void;
  showFlag?: boolean;
}
export function RuntimeRow({
  entry,
  labs,
  away = false,
  onChanged,
  onTerminal,
  showFlag = true,
}: RuntimeRowProps) {
  const { t } = useTranslation('providers');
  const layer = useDataLayer();
  const action = useRuntimeAction();
  const { pending, failure, run } = action;
  const [dialog, setDialog] = useState<'disclose' | 'revoke' | 'add' | 'trust'>();
  const close = () => setDialog(undefined);
  const name = entry.acpAgent?.name ?? t('runtime.name.' + family(entry.kind));
  const enabled = active(entry);
  const kind = entry.kind;
  const host = targetOf(entry.hostId);
  const nameOf = useHostName();
  const local = layer.target !== 'pwa';
  const flag = labs && showFlag;
  const review = entry.acpAgent;
  const needsTrust = needsReview(entry);
  const setFlag = (on: boolean) => {
    if (on) {
      setDialog('disclose');
      return;
    }
    void run(() => runCommand('runtimes.setFlag', { kind, enabled: false }), onChanged);
  };
  const revoke = () =>
    run(
      () => runCommand('runtimes.revokeFullAccess', { runtime: protocol(kind), ...host }),
      onChanged,
    );

  return (
    <section aria-label={name} className="flex flex-col gap-2 py-3 text-sm">
      <RuntimeStatus
        entry={entry}
        name={name}
        labs={labs}
        showFlag={flag}
        hint={!labs && !enabled && !local}
        disabled={!local || pending}
        onChange={setFlag}
      >
        {local && (
          <RuntimeTools
            entry={entry}
            action={action}
            away={away}
            onChanged={onChanged}
            onTerminal={onTerminal}
            onOpen={setDialog}
            offered={!labs && !enabled && !away && detected(entry) && !host.hostId}
            revocable={flag || (enabled && !!host.hostId)}
          />
        )}
      </RuntimeStatus>
      {failure && (
        <p role="alert" className="text-xs text-danger">
          {failure}
        </p>
      )}
      {entry.credentials
        .filter((c) => c.hostId === entry.hostId)
        .map((login) => (
          <LoginRow
            key={login.id + '-' + login.status}
            entry={entry}
            login={login}
            local={local}
            away={away}
            onTerminal={onTerminal}
            onChanged={onChanged}
          />
        ))}
      {dialog === 'disclose' && detected(entry) && !enabled && (
        <RuntimeDisclosure entry={entry} name={name} onClose={close} onChanged={onChanged} />
      )}
      {dialog === 'trust' && review && needsTrust && (
        <AcpReview agent={review} onClose={close} onChanged={onChanged} />
      )}
      {dialog === 'add' && usable(entry) && (
        <LoginForm entry={entry} onClose={close} onChanged={onChanged} />
      )}
      <ConfirmDialog
        open={dialog === 'revoke'}
        onOpenChange={close}
        onConfirm={revoke}
        title={t('runtime.revokeTitle', { name: t('runtime.name.' + protocol(kind)) })}
        description={t('runtime.revokeHint', {
          target: host.hostId ? nameOf(host.hostId) : t('runtime.local'),
        })}
        confirmLabel={t('runtime.revoke')}
        cancelLabel={t('common:actions.cancel')}
        closeLabel={t('common:actions.close')}
      />
    </section>
  );
}
