import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PermissionMode } from '@/domain';
import { runCommand, useDataLayer } from '@/services';
import { cn } from '@/shared/lib/cn';
import { usePreferences } from '@/shared/preferences';
import {
  Button,
  ConfirmDialog,
  formatKeys,
  SegmentedControl,
  Select,
  toast,
} from '@/design-system/primitives';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { SettingSwitch } from '../components/SettingSwitch';
import { useSettingsStore, type SettingsValues } from '../lib/settings-store';
import { useSave } from '../lib/use-save';
import { ExistingAgentsMode } from './ExistingAgentsMode';
import { LegacyReview } from './LegacyReview';

const LANDING: SettingsValues['landingPage'][] = ['last', 'inbox', 'chat', 'tasks', 'agents'];
const MODES: PermissionMode[] = ['ask', 'auto-edit', 'plan', 'full-access'];

export function GeneralSection() {
  const { t } = useTranslation('settings');
  const save = useSave();
  const [review, setReview] = useState(false);
  const device = useDataLayer().target === 'pwa';
  const s = useSettingsStore();
  const sendWith = usePreferences((p) => p.sendWith);

  // The OS folder dialog (`app.chooseFolder`, L26 §3), opened at the current folder; the chosen
  // path is then saved like any setting. Cancelling changes nothing; a refusal is toasted for us.
  const chooseWorkspace = async () => {
    const choice = await runCommand('app.chooseFolder', { purpose: 'workspace' }).catch(
      () => undefined,
    );
    if (!choice || !('path' in choice)) return;
    save.settings('workspaceFolder', { workspaceFolder: choice.path });
    toast({ title: t('toasts.folderChanged', { path: choice.path }) });
  };

  return (
    <>
      <LegacyReview />
      <ConfirmDialog
        open={review}
        tone="neutral"
        onOpenChange={setReview}
        title={t('providers:policy.defaultTitle')}
        description={t('providers:policy.defaultHint')}
        confirmLabel={t('providers:policy.use')}
        cancelLabel={t('providers:policy.keep', {
          mode: t('common:permission.' + s.permissionMode),
        })}
        closeLabel={t('common:actions.close')}
        onConfirm={() => {
          if (!device) save.settings('permissionMode', { permissionMode: 'full-access' });
        }}
      />
      <SettingGroup id="startup">
        <SettingRow id="launchAtLogin">
          <SettingSwitch
            rowId="launchAtLogin"
            checked={s.launchAtLogin}
            onCheckedChange={(launchAtLogin) => save.settings('launchAtLogin', { launchAtLogin })}
          />
        </SettingRow>
        <SettingRow id="keepAwake">
          <SettingSwitch
            rowId="keepAwake"
            checked={s.keepAwake}
            onCheckedChange={(keepAwake) => save.settings('keepAwake', { keepAwake })}
          />
        </SettingRow>
        <SettingRow id="landingPage">
          <Select<SettingsValues['landingPage']>
            variant="plain"
            value={s.landingPage}
            onValueChange={(landingPage) => save.settings('landingPage', { landingPage })}
            options={LANDING.map((value) => ({ value, label: t(`options.landing.${value}`) }))}
            aria-label={t('rows.landingPage.label')}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup id="conversations">
        <SettingRow id="sendWith">
          <SegmentedControl<'enter' | 'mod-enter'>
            value={sendWith}
            onValueChange={(value) => save.preferences('sendWith', { sendWith: value })}
            options={[
              { value: 'enter', label: formatKeys(['enter']).join('') },
              { value: 'mod-enter', label: formatKeys(['mod', 'enter']).join(' ') },
            ]}
            aria-label={t('rows.sendWith.label')}
          />
        </SettingRow>
        <SettingRow id="confirmClose">
          <SettingSwitch
            rowId="confirmClose"
            checked={s.confirmClose}
            onCheckedChange={(confirmClose) => save.settings('confirmClose', { confirmClose })}
          />
        </SettingRow>
        <SettingRow
          id="permissionMode"
          description={
            <p
              className={cn(
                'text-xs',
                s.permissionMode === 'full-access' ? 'text-warning' : 'text-fg-muted',
              )}
            >
              {t(`options.permission.${s.permissionMode}`)}
            </p>
          }
          below={device ? null : <ExistingAgentsMode mode={s.permissionMode} />}
        >
          <Select<PermissionMode>
            variant="plain"
            value={s.permissionMode}
            onValueChange={(permissionMode) => {
              if (permissionMode === 'full-access') {
                if (!device) setReview(true);
                return;
              }
              save.settings('permissionMode', { permissionMode });
            }}
            options={MODES.map((value) => ({
              disabled: device && value === 'full-access',
              value,
              label: t(`common:permission.${value}`),
              description: t(`options.permission.${value}`),
            }))}
            aria-label={t('rows.permissionMode.label')}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup id="workspace">
        <SettingRow
          id="workspaceFolder"
          detail={
            <span className="block truncate font-mono" title={s.workspaceFolder}>
              {s.workspaceFolder}
            </span>
          }
        >
          <Button
            size="sm"
            variant="secondary"
            icon={<FolderOpen strokeWidth={1.75} />}
            onClick={() => void chooseWorkspace()}
          >
            {t('actions.change')}
          </Button>
        </SettingRow>
      </SettingGroup>
    </>
  );
}
