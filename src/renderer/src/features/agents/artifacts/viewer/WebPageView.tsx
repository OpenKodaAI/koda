import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useDataLayer } from '@/services';
import { SandboxFrame, SrcdocFrame, type FrameReader } from '@/components/frames';
import { IconButton, Skeleton } from '@/design-system/primitives';
import { Retry } from '../../common/Retry';
import { Lock, RefreshCw } from 'lucide-react';
import type { ArtifactDocBlock } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { DocBlocks } from './DocBlocks';

export interface WebPageViewProps {
  id: string;
  version?: number;
  blobId?: string;
  omitted?: string[];
  url: string;
  blocks: ArtifactDocBlock[];
}

/** A web page in a quiet browser frame. */
export function WebPageView({ id, version, url, blocks, blobId, omitted }: WebPageViewProps) {
  const { t } = useTranslation('agents');
  const layer = useDataLayer();
  const desktop = layer.target === 'desktop';
  const phone = layer.target === 'pwa';
  const frame = useQuery('artifacts.frameUrl', { id, version }, { enabled: desktop });
  const read = useCallback<FrameReader>(
    (input) => layer.blobAccess.read(() => layer.blobChunk(input)),
    [layer],
  );
  const fallback = blocks.length ? (
    <DocBlocks blocks={blocks} className="items-center [&_ol]:text-left" />
  ) : (
    <p>{t('viewer.unsupportedTitle')}</p>
  );
  const title = url || t('files.page');
  const size = 'h-[62vh] w-full border-0';
  return (
    <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto bg-inset p-6">
      <div
        className={cn(
          'flex w-full max-w-4xl flex-col border border-line bg-raised shadow-md',
          // Chromium with the profile of a phone hands no touch to a frame inside a round clip.
          !phone && 'overflow-hidden rounded-lg',
        )}
      >
        <div className="flex h-9 items-center gap-2 border-b border-line bg-surface px-3">
          <span className="flex gap-1.5" aria-hidden>
            <span className="size-2.5 rounded-full bg-fg-faint" />
            <span className="size-2.5 rounded-full bg-fg-faint" />
            <span className="size-2.5 rounded-full bg-fg-faint" />
          </span>
          <span className="mx-auto flex h-6 max-w-md min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md bg-inset px-3 text-xs text-fg-muted">
            <Lock strokeWidth={1.75} className="size-3 shrink-0" aria-hidden />
            <span className="truncate">{url}</span>
          </span>
          {desktop && frame.data && (
            <IconButton
              label={t('common:actions.refresh')}
              size="sm"
              disabled={frame.refetching}
              onClick={() => void frame.refetch()}
            >
              <RefreshCw className="size-3.5" />
            </IconButton>
          )}
        </div>
        {desktop ? (
          frame.data ? (
            <SandboxFrame title={title} className={size} url={frame.data.url} />
          ) : frame.status === 'loading' ? (
            <Skeleton lines={4} />
          ) : (
            <Retry retry={frame.refetch} />
          )
        ) : blobId ? (
          <SrcdocFrame
            title={title}
            read={read}
            phone={phone}
            className={size}
            blobId={blobId}
            loading={<Skeleton lines={4} />}
            fallback={fallback}
          />
        ) : (
          fallback
        )}
        {!!omitted?.length && (
          <p className="p-3 text-sm">
            {t('files.omitted')} {omitted.join(', ')}
          </p>
        )}
      </div>
    </div>
  );
}
