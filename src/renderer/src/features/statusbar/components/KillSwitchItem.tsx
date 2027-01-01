import { OctagonPause, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConfirmDialog, PopoverClose, toast } from '@/design-system/primitives';
import { legacyEntityId, runCommand, useQuery, type StatusSnapshotEntity } from '@/services';
import type { Agent } from '@/domain';
import { PopoverSection } from './PopoverSection';
import { Hidden, StatusItem } from './StatusItem';

export interface KillSwitchItemProps {
  guardrails: StatusSnapshotEntity['guardrails'];
  agents: Agent[];
  measure?: boolean;
}

/**
 * The kill switch (L09 §5.19, L22 §9): one press parks every run and starts nothing new, with or
 * without the vault unlocked. Releasing asks first and lists the runs that stay paused, because
 * releasing resumes nothing by itself. The sandbox state is in the tooltip; hosts that have not yet
 * heard of the switch are named.
 */
export function KillSwitchItem({ guardrails, agents, measure }: KillSwitchItemProps) {
  const { t } = useTranslation('statusbar');
  const engaged = guardrails.killSwitch === 'engaged';
  const [confirm, setConfirm] = useState(false);
  const runs = useQuery('runs.listActive', {}, { enabled: engaged });
  const paused = (runs.data?.items ?? []).filter((run) => run.state === 'paused');
  const name = (id: string) => agents.find((agent) => agent.id === legacyEntityId(id))?.name ?? '';
  const sandbox = guardrails.sandbox
    ? t('killSwitch.sandbox', {
        status: t(`killSwitch.sandboxStatus.${guardrails.sandbox.status}`, {
          defaultValue: guardrails.sandbox.status,
        }),
      })
    : undefined;

  const engage = () =>
    void runCommand('guardrails.engageKillSwitch', {}).then(
      () => toast({ title: t('killSwitch.engaged'), tone: 'warning' }),
      () => undefined,
    );
  const release = () =>
    void runCommand('guardrails.releaseKillSwitch', { confirm: true }).then(
      () => toast({ title: t('killSwitch.released') }),
      () => undefined,
    );

  return (
    <>
      <StatusItem
        measure={measure}
        align="end"
        tone={engaged ? 'danger' : 'neutral'}
        {...(engaged ? {} : { iconLabel: t('killSwitch.label') })}
        description={sandbox}
        popover={
          <PopoverSection
            title={t('killSwitch.title')}
            className="flex flex-col gap-2"
            footer={
              engaged ? (
                <PopoverClose asChild>
                  <Button size="sm" variant="secondary" onClick={() => setConfirm(true)}>
                    {t('killSwitch.release')}
                  </Button>
                </PopoverClose>
              ) : (
                <PopoverClose asChild>
                  <Button size="sm" variant="danger" onClick={engage}>
                    {t('killSwitch.engage')}
                  </Button>
                </PopoverClose>
              )
            }
          >
            <p className="text-xs text-fg-secondary">
              {engaged ? t('killSwitch.engagedHint') : t('killSwitch.hint')}
            </p>
            {sandbox ? <p className="text-xs text-fg-muted">{sandbox}</p> : null}
            {guardrails.owedOnHosts.map((row) => (
              <p key={`${row.hostId}:${row.what}`} className="text-xs text-warning">
                {t(`killSwitch.owed.${row.what}`, { name: row.name, count: row.count })}
              </p>
            ))}
          </PopoverSection>
        }
      >
        {engaged ? (
          <>
            <ShieldAlert strokeWidth={1.75} />
            {measure ? null : <Hidden space="before">{t('killSwitch.on')}</Hidden>}
            <span>{t('killSwitch.on')}</span>
          </>
        ) : (
          <OctagonPause strokeWidth={1.75} />
        )}
      </StatusItem>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('killSwitch.releaseTitle')}
        description={
          paused.length > 0
            ? `${t('killSwitch.releaseBody')} ${paused
                .map((run) => name(run.agentId))
                .filter(Boolean)
                .join(', ')}.`
            : t('killSwitch.releaseBodyNone')
        }
        tone="neutral"
        confirmLabel={t('killSwitch.release')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={release}
      />
    </>
  );
}
