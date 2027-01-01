import { Clapperboard } from 'lucide-react';
import { useBlocksT } from '../use-blocks-t';
import { formatAudioTime } from './audio';

/** Marks a still as one of a video, with its length. The chat has the picture, not the video. */
export function VideoLength({ seconds }: { seconds: number }) {
  const { t } = useBlocksT();
  return (
    <span className="pointer-events-none absolute right-1.5 bottom-1.5 flex items-center gap-1 rounded-sm bg-canvas/75 px-1.5 py-0.5 text-2xs font-medium text-fg tabular backdrop-blur-sm">
      <Clapperboard strokeWidth={1.75} className="size-3" aria-hidden />
      <span className="sr-only">{t('video.still')}</span>
      {formatAudioTime(seconds)}
    </span>
  );
}
