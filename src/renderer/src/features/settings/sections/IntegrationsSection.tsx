import { useTranslation } from 'react-i18next';
import { BrandIcon } from '@/design-system/brands';
import { integrationHref, McpRuntimes } from '@/features/integrations';
import { useDataLayer } from '@/services';
import { useGitIntegrations } from '@/services/integrations';
import { ConnectedStrip } from '../components/ConnectedStrip';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { SettingSwitch } from '../components/SettingSwitch';
import { useSettingsStore } from '../lib/settings-store';

/** Settings → Integrations: what is connected, what MCP apps may show, and what runs servers. */
export function IntegrationsSection() {
  const { t } = useTranslation('settings');
  const layer = useDataLayer();
  const { loaded, mcpApps, update } = useSettingsStore();
  const integrations = useGitIntegrations();
  const items = integrations.data
    ?.filter((i) => i.status !== 'available')
    .map((i) => ({
      id: i.id,
      icon: <BrandIcon brand={i.brand} label={null} size={20} />,
      name: i.name,
      href: integrationHref(i.id),
      detail: i.account,
      problem:
        i.status === 'connected'
          ? undefined
          : { tone: 'warning' as const, label: t('summary.needsAttention') },
    }));

  return (
    <>
      <SettingGroup untitled id="integrations">
        <SettingRow
          bare
          id="integrationsList"
          className="py-0"
          below={
            <ConnectedStrip
              items={items}
              unavailable={integrations.status === 'unavailable' || integrations.status === 'error'}
              countLabel={(count) => t('summary.integrations', { count })}
              linkTo="/integrations"
              linkLabel={t('summary.manage')}
            />
          }
        />
        <SettingRow id="mcpApps">
          <SettingSwitch
            rowId="mcpApps"
            disabled={!loaded || layer.target === 'pwa'}
            checked={mcpApps}
            onCheckedChange={(value) => update('mcpApps', { mcpApps: value })}
          />
        </SettingRow>
      </SettingGroup>
      {layer.target !== 'pwa' && (
        <SettingGroup id="mcpRuntimes">
          <McpRuntimes untitled />
        </SettingGroup>
      )}
    </>
  );
}
