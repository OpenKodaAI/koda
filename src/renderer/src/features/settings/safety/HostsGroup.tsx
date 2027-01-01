import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { EgressHost } from './types';
import { Button } from '@/design-system/primitives';
import { useCommand, usePagedQuery } from '@/services';
import { SettingGroup } from '../components/SettingGroup';
import { useAgentRows } from '../lib/use-agent-rows';
import { useDialogTrigger } from '../lib/use-dialog-trigger';
import { AddHostDialog } from './AddHostDialog';
import { HostChips } from './HostChips';
import { GroupNotice } from './GroupNotice';

/** What can leave this computer comes first. */
const CLASSES: EgressHost['class'][] = ['write-capable', 'fetch-only'];

/** The hosts that commands may reach from inside the sandbox, with their class (L09 §5.11). */
export function HostsGroup() {
  const { t } = useTranslation('settings');
  const hosts = usePagedQuery('guardrails.egress', {});
  const agents = useAgentRows() ?? [];
  const remove = useCommand('guardrails.removeEgressHost');
  const [adding, setAdding] = useState({ open: false, turn: 0 });
  const addButton = useDialogTrigger(adding.open);

  const owner = (row: EgressHost) => {
    if (row.scope === 'global') return undefined;
    if (row.scope === 'repo') return t('safety.hosts.oneProject');
    return agents.find(({ id }) => id === row.scopeId)?.view.name ?? t('safety.unknownAgent');
  };
  const drop = (row: EgressHost) =>
    void remove.run({
      host: row.host,
      class: row.class,
      scope: row.scope,
      ...(row.scopeId ? { scopeId: row.scopeId } : {}),
    });

  return (
    <>
      <SettingGroup
        advanced
        id="egressHosts"
        description={t('safety.hosts.intro')}
        action={
          hosts.status === 'ready' ? (
            <Button
              ref={addButton}
              size="sm"
              variant="secondary"
              icon={<Plus strokeWidth={1.75} />}
              onClick={() => setAdding(({ turn }) => ({ open: true, turn: turn + 1 }))}
            >
              {t('safety.hosts.add')}
            </Button>
          ) : null
        }
      >
        <GroupNotice query={hosts}>
          {hosts.items.length === 0 ? (
            <p className="py-4 text-sm text-fg-muted">{t('safety.hosts.empty')}</p>
          ) : (
            <div
              role="group"
              aria-label={t('groups.egressHosts')}
              className="flex flex-col gap-4 py-3.5"
            >
              {CLASSES.map((kind) => (
                <HostChips
                  key={kind}
                  kind={kind}
                  rows={hosts.items.filter((row) => row.class === kind)}
                  owner={owner}
                  disabled={remove.state === 'pending'}
                  onRemove={drop}
                />
              ))}
            </div>
          )}
          {hosts.hasMore ? (
            <div className="py-3">
              <Button size="sm" variant="ghost" onClick={() => void hosts.fetchNext()}>
                {t('safety.more')}
              </Button>
            </div>
          ) : null}
        </GroupNotice>
      </SettingGroup>
      <AddHostDialog
        key={adding.turn}
        agents={agents}
        open={adding.open}
        onOpenChange={(open) => setAdding((now) => ({ ...now, open }))}
      />
    </>
  );
}
