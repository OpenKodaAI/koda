import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SandboxFrame, SrcdocFrame, type FrameReader } from '@/components/frames';
import { Button, Dialog } from '@/design-system/primitives';
import { runCommand, useDataLayer, useQuery } from '@/services';
import { linkTarget } from '../links/link-target';
import type { BlockOf } from '../types';
import { createAppBridge } from './app-bridge';

interface Props {
  block: BlockOf<'mcp-app'>;
}
interface Review {
  url: string;
  answer(accepted: boolean): void;
}

export function McpAppBlock({ block }: Props) {
  const settings = useQuery('settings.all', {});
  const { t } = useTranslation('common');
  if (settings.data?.workspace['labs.mcpApps'] !== true || !block.toolCallId)
    return <p>{t('mcp.app_available_off')}</p>;
  const frameToken = block.toolCallId + ':' + block.frameBlobId;
  return <Observed key={frameToken} block={block} frameToken={frameToken} />;
}

interface FrameProps extends Props {
  frameToken: string;
}

function Observed(props: FrameProps) {
  const { t } = useTranslation('common');
  const binding = useQuery('mcp.appAvailable', { frameToken: props.frameToken });
  if (binding.status === 'loading') return null;
  if (binding.status !== 'ready' || !binding.data?.available)
    return <p>{t('mcp.app_unavailable')}</p>;
  return <Active {...props} />;
}

function Active({ block, frameToken }: FrameProps) {
  const { t } = useTranslation(['common', 'chat']);
  const layer = useDataLayer();
  const desktop = layer.target === 'desktop';
  const phone = layer.target === 'pwa';
  const domains = block.connectDomains ?? [];
  const [url, setUrl] = useState<string>();
  const [height, resize] = useState(320);
  const [review, setReview] = useState<Review>();
  const [bridge] = useState(() =>
    createAppBridge(
      // The policy of the phone's static page has no network and cannot have a list (R4921).
      phone ? [] : domains,
      (tool, args, gestureToken) =>
        runCommand('mcp.appToolCall', { frameToken, tool, args, gestureToken }),
      (url, answer) => setReview({ url, answer }),
      resize,
    ),
  );
  useEffect(() => {
    if (!desktop) return;
    let live = true;
    void runCommand('frames.register', { kind: 'mcp-app', mcpResource: frameToken }).then(
      (value) => {
        if (live) setUrl(value.url);
      },
      () => {
        if (live) setUrl('');
      },
    );
    return () => {
      live = false;
    };
  }, [frameToken, desktop]);
  const read = useCallback<FrameReader>(
    (input) => layer.blobAccess.read(() => layer.blobChunk(input)),
    [layer],
  );
  const fallback = <p>{t('mcp.app_unavailable')}</p>;
  const props = { title: block.resourceUri, className: 'h-full w-full border-0' };
  const answer = (accepted: boolean) => {
    review?.answer(accepted);
    setReview(undefined);
  };
  if (desktop && !url) return url === '' ? fallback : null;
  return (
    <>
      <div style={{ height }}>
        {url ? (
          <SandboxFrame {...props} url={url} bridge={bridge} />
        ) : (
          <SrcdocFrame
            {...props}
            blobId={block.frameBlobId}
            read={read}
            mcp={bridge}
            phone={phone}
            fallback={fallback}
          />
        )}
      </div>
      {phone && domains.length > 0 && (
        <p className="pt-2 text-xs text-fg-muted">{t('pwa.app_network')}</p>
      )}
      {review && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) answer(false);
          }}
          title={t('mcp.app_confirm_link')}
          description={
            <bdi dir="ltr" className="[overflow-wrap:anywhere]">
              {review.url}
            </bdi>
          }
          footer={
            <>
              <Button variant="ghost" onClick={() => answer(false)}>
                {t('chat:cancelLink')}
              </Button>
              <Button asChild onClick={() => answer(true)}>
                <a {...linkTarget(review.url)}>{t('chat:openLink')}</a>
              </Button>
            </>
          }
        />
      )}
    </>
  );
}
