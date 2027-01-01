import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Dialog as RDialog } from 'radix-ui';
import { scaleIn, fade, useVariants } from '@/design-system/motion';
import { IconButton } from '@/design-system/primitives';
import type { MediaItem } from '@/domain';
import { useBlocksT } from '../use-blocks-t';
import { useBlobUrl } from '@/services';

type Image = MediaItem;

export interface LightboxProps {
  images: Image[];
  /** Index of the open image, or null when closed. */
  index: number | null;
  onIndexChange: (index: number | null) => void;
}

/** Full-window viewer: scale-in, arrow keys and buttons to move, Esc to close. */
export function Lightbox({ images, index, onIndexChange }: LightboxProps) {
  const { t } = useBlocksT();
  const backdrop = useVariants(fade);
  const panel = useVariants(scaleIn);
  const open = index !== null;
  const image = index !== null ? images[index] : undefined;
  const local = image?.src.startsWith('koda-blob://');
  const resolved = useBlobUrl(local ? image?.src : undefined);
  const src = local ? resolved.url : image?.src;
  const many = images.length > 1;

  const step = (delta: number) => {
    if (index === null) return;
    onIndexChange((index + delta + images.length) % images.length);
  };

  return (
    <RDialog.Root open={open} onOpenChange={(next) => !next && onIndexChange(null)}>
      <AnimatePresence>
        {open && image ? (
          <RDialog.Portal forceMount>
            <RDialog.Overlay asChild forceMount>
              <motion.div
                variants={backdrop}
                initial="hidden"
                animate="visible"
                exit="exit"
                className="fixed inset-0 z-50 bg-canvas/85 backdrop-blur-sm"
              />
            </RDialog.Overlay>
            <RDialog.Content
              forceMount
              aria-describedby={undefined}
              onKeyDown={(event) => {
                if (!many) return;
                if (event.key === 'ArrowRight') step(1);
                if (event.key === 'ArrowLeft') step(-1);
              }}
              className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 p-12 outline-none"
            >
              <RDialog.Title className="sr-only">{image.alt}</RDialog.Title>
              <motion.img
                key={image.id}
                src={src}
                alt={image.alt}
                variants={panel}
                initial="hidden"
                animate="visible"
                exit="exit"
                className="max-h-full min-h-0 max-w-full rounded-xl object-contain shadow-lg"
              />
              <p className="flex items-center gap-2 text-xs text-fg-muted">
                <span className="max-w-md truncate text-fg-secondary">{image.alt}</span>
                {many ? (
                  <span className="tabular">
                    {t('images.position', { index: (index ?? 0) + 1, count: images.length })}
                  </span>
                ) : null}
              </p>
              <RDialog.Close asChild>
                <IconButton
                  label={t('images.close')}
                  variant="secondary"
                  className="absolute top-4 right-4"
                >
                  <X strokeWidth={1.75} />
                </IconButton>
              </RDialog.Close>
              {many ? (
                <>
                  <IconButton
                    label={t('images.previous')}
                    variant="secondary"
                    size="lg"
                    className="absolute top-1/2 left-4 -translate-y-1/2"
                    onClick={() => step(-1)}
                  >
                    <ChevronLeft strokeWidth={1.75} />
                  </IconButton>
                  <IconButton
                    label={t('images.next')}
                    variant="secondary"
                    size="lg"
                    className="absolute top-1/2 right-4 -translate-y-1/2"
                    onClick={() => step(1)}
                  >
                    <ChevronRight strokeWidth={1.75} />
                  </IconButton>
                </>
              ) : null}
            </RDialog.Content>
          </RDialog.Portal>
        ) : null}
      </AnimatePresence>
    </RDialog.Root>
  );
}
