import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import type { ComputerSession } from '@/services';
import { usePictures } from '../hooks/use-pictures';
import { useShown } from '../hooks/use-shown';
import { useReducedMotion, useDates } from '@/shared/preferences';
import { ActionLine } from './ActionLine';
import { PictureFrame } from './PictureFrame';

/**
 * What the agent sees, for a person who asked to watch (L23 §9). It is a row of still pictures. A
 * person who wants less motion gets the first one and asks for each next one.
 */
export function LiveView({ session, agent }: { session: ComputerSession; agent: string }) {
  const { t } = useTranslation('computer');
  const dates = useDates();
  const root = useRef<HTMLElement>(null);
  useShown(root);
  const reduced = useReducedMotion();
  const { picture: newest, ended } = usePictures('computer.live', session.id);
  const [held, setHeld] = useState<typeof newest>();
  // The first picture stays until the person asks for another one.
  if (reduced && !held && newest) setHeld(newest);
  const picture = reduced ? held : newest;
  const time = picture ? dates.exactTime(picture.at) : undefined;
  return (
    <section ref={root} aria-label={t('live.title', { agent })} className="flex flex-col gap-2">
      <PictureFrame
        picture={picture}
        alt={t(`live.alt.${session.kind}`, { agent })}
        empty={t(ended === 'failed' ? 'live.failed' : ended ? 'live.over' : 'live.waiting')}
      />
      <div className="flex min-h-6 items-center justify-between gap-2 text-xs text-fg-muted">
        <span className="tabular">{time ? t('live.pictureAt', { time }) : ''}</span>
        {reduced && newest && newest !== held ? (
          <Button size="xs" variant="ghost" onClick={() => setHeld(newest)}>
            {t('live.next')}
          </Button>
        ) : null}
      </div>
      <ActionLine session={session} />
    </section>
  );
}
