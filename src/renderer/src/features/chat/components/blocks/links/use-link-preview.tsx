import { useState } from 'react';
import { Button } from '@/design-system/primitives';
import type { LinkPreview } from '@/domain';
import { useCommand } from '@/services';
import { remoteOf } from '../media/remote-images';
import { useBlocksT } from '../use-blocks-t';

/** Cards with content supplied by the Core already have a preview. */
function needsPreview(link: LinkPreview): boolean {
  const metadata = [
    link.description,
    link.image,
    link.remoteImage,
    link.favicon,
    link.video,
    link.author,
    link.publishedAt,
    link.brand,
  ];
  if (metadata.some(Boolean)) return false;
  return remoteOf(link.url) !== null;
}

/** One mounted message and URL own the request. The link always opens the original target. */
export function useLinkPreview(link: LinkPreview, messageId?: string) {
  const { t } = useBlocksT();
  const { run, state } = useCommand('links.preview');
  const [loaded, setLoaded] = useState<LinkPreview>();
  const request = async () => {
    const result = await run({
      url: link.url,
      ...(messageId?.startsWith('msg_') ? { messageId: messageId as `msg_${string}` } : {}),
    });
    if (result) setLoaded({ ...result, url: link.url });
  };
  const action =
    !loaded && needsPreview(link) ? (
      <div className="flex shrink-0 flex-col items-end gap-1">
        <Button size="xs" loading={state === 'pending'} onClick={() => void request()}>
          {t('links.showPreview')}
        </Button>
        {state === 'error' ? (
          <span role="status" className="text-2xs text-danger">
            {t('links.previewFailed')}
          </span>
        ) : null}
      </div>
    ) : null;
  return { link: loaded ?? link, action };
}
