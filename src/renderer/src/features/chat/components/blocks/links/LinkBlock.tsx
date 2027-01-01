import { useDates } from '@/shared/preferences';
import type { LinkPreview } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { BlockCard } from '../BlockCard';
import { RemoteImage } from '../media/RemoteImage';
import { VideoLength } from '../media/VideoLength';
import type { BlockOf } from '../types';
import { LinkFavicon } from './LinkFavicon';
import { linkMeta } from './link-meta';
import { linkTarget } from './link-target';
import { useLinkPreview } from './use-link-preview';

export interface LinkBlockProps {
  messageId?: string;
  block: BlockOf<'link'>;
}

/**
 * Open Graph preview. `large` puts the image on top, with the length of the video it is a still of; `compact` is a
 * text row with a thumbnail on the right. The title is the link; the whole text area is its target.
 */
export function LinkBlock({ block: source, messageId }: LinkBlockProps) {
  const dates = useDates();
  const { link: block, action } = useLinkPreview(source, messageId);
  const layout = source.layout ?? (block.image || block.remoteImage ? 'large' : 'compact');
  const meta = linkMeta(block, dates);
  const target = linkTarget(block.url);

  const text = (
    <div className="relative flex min-w-0 flex-1 flex-col gap-1">
      <p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
        <LinkFavicon link={block} />
        <span className="truncate">{meta}</span>
      </p>
      <a
        {...target}
        className="line-clamp-2 text-sm font-medium text-fg outline-none after:absolute after:-inset-2 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-line-strong"
      >
        {block.title}
      </a>
      {block.description ? (
        <p
          className={cn(
            'text-sm text-fg-secondary',
            layout === 'large' ? 'line-clamp-2' : 'line-clamp-1',
          )}
        >
          {block.description}
        </p>
      ) : null}
    </div>
  );

  if (layout === 'compact') {
    return (
      <BlockCard
        narrow
        className="flex items-center gap-4 p-3 pl-4 transition-colors duration-(--duration-fast) hover:bg-raised"
      >
        {text}
        {action}
        <CompactImage link={block} />
      </BlockCard>
    );
  }

  return (
    <BlockCard narrow className="max-w-120">
      {block.image ? (
        <a {...target} tabIndex={-1} aria-hidden className="relative block aspect-[1.91] bg-inset">
          <img
            src={block.image}
            alt={block.imageAlt ?? ''}
            className="size-full object-cover transition-opacity duration-(--duration-fast) hover:opacity-90"
          />
          {block.video ? <VideoLength seconds={block.video.durationSeconds} /> : null}
        </a>
      ) : block.remoteImage ? (
        <RemoteImage remote={block.remoteImage} className="aspect-[1.91]" />
      ) : null}
      <div className="flex items-center gap-4 p-3.5 pt-3">
        {text}
        {action}
      </div>
    </BlockCard>
  );
}

function CompactImage({ link }: { link: LinkPreview }) {
  const size = 'size-16 shrink-0 rounded-lg';
  if (link.image)
    return <img src={link.image} alt="" className={cn(size, 'bg-inset object-cover')} />;
  return link.remoteImage ? (
    <RemoteImage remote={link.remoteImage} variant="thumb" className={size} />
  ) : null;
}
