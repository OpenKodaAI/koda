import { Rocket, Send, Trash2, Wallet, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AgentPermissions } from '@/domain';
import { Button, Switch } from '@/design-system/primitives';
import { RuntimeGuarantee, usePermissionGate } from '@/features/providers';
import { PermissionScale } from '../common/PermissionScale';
import { BrowserProfileSelect } from './BrowserProfileSelect';
import { ExternalAccess } from './ExternalAccess';
import { permissionSwitches } from '../lib/permissions';
import { useDraft } from '../store/draft-context';
import { SectionFrame } from './SectionFrame';
import { SettingRow } from './SettingRow';

const switchIcons: Record<(typeof permissionSwitches)[number], LucideIcon> = {
  canSendMessages: Send,
  canSpendMoney: Wallet,
  canDeleteFiles: Trash2,
  canPublish: Rocket,
};

export function PermissionsSection({
  onCloseAudience,
}: {
  onCloseAudience?: (() => void) | undefined;
}) {
  const { t } = useTranslation('agents');
  const agent = useDraft((state) => state.draft);
  const { permissions } = agent;
  const saved = useDraft((state) => state.original);
  const update = useDraft((state) => state.update);
  const dirty = saved.modelId !== agent.modelId || saved.credentialId !== agent.credentialId;
  const patch = (next: Partial<AgentPermissions>) =>
    update((current) => ({ ...current, permissions: { ...current.permissions, ...next } }));
  const gate = usePermissionGate(
    { agentId: agent.coreId },
    permissions.mode,
    (mode) => patch({ mode }),
    dirty,
  );

  return (
    <SectionFrame
      section="permissions"
      actions={
        <>
          {gate.needsReview && (
            <Button variant="secondary" size="sm" onClick={() => gate.choose('full-access')}>
              {t('providers:policy.title')}
            </Button>
          )}
          <RuntimeGuarantee policy={gate.policy} />
        </>
      }
    >
      {gate.dialog}
      <PermissionScale
        value={permissions.mode}
        onValueChange={gate.choose}
        reasonOf={gate.reason}
      />

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('permissions.sensitive')}</h3>
        <div className="@container rounded-lg border border-line bg-surface">
          <div className="grid divide-y divide-line @md:grid-cols-2 @md:gap-px @md:divide-y-0 @md:overflow-hidden @md:rounded-lg @md:bg-line">
            {permissionSwitches.map((key) => {
              const Icon = switchIcons[key];
              return (
                <SettingRow
                  key={key}
                  className="@md:bg-surface"
                  icon={<Icon strokeWidth={1.75} />}
                  title={t(`permissions.switches.${key}.label`)}
                  info={t(`permissions.switches.${key}.description`)}
                  control={
                    <Switch
                      checked={permissions[key]}
                      onCheckedChange={(value) => patch({ [key]: value })}
                      aria-label={t(`permissions.switches.${key}.label`)}
                    />
                  }
                />
              );
            })}
          </div>
        </div>
        <p className="text-xs text-fg-muted">
          {t(
            gate.policy.view?.runtime === 'native'
              ? 'permissions.stillAsks'
              : 'permissions.cliLimits',
          )}
        </p>
      </div>

      <BrowserProfileSelect
        value={agent.browserProfile}
        onChange={(browserProfile) => update((current) => ({ ...current, browserProfile }))}
      />

      <ExternalAccess
        onCloseAudience={onCloseAudience}
        policy={gate.policy}
        agent={agent}
        dirty={dirty}
        patch={(next) => update((current) => ({ ...current, ...next }))}
      />
    </SectionFrame>
  );
}
