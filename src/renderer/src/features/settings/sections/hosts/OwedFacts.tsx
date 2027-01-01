import { useTranslation } from 'react-i18next';
import { Link, Timestamp } from '@/design-system/primitives';
import { CleanupFacts } from '@/features/hosts';
import type { HostOwedView } from '@/services';
import { webLink } from '@/shared/lib/web-link';

/** What still runs or stays on a host. References and names, never a value. */
export function OwedFacts({ owed }: { owed: HostOwedView }) {
  const { t } = useTranslation('hosts');
  const waiting = owed.stopsOwed + owed.pausesOwed + owed.controlsOwed;
  return (
    <div className="flex w-full flex-col gap-2 text-xs text-fg-secondary">
      {owed.lastSeenAt ? (
        <p className="text-fg-muted">
          {t('lastSeen')} <Timestamp date={owed.lastSeenAt} />
        </p>
      ) : null}
      {owed.uninstalls.length > 0 ? (
        <List title={t('owed.automations')}>
          {owed.uninstalls.map(({ automationId, name, since }) => (
            <li key={automationId}>
              {name}
              {since ? (
                <>
                  {' '}
                  · {t('owed.since')} <Timestamp date={since} />
                </>
              ) : null}
            </li>
          ))}
        </List>
      ) : null}
      {owed.vaultRefs.length > 0 ? (
        <List title={t('owed.credentials')}>
          {owed.vaultRefs.map(({ ref, vendor, rotateUrl }) => (
            <li key={ref}>
              {vendor ?? <span className="font-mono break-all">{ref}</span>}
              <Away url={rotateUrl} label={t('owed.change')} />
            </li>
          ))}
        </List>
      ) : null}
      {owed.oauthGrants.length > 0 ? (
        <List title={t('owed.grants')}>
          {owed.oauthGrants.map((grant) => (
            <li key={grant.grantId}>
              {grant.vendor} · {grant.accountLabel}
              <Away url={grant.manualUrl} label={t('owed.revokeThere')} />
            </li>
          ))}
        </List>
      ) : null}
      {waiting > 0 ? <p>{t('owed.waiting', { count: waiting })}</p> : null}
      {owed.cleanupPending ? <p>{t('cleanupPending')}</p> : null}
      <CleanupFacts owed={owed} />
    </div>
  );
}

function List({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <p className="font-medium text-fg">{title}</p>
      <ul className="flex list-disc flex-col gap-0.5 pl-4">{children}</ul>
    </div>
  );
}
export function Away({ url, label }: { url: string | undefined; label: string }) {
  const href = webLink(url);
  return href ? (
    <>
      {' '}
      ·{' '}
      <Link external href={href}>
        {label}
      </Link>
    </>
  ) : null;
}
