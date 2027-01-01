import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { Button, Switch } from '@/design-system/primitives';
import { useDataLayer, useQuery } from '@/services';
import { AddAcpAgent } from './AddAcpAgent';
import {
  active,
  family,
  localTarget,
  matchesProvider,
  targetOf,
  type Installation,
} from './installations';
import { RuntimeMark } from './RuntimeMark';
import { RuntimeRow } from './RuntimeRow';
import { RuntimeTerminal, type SignInTerminal } from './terminal';

interface RuntimeListProps {
  labs?: boolean;
  provider?: Provider;
  hostId?: Installation['hostId'];
  /** The host does not answer now. What it said last stays on the screen. */
  away?: boolean;
  Terminal?: SignInTerminal;
}
function selectInstallations(
  data: Installation[] | undefined,
  hostId: Installation['hostId'],
  labs: boolean,
  provider?: Provider,
) {
  const rows: Installation[] =
    data?.filter(
      (item) =>
        item.hostId === hostId &&
        (labs || (provider ? matchesProvider(item, provider) : active(item))),
    ) ?? [];
  const acp = rows.filter((entry) => family(entry.kind) === 'acp');
  const flag = acp.find((entry) => entry.supported && entry.acpAgent?.trusted) ?? acp[0];
  const add = hostId === localTarget && (labs || acp.some(active)) && !provider;
  return { rows, flag, add };
}

function installationKey(entry: Installation) {
  return JSON.stringify([
    entry.hostId,
    entry.kind,
    entry.disclosureVersion,
    active(entry),
    entry.acpAgent?.reviewHash,
    entry.acpAgent?.trusted,
  ]);
}

export function RuntimeList({
  labs = false,
  provider,
  hostId = localTarget,
  away = false,
  Terminal = RuntimeTerminal,
}: RuntimeListProps) {
  const { t } = useTranslation('providers');
  const local = useDataLayer().target !== 'pwa';
  const [terminal, setTerminal] = useState<string>();
  const { data, status, refetch } = useQuery('runtimes.list', targetOf(hostId));
  const changed = () => void refetch();
  const { rows, flag, add } = selectInstallations(data, hostId, labs, provider);
  const onHost = hostId !== localTarget;
  if (!labs && !provider && !onHost && !rows.length && !terminal) return null;
  return (
    <>
      {status === 'loading' ? (
        <p role="status" className="text-sm text-fg-muted">
          {t('runtime.loading')}
        </p>
      ) : status !== 'ready' ? (
        <div role="alert" className="flex items-center gap-2 text-sm text-fg-secondary">
          {t(status === 'unavailable' ? 'common:coming_soon' : 'runtime.failure')}
          <Button variant="ghost" size="sm" onClick={changed}>
            {t('runtime.retry')}
          </Button>
        </div>
      ) : (
        <div className="divide-y divide-line">
          {!rows.length && (
            <p className="text-sm text-fg-muted">
              {t(onHost ? 'runtime.noneOnHost' : 'runtime.none')}
            </p>
          )}
          {rows.map((entry) => (
            <RuntimeRow
              key={installationKey(entry)}
              entry={entry}
              labs={labs}
              away={away}
              showFlag={family(entry.kind) !== 'acp' || entry === flag}
              onChanged={changed}
              onTerminal={Terminal ? setTerminal : undefined}
            />
          ))}
          {labs && !flag && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 text-sm">
              <RuntimeMark kind="acp:acp_none" />
              <div className="flex min-w-0 flex-1 basis-36 flex-col">
                <h4 className="font-medium">{t('runtime.name.acp')}</h4>
                <p className="text-xs text-fg-muted">{t('runtime.acpSetup')}</p>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-3">
                {local && add ? <AddAcpAgent onChanged={changed} /> : null}
                <Switch checked={false} disabled aria-label={t('runtime.name.acp')} />
              </div>
            </div>
          )}
          {local && add && !(labs && !flag) && (
            <div className="pt-3">
              <AddAcpAgent onChanged={changed} />
            </div>
          )}
        </div>
      )}
      {terminal && Terminal && (
        <Terminal
          terminalId={terminal}
          onClose={() => {
            setTerminal(undefined);
            changed();
          }}
        />
      )}
    </>
  );
}
