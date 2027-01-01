import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button } from '@/design-system/primitives';
import { useHostName } from '@/features/hosts';
import { runCommand, useDataLayer, useQuery } from '@/services';
import { family, localTarget, signedIn } from './installations';
import { useCliOnHost } from './use-cli-on-host';
import { RuntimeTerminal, type SignInTerminal } from './terminal';
import { useRuntimeAction } from './use-runtime-action';

interface HostCliNoteProps {
  agentId: `agt_${string}`;
  /** Where the work goes. Nothing is shown for this computer. */
  hostId: string;
  /** The user goes to Settings from here. */
  onLeave?: () => void;
  Terminal?: SignInTerminal;
}

/** Next to "Run on": can the CLI of this agent work on that host (L24b §9, L05 §9)? */
export function HostCliNote(props: HostCliNoteProps) {
  return props.hostId === localTarget ? null : <OnHost {...props} />;
}

function OnHost({ agentId, hostId, onLeave, Terminal = RuntimeTerminal }: HostCliNoteProps) {
  const { t } = useTranslation('providers');
  const navigate = useNavigate();
  const host = useHostName()(hostId);
  const local = useDataLayer().target !== 'pwa';
  const [terminal, setTerminal] = useState<string>();
  const { run, pending, failure } = useRuntimeAction();
  const { cli, limit, refetch } = useCliOnHost(agentId, hostId as `hst_${string}`);
  const { data: caps } = useQuery(
    'runtimes.capabilities',
    { agentId, hostId: hostId as `hst_${string}` },
    { enabled: limit !== undefined && !!cli && signedIn(cli).length > 0 },
  );
  if (!cli) return null;

  const name = t('runtime.name.' + family(cli.kind));
  const ready = signedIn(cli).length > 0;
  const [login] = cli.credentials;
  const there = cli.installed && cli.supported;
  const state = !there ? 'missing' : !ready ? 'signIn' : (limit ?? 'ready');
  const allModes = !caps || caps.permissionModes.includes('ask');
  return (
    <div role="status" className="flex flex-col items-start gap-1 text-xs text-fg-muted">
      <p>{t(`runtime.onHost.${state}`, { name, host })}</p>
      {ready && !allModes ? (
        <p>
          {t('runtime.onHost.modes', {
            modes: caps.permissionModes.map((mode) => t('common:permission.' + mode)).join(', '),
          })}
        </p>
      ) : null}
      {failure ? (
        <p role="alert" className="text-danger">
          {failure}
        </p>
      ) : null}
      {local && there && !ready && login && Terminal ? (
        <Button
          size="sm"
          variant="secondary"
          loading={pending}
          onClick={() =>
            void run(
              () => runCommand('runtimes.signIn', { credentialId: login.id }),
              ({ terminalId }) => setTerminal(terminalId),
            )
          }
        >
          {t('runtime.onHost.open', { host })}
        </Button>
      ) : local && !ready ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            onLeave?.();
            void navigate('/settings/hosts');
          }}
        >
          {t('runtime.onHost.settings')}
        </Button>
      ) : null}
      {terminal && Terminal ? (
        <Terminal
          terminalId={terminal}
          onClose={() => {
            setTerminal(undefined);
            refetch();
          }}
        />
      ) : null}
    </div>
  );
}
