import { Play } from 'lucide-react';
import { useDates } from '@/shared/preferences';
import type { LinkPreview } from '@/domain';
import { RemoteImage } from '../media/RemoteImage';
import { LinkFavicon } from './LinkFavicon';
import { linkMeta } from './link-meta';
import { linkTarget } from './link-target';
import { useLinkPreview } from './use-link-preview';

/** One link in a stack: favicon tile, title, meta line and a small thumbnail (play mark on videos). */
export function LinkRow({ link: source, messageId }: { link: LinkPreview; messageId?: string }) {
  const { link, action } = useLinkPreview(source, messageId);
  const dates = useDates();
  return (
    <li className="flex items-center gap-2 pr-2">
      <a
        {...linkTarget(link.url)}
        className="group flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2.5 py-2 transition-colors duration-(--duration-fast) outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-line-strong"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-inset">
          <LinkFavicon link={link} size={16} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-fg">{link.title}</span>
          <span className="truncate text-xs text-fg-muted">{linkMeta(link, dates)}</span>
        </span>
        {link.image ? (
          <span className="relative h-9 w-14 shrink-0 overflow-hidden rounded-md bg-inset">
            <img src={link.image} alt="" className="size-full object-cover" />
            {link.video ? (
              <span className="absolute inset-0 flex items-center justify-center bg-canvas/30">
                <Play strokeWidth={1.75} className="size-3.5 text-fg" fill="currentColor" />
              </span>
            ) : null}
          </span>
        ) : null}
      </a>
      {action}
      {!link.image && link.remoteImage ? (
        <RemoteImage
          remote={link.remoteImage}
          variant="thumb"
          className="h-9 w-14 shrink-0 rounded-md"
        />
      ) : null}
    </li>
  );
}
