import { X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ProbeLogin, useLoginProbe } from './ProbeLogin';
import { Button, ConfirmDialog, IconButton } from '@/design-system/primitives';
import { errorCode, errorParams, providerCommands, runCommand } from '@/services';
import { usable, type Installation, type RuntimeLogin } from './installations';
import { useRuntimeAction } from './use-runtime-action';

interface LoginRowProps {
  entry: Installation;
  login: RuntimeLogin;
  local: boolean;
  away: boolean;
  onTerminal?: (id: string) => void;
  onChanged: () => void;
}
export function LoginRow({ entry, login, local, away, onTerminal, onChanged }: LoginRowProps) {
  const { t } = useTranslation('providers');
  const [remove, setRemove] = useState(false);
  const [pins, setPins] = useState<string>();
  const { pending, failure, run } = useRuntimeAction();
  const credential = { credentialId: login.id };
  const probe = useLoginProbe(login, onChanged);
  const disabled = !usable(entry) || pending || away;

  const removeLogin = (force = false) =>
    run(
      async () => {
        try {
          await providerCommands.removeCredential(login.id, force);
          return { removed: true as const };
        } catch (error) {
          const agents = errorParams(error)?.agents;
          if (
            force ||
            errorCode(error) !== 'provider.in_use' ||
            typeof agents !== 'string' ||
            !agents.trim()
          )
            throw error;
          return { removed: false as const, agents };
        }
      },
      (result) => {
        if (result.removed) onChanged();
        else setPins(result.agents);
      },
    );
  return (
    <div className="flex flex-col gap-1.5 pl-8">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 truncate font-medium">{login.label}</span>
        <span className="text-xs text-fg-muted">{t('runtime.state.' + login.status)}</span>
        {login.isolated !== undefined && (
          <span className="text-xs text-fg-muted">
            {t(login.isolated ? 'runtime.isolated' : 'runtime.system')}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {entry.loginAvailable !== false && local && (
            <Button
              size="sm"
              variant={login.status === 'ok' ? 'ghost' : 'secondary'}
              disabled={disabled || probe.pending || !onTerminal || entry.loginAvailable !== true}
              onClick={() =>
                void run(
                  () => runCommand('runtimes.signIn', credential),
                  (r) => {
                    probe.clear();
                    onTerminal?.(r.terminalId);
                  },
                )
              }
            >
              {t('runtime.signIn')}
            </Button>
          )}
          <ProbeLogin action={probe} disabled={disabled} label={t('runtime.probe')} />
          {local && (
            <IconButton
              size="sm"
              label={t('runtime.remove')}
              disabled={pending || probe.pending}
              onClick={() => setRemove(true)}
            >
              <X strokeWidth={1.75} />
            </IconButton>
          )}
        </div>
      </div>
      {login.sameAccountAsSystem && (
        <p className="text-xs text-warning">{t('runtime.duplicate')}</p>
      )}
      {failure && (
        <p role="alert" className="text-xs text-danger">
          {failure}
        </p>
      )}
      <ConfirmDialog
        open={remove}
        onOpenChange={setRemove}
        title={t('runtime.removeTitle', { name: login.label })}
        description={t(
          login.isolated === undefined
            ? 'runtime.removeUnknown'
            : login.isolated
              ? 'runtime.removeIsolated'
              : 'runtime.removeHint',
        )}
        closeLabel={t('common:actions.close')}
        cancelLabel={t('common:actions.cancel')}
        confirmLabel={t('runtime.remove')}
        onConfirm={() => removeLogin()}
      />
      <ConfirmDialog
        open={!!pins}
        onOpenChange={() => setPins(undefined)}
        title={t('runtime.removeTitle', { name: login.label })}
        description={t('runtime.usedBy', { agents: pins })}
        confirmLabel={t('runtime.unpin')}
        cancelLabel={t('common:actions.cancel')}
        closeLabel={t('common:actions.close')}
        onConfirm={() => removeLogin(true)}
      />
    </div>
  );
}
