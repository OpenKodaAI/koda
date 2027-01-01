import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, ConfirmDialog, Timestamp } from '@/design-system/primitives';
import { useHosts } from '@/features/hosts';
import { useCommand, useDataLayer, useQuery } from '@/services';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { useAgentRows } from '../lib/use-agent-rows';
import { GroupNotice } from './GroupNotice';

/**
 * Stops every agent at once, from any device. Only this computer releases, and that starts nothing
 * again (L09 §5.16). A host can have its own switch on while this one is off: the same release ends
 * it there too (L24b §5.26).
 */
export function KillSwitchGroup() {
  const { t } = useTranslation('settings');
  const state = useQuery('guardrails.state', {});
  const engage = useCommand('guardrails.engageKillSwitch');
  const release = useCommand('guardrails.releaseKillSwitch');
  const agents = useAgentRows() ?? [];
  const local = useDataLayer().target !== 'pwa';
  const [asking, setAsking] = useState(false);
  const on = state.data?.killSwitch.engaged === true;
  const { hosts } = useHosts();
  const stopped = (hosts ?? []).filter(({ killSwitchOn }) => killSwitchOn);
  const hostNames = stopped.map(({ name }) => name).join(', ');
  const runs = useQuery('runs.listActive', {}, { enabled: on || stopped.length > 0 });
  const names = [
    ...new Set(
      (runs.data?.items ?? [])
        .filter((run) => run.state === 'paused')
        .map((run) => agents.find(({ id }) => id === run.agentId)?.view.name)
        .filter((name) => name !== undefined),
    ),
  ];
  const since = state.data?.killSwitch.engagedAt;

  return (
    <SettingGroup untitled id="killSwitch" tone={on || stopped.length ? 'danger' : 'default'}>
      <GroupNotice query={state}>
        <SettingRow
          id="killSwitch"
          below={
            on || stopped.length ? (
              <div className="flex flex-col gap-1 text-xs text-fg-muted">
                {on ? (
                  <p className="flex items-center gap-2">
                    <Badge size="sm" dot tone="danger">
                      {t('safety.kill.on')}
                    </Badge>
                    {since ? <Timestamp date={since} /> : null}
                  </p>
                ) : null}
                {stopped.length ? <p>{t('safety.kill.onHosts', { names: hostNames })}</p> : null}
              </div>
            ) : null
          }
        >
          {on || stopped.length ? (
            <Button size="sm" variant="secondary" disabled={!local} onClick={() => setAsking(true)}>
              {t(on ? 'safety.kill.release' : 'safety.kill.releaseHosts')}
            </Button>
          ) : null}
          {on ? null : (
            <Button
              size="sm"
              variant="danger"
              loading={engage.state === 'pending'}
              onClick={() => void engage.run({})}
            >
              {t('safety.kill.engage')}
            </Button>
          )}
        </SettingRow>
      </GroupNotice>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        tone="neutral"
        title={t('safety.kill.askTitle')}
        description={
          names.length
            ? t('safety.kill.askPaused', { names: names.join(', ') })
            : t('safety.kill.askNone')
        }
        confirmLabel={t('safety.kill.release')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={async () => {
          await release.run({ confirm: true });
        }}
      />
    </SettingGroup>
  );
}
