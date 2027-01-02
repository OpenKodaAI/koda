import { useTranslation } from 'react-i18next';
import type { RemoteStatus } from '@/services';
import { ExternalLink } from '../components/ExternalLink';

/** Where the next step is, for the problems that a page of Tailscale solves (L24 §5.1). */
const PAGES = {
  missing: 'https://tailscale.com/download',
  outdated: 'https://tailscale.com/download',
  needs_approval: 'https://console.tailscale.com/admin/machines',
  https_disabled: 'https://console.tailscale.com/admin/dns',
} as const;
const hasPage = (reason: unknown): reason is keyof typeof PAGES =>
  typeof reason === 'string' && Object.hasOwn(PAGES, reason);

/** The page that Tailscale named for this computer, when it is really one of theirs. */
function named(url: unknown): string | undefined {
  if (typeof url !== 'string' || !URL.canParse(url)) return undefined;
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' && hostname.endsWith('.tailscale.com') ? url : undefined;
}

/** What to do outside of Koda, and that Koda notices it. `RemoteState` says what is wrong. */
export function TailscaleStep({ status }: { status: RemoteStatus }) {
  const { t } = useTranslation('settings');
  if (status.reach !== 'tailscale') return null;
  const note = 'text-xs text-fg-secondary';
  if (status.state === 'listening')
    return <p className={note}>{t('remoteAccess.tailscale.first')}</p>;
  const { key, params } = status.error ?? {};
  const reason = params?.['reason'];
  if (key !== 'remote.tailscale_unavailable' || reason === undefined) return null;
  return (
    <>
      {/* After a Funnel Koda does not look again by time (R5904). */}
      {reason === 'funnel' ? null : <p className={note}>{t('remoteAccess.tailscale.waits')}</p>}
      {reason === 'https_disabled' ? (
        <p className={note}>{t('remoteAccess.tailscale.https')}</p>
      ) : null}
      {hasPage(reason) ? (
        <div>
          <ExternalLink
            href={(reason === 'https_disabled' && named(params?.['url'])) || PAGES[reason]}
            label={t(`remoteAccess.tailscale.open.${reason}`)}
          />
        </div>
      ) : null}
    </>
  );
}
