import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Skeleton, Switch, Timestamp } from '@/design-system/primitives';
import { runCommand, useQuery, type OutputOf } from '@/services';
import { QueryNotice } from '../components/QueryNotice';
import { SettingGroup } from '../components/SettingGroup';
import { isRowVisible, useSettingsSearch } from '../lib/search-context';

type Entry = OutputOf<'secrets.list'>['items'][number];

/**
 * The sign-ins that agents may fill in, and which of them a browser on a host may get (L23 §5.9,
 * L03 §5.3). It names each entry and its sites. A password is never here.
 */
export function SignInsGroup() {
  const { t } = useTranslation('settings');
  const search = useSettingsSearch();
  const secrets = useQuery('secrets.list', {});
  if (!isRowVisible(search, 'signIns')) return null;
  const entries = secrets.data?.items.filter(({ kind }) => kind === 'login');
  return (
    <SettingGroup id="signIns" description={t('rows.signIns.description')}>
      {entries?.length ? (
        <>
          <p className="py-3 text-xs text-fg-secondary">
            {t('computer.signIn.hosts')} {t('computer:vault_on_host_risk')}
          </p>
          <ul className="flex flex-col divide-y divide-line">
            {entries.map((entry) => (
              <SignInRow key={entry.id} entry={entry} />
            ))}
          </ul>
        </>
      ) : entries ? (
        <p className="py-3 text-sm text-fg-muted">{t('computer.signIn.none')}</p>
      ) : secrets.status === 'loading' ? (
        <Skeleton lines={2} className="py-3" />
      ) : (
        <div className="py-3">
          <QueryNotice query={secrets} />
        </div>
      )}
    </SettingGroup>
  );
}

/** Turning it on opens a question of the system with the risk. "No" stores nothing (AC 33). */
function SignInRow({
  entry: { id, label, allowedOrigins, allowOnHosts, lastUsedAt },
}: {
  entry: Entry;
}) {
  const { t } = useTranslation('settings');
  const [asking, setAsking] = useState(false);
  const change = async (allow: boolean) => {
    setAsking(true);
    await runCommand('secrets.setAllowOnHosts', { id, allow }, { cancelNotice: false }).catch(
      // The data layer said why, unless the person said no.
      () => undefined,
    );
    setAsking(false);
  };
  return (
    <li className="@container py-3" aria-label={label}>
      <div className="flex flex-col items-start gap-2 @md:flex-row @md:items-center @md:gap-6">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm wrap-anywhere text-fg">{label}</span>
          <p className="text-xs wrap-anywhere text-fg-muted">
            {allowedOrigins?.length ? allowedOrigins.join(', ') : t('computer.signIn.noSite')}
            {lastUsedAt ? (
              <>
                {' '}
                · {t('computer.profile.lastUsed')} <Timestamp date={lastUsedAt} />
              </>
            ) : null}
          </p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-xs text-fg-secondary">
          {t('computer.signIn.allow')}
          <Switch
            size="sm"
            checked={allowOnHosts}
            disabled={asking}
            aria-label={t('computer.signIn.allowOf', { name: label })}
            onCheckedChange={(next) => void change(next)}
          />
        </label>
      </div>
    </li>
  );
}
