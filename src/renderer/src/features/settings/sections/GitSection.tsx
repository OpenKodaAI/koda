import { useCommand, useDataLayer } from '@/services';
import { FolderOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, Input, Select } from '@/design-system/primitives';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { SettingSwitch } from '../components/SettingSwitch';
import { ProfilesGroup } from '../profiles/ProfilesGroup';
import { useSettingsStore, type SettingsValues } from '../lib/settings-store';
import { useSave } from '../lib/use-save';

const CLEANUP = ['off', '1d', '7d', '30d'] as const;
const FETCH: SettingsValues['autoFetch'][] = ['off', '5m', '15m', '60m'];

export function GitSection() {
  const { t } = useTranslation('settings');
  const save = useSave();
  const s = useSettingsStore();
  const local = useDataLayer().target !== 'pwa';
  const picker = useCommand('app.chooseFolder');
  const choose = async (key: 'worktreePath' | 'projectsFolder') => {
    const result = await picker.run({ purpose: key === 'worktreePath' ? 'worktrees' : 'projects' });
    if (result && 'path' in result) save.settings(key, { [key]: result.path });
  };

  return (
    <>
      <ProfilesGroup />

      <SettingGroup id="commits">
        <SettingRow id="branchPrefix" htmlFor="setting-branch-prefix">
          <Input
            id="setting-branch-prefix"
            className="font-mono"
            containerClassName="w-44"
            value={s.branchPrefix}
            onChange={(e) => save.settings('branchPrefix', { branchPrefix: e.target.value })}
            spellCheck={false}
          />
        </SettingRow>
        <SettingRow id="coAuthor">
          <SettingSwitch
            rowId="coAuthor"
            checked={s.coAuthor}
            onCheckedChange={(coAuthor) => save.settings('coAuthor', { coAuthor })}
          />
        </SettingRow>
        <SettingRow id="draftPrs">
          <SettingSwitch
            rowId="draftPrs"
            checked={s.draftPrs}
            onCheckedChange={(draftPrs) => save.settings('draftPrs', { draftPrs })}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup advanced id="folders">
        {local &&
          (['projectsFolder', 'worktreePath'] as const).map((key) => (
            <SettingRow key={key} id={key} htmlFor={`setting-${key}`}>
              <div className="flex items-center gap-1">
                <Input
                  id={`setting-${key}`}
                  key={s[key]}
                  className="font-mono text-xs"
                  containerClassName="w-72 max-w-full"
                  defaultValue={s[key]}
                  disabled={!s.loaded}
                  onBlur={(e) => {
                    const value = e.currentTarget.value.trim();
                    if (value && value !== s[key]) save.settings(key, { [key]: value });
                    else e.currentTarget.value = s[key];
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                  }}
                  spellCheck={false}
                />
                <Button
                  size="sm"
                  icon={<FolderOpen strokeWidth={1.75} />}
                  disabled={!s.loaded || picker.state === 'pending'}
                  onClick={() => void choose(key)}
                >
                  {t('gitOptions.choose')}
                </Button>
              </div>
            </SettingRow>
          ))}
        {local && (
          <SettingRow id="autoCleanupWorktrees">
            <Select<SettingsValues['autoCleanupWorktrees']>
              variant="plain"
              value={s.autoCleanupWorktrees}
              disabled={!s.loaded}
              onValueChange={(autoCleanupWorktrees) =>
                save.settings('autoCleanupWorktrees', { autoCleanupWorktrees })
              }
              options={CLEANUP.map((value) => ({ value, label: t(`gitOptions.${value}`) }))}
              aria-label={t('rows.autoCleanupWorktrees.label')}
            />
          </SettingRow>
        )}
        <SettingRow id="autoFetch">
          <Select<SettingsValues['autoFetch']>
            variant="plain"
            value={s.autoFetch}
            onValueChange={(autoFetch) => save.settings('autoFetch', { autoFetch })}
            options={FETCH.map((value) => ({ value, label: t(`options.fetch.${value}`) }))}
            aria-label={t('rows.autoFetch.label')}
          />
        </SettingRow>
        <SettingRow id="terminalScrollback" htmlFor="setting-scrollback">
          <Input
            id="setting-scrollback"
            type="number"
            key={s.terminalScrollback}
            min={1000}
            max={100000}
            step={1}
            disabled={!s.loaded}
            containerClassName="w-44"
            trailing={<span className="text-xs text-fg-muted">{t('units.lines')}</span>}
            defaultValue={s.terminalScrollback}
            onBlur={(e) => {
              if (e.currentTarget.value && e.currentTarget.checkValidity())
                save.settings('terminalScrollback', {
                  terminalScrollback: e.currentTarget.valueAsNumber,
                });
              else e.currentTarget.value = String(s.terminalScrollback);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
        </SettingRow>
      </SettingGroup>
    </>
  );
}
