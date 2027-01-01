import { createContext, useContext, useState } from 'react';
import { ConfirmDialog } from '@/design-system/primitives';
import { blockedImageHost, useQuery, hostAllows } from '@/services';
import { cn } from '@/shared/lib/cn';
import { useBlocksT } from '../use-blocks-t';
import { RemoteImagePlaceholder } from './RemoteImagePlaceholder';
import { alwaysLoadHost, loadOnce, proxyUrl, remoteOf } from './remote-images';

/**
 * Whether the run that wrote the content is known to be clean (L09 taint). In a tainted run even an
 * allow-listed image needs a click (L03 §5.10). `ConversationTaint` provides it from the newest
 * run's `sessionTaint`; where it is absent the value is "unknown", which counts as tainted: an
 * image loads without a click only where the content is known clean.
 */
export const ImageTaintContext = createContext<'unknown' | 'clean' | 'tainted'>('unknown');

export interface RemoteImageProps {
  remote: { url: string; host: string };
  alt?: string;
  variant?: 'tile' | 'thumb';
  className?: string;
}

/**
 * A remote image the Core did not load (L03 §5.10): the click-to-load placeholder, then the image
 * through `koda-img://proxy/<base64url(url)>`. **Load once** asks `media.allowOnce` for a token;
 * **Always load from this host** confirms that it covers the whole host, then `media.addHost`. A
 * grant alone only permits automatic loading in a known clean session. Every click is scoped
 * to this rendering of one URL, including when the parent reuses the element for another URL.
 */
export function RemoteImage(props: RemoteImageProps) {
  const remote = remoteOf(props.remote.url);
  return remote ? <ImageRequest key={remote.url} {...props} remote={remote} /> : null;
}

function ImageRequest({ remote, alt, variant = 'tile', className }: RemoteImageProps) {
  const { t } = useBlocksT();
  const taint = useContext(ImageTaintContext);
  const [token, setToken] = useState<string>();
  const [confirmed, setConfirmed] = useState(false);
  const [failedHost, setFailedHost] = useState<string>();
  const grants = useQuery('media.listHosts', {});
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string>();

  const hostAllowed = grants.status === 'ready' && hostAllows(remote.url, grants.data?.items ?? []);
  const allowed = token !== undefined || (hostAllowed && (confirmed || taint === 'clean'));
  const host = failedHost ?? remote.host;
  const onError = () => {
    setFailedHost(remote.host);
    if (token) return;
    setBusy(true);
    void blockedImageHost(remote.url)
      .then((denied) => setFailedHost(denied ?? remote.host))
      .finally(() => setBusy(false));
  };
  if (allowed && !failedHost) {
    return (
      <img
        src={proxyUrl(remote.url, token)}
        alt={alt ?? ''}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={onError}
        className={cn('object-cover', className)}
      />
    );
  }

  const once = () => {
    setBusy(true);
    void loadOnce(remote.url)
      .then((value) => {
        if (!value) return;
        setToken(value);
        setFailedHost(undefined);
      })
      .finally(() => setBusy(false));
  };

  return (
    <>
      <RemoteImagePlaceholder
        remote={{ url: remote.url, host }}
        alt={alt}
        variant={variant}
        className={className}
        busy={busy}
        failed={Boolean(failedHost)}
        onLoadOnce={once}
        onAlwaysLoad={() => setConfirming(host)}
      />
      <ConfirmDialog
        open={confirming !== undefined}
        onOpenChange={(open) => {
          if (!open) setConfirming(undefined);
        }}
        title={t('remoteImage.alwaysTitle', { host: confirming })}
        description={t('remoteImage.alwaysBody', { host: confirming })}
        confirmLabel={t('remoteImage.alwaysConfirm')}
        cancelLabel={t('remoteImage.cancel')}
        tone="neutral"
        onConfirm={async () => {
          if (!confirming || !(await alwaysLoadHost(confirming))) return;
          if (new URL(remote.url).protocol === 'http:') {
            once();
            return;
          }
          setToken(undefined);
          setFailedHost(undefined);
          setConfirmed(true);
          await grants.refetch();
        }}
      />
    </>
  );
}
