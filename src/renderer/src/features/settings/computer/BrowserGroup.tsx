import { useTranslation } from 'react-i18next';
import { Badge, Button, Progress, Select } from '@/design-system/primitives';
import { useCommand, type ComputerStatus } from '@/services';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { BooleanRow, NumberRow, type ComputerSettings } from './SettingRows';

type Browser = ComputerStatus['browser'];
const ENGINES = ['playwright-chromium', 'chrome', 'msedge'] as const;

/** The browser of the agents: which one, whether it is there, and its limits. */
export function BrowserGroup({
  settings,
  status,
}: {
  settings: ComputerSettings;
  status: Browser;
}) {
  const { t } = useTranslation('settings');
  return (
    <>
      <SettingGroup id="computerBrowser">
        <BooleanRow id="browserEnabled" name="computer.browser.enabled" settings={settings} />
        <SettingRow
          id="browserEngine"
          below={status.engineInstalled ? null : <EngineState status={status} />}
        >
          {status.engineInstalled ? (
            <Badge size="sm" dot tone="success">
              {t('computer.install.ready')}
            </Badge>
          ) : null}
          <Select<Browser['engine']>
            className="w-52"
            value={status.engine}
            onValueChange={(engine) =>
              void settings.write('browserEngine', 'computer.browser.engine', engine)
            }
            options={ENGINES.map((value) => ({
              value,
              label: t(`computer.engine.${value}`),
              disabled: value !== 'playwright-chromium' && !status.channels.includes(value),
            }))}
            aria-label={t('rows.browserEngine.label')}
          />
        </SettingRow>
        <BooleanRow id="browserHeadless" name="computer.browser.headless" settings={settings} />
      </SettingGroup>
      <SettingGroup advanced id="browserLimits">
        <NumberRow
          id="browserIdleMinutes"
          name="computer.browser.contextIdleMinutes"
          min={1}
          max={60}
          unit="minutes"
          settings={settings}
        />
        <NumberRow
          id="browserMaxMinutes"
          name="computer.browser.maxSessionMinutes"
          min={1}
          max={240}
          unit="minutes"
          settings={settings}
        />
        <NumberRow
          id="takeOverMinutes"
          name="computer.browser.takeOverMinutes"
          min={5}
          max={240}
          unit="minutes"
          settings={settings}
        />
        <NumberRow
          id="framesRetentionDays"
          name="computer.frames.retentionDays"
          min={0}
          max={365}
          unit="days"
          settings={settings}
        />
      </SettingGroup>
    </>
  );
}

/** Whether the chosen browser starts, and the download of the one that Koda brings. */
function EngineState({ status }: { status: Browser }) {
  const { t } = useTranslation('settings');
  const install = useCommand('computer.browser.install');
  const { engine, installable, installing, installFailed } = status;
  if (engine !== 'playwright-chromium')
    return <p className="text-xs text-warning">{t('computer.install.notFound')}</p>;
  if (!installable)
    return <p className="text-xs text-warning">{t('computer.install.notForThisSystem')}</p>;
  if (installing) {
    const { pct } = installing;
    return (
      <div className="flex flex-col gap-1.5">
        <Progress
          {...(pct === null ? {} : { value: pct / 100 })}
          aria-label={t('computer.install.progress')}
        />
        <p className="text-xs text-fg-muted">
          {pct === null
            ? t('computer.install.progress')
            : t('computer.install.percent', { pct: Math.round(pct) })}
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-2">
      <p role={installFailed ? 'alert' : undefined} className="text-xs text-fg-muted">
        {t(installFailed ? `computer.install.failed.${installFailed}` : 'computer.install.missing')}
      </p>
      <Button size="sm" loading={install.state === 'pending'} onClick={() => void install.run({})}>
        {t(installFailed ? 'computer.install.again' : 'computer.install.start')}
      </Button>
    </div>
  );
}
