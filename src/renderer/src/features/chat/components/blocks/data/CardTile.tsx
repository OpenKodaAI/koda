import type { CardItem } from '@/domain';
import { RemoteImage } from '../media/RemoteImage';
import { BlockActionButton } from '../shared/BlockActionButton';
import { BlockVisualView } from '../shared/BlockVisualView';

export interface CardTileProps {
  card: CardItem;
}

/** One card of a cards block: cover image or visual tile, title, one sentence, meta and action. */
export function CardTile({ card }: CardTileProps) {
  return (
    <article className="flex w-full min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-surface">
      {card.image ? (
        <img src={card.image} alt="" className="aspect-[16/10] w-full bg-inset object-cover" />
      ) : card.remoteImage ? (
        <RemoteImage remote={card.remoteImage} className="aspect-[16/10] w-full" />
      ) : null}
      <div className="flex flex-1 flex-col gap-1 p-3.5">
        {!card.image && !card.remoteImage && card.visual ? (
          <BlockVisualView visual={card.visual} size={40} className="mb-2" />
        ) : null}
        <h5 className="line-clamp-2 text-sm font-medium text-fg">{card.title}</h5>
        {card.description ? (
          <p className="line-clamp-2 text-sm text-fg-secondary">{card.description}</p>
        ) : null}
        {card.meta || card.action ? (
          <div className="mt-auto flex min-h-7 items-center gap-2 pt-2">
            {card.meta ? (
              <span className="min-w-0 flex-1 truncate text-xs text-fg-muted tabular">
                {card.meta}
              </span>
            ) : (
              <span className="flex-1" />
            )}
            {card.action ? (
              <BlockActionButton action={card.action} context={card.title} className="shrink-0" />
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}
