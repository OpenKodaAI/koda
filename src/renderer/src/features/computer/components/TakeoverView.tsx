import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Kbd } from '@/design-system/primitives';
import { newCommandKey, runCommand } from '@/services';
import { useTakeoverInput } from '../hooks/use-takeover-input';
import { usePictures } from '../hooks/use-pictures';
import { useShown } from '../hooks/use-shown';
import type { Picture } from '../lib/picture';
import { PageQuestion } from './PageQuestion';
import { PictureFrame } from './PictureFrame';

export interface TakeoverViewProps {
  sessionId: string;
  /** Gets the focus when the person gives the keyboard back: the "I'm done" button. */
  doneRef: RefObject<HTMLButtonElement | null>;
}

/** The page in the hands of the person (L23 §5.8). The first window has it, the others its time. */
export function TakeoverView({ sessionId, doneRef }: TakeoverViewProps) {
  const { t } = useTranslation('computer');
  const dates = useDates();
  const root = useRef<HTMLElement>(null);
  useShown(root);
  const hint = useId();
  const { picture, ended } = usePictures('computer.takeover.view', sessionId);
  const time = picture ? dates.exactTime(picture.at) : undefined;
  const dialog = picture?.dialog;
  const [answered, setAnswered] = useState<string>();
  const asks = dialog && dialog.id !== answered ? dialog : undefined;
  const elsewhere = picture !== undefined && picture.jpeg === null && !dialog;
  const answer = (id: string, accept: boolean, text?: string) => {
    setAnswered(id);
    // The page is gone or it still waits: then the question is there again, and the toast says why.
    void runCommand('computer.takeover.input', {
      computerSessionId: sessionId as `cus_${string}`,
      inputId: newCommandKey(),
      event: { kind: 'dialog', id, accept, ...(text === undefined ? {} : { text }) },
    }).catch(() => setAnswered(undefined));
  };
  return (
    <section ref={root} aria-label={t('takeover.title')} className="flex flex-col gap-2">
      <PictureFrame
        picture={picture}
        alt=""
        empty={
          elsewhere
            ? t('takeover.elsewhere', { time })
            : t(ended === 'failed' ? 'live.failed' : ended ? 'live.over' : 'live.waiting')
        }
      >
        {asks ? (
          <PageQuestion
            key={asks.id}
            dialog={asks}
            onAnswer={(accept, text) => answer(asks.id, accept, text)}
            onRelease={() => doneRef.current?.focus()}
          />
        ) : picture?.jpeg ? (
          <Surface
            sessionId={sessionId}
            picture={picture}
            doneRef={doneRef}
            describedBy={hint}
            back={answered !== undefined}
          />
        ) : null}
      </PictureFrame>
      <div id={hint} className="flex flex-col gap-1 text-xs text-fg-secondary">
        <p>{t('takeover.records')}</p>
        <p role="status" className="text-fg">
          {picture?.fileRefused ? t('takeover.fileRefused') : null}
        </p>
        {elsewhere ? null : (
          <p>
            {t('takeover.keyboard')} <Kbd keys={['shift', 'escape']} className="align-middle" />{' '}
            <span className="sr-only">{t('takeover.chord')}</span>
            {time ? <span className="text-fg-muted">· {t('live.pictureAt', { time })}</span> : null}
          </p>
        )}
      </div>
    </section>
  );
}

function Surface({
  sessionId,
  picture,
  doneRef,
  describedBy,
  back,
}: TakeoverViewProps & {
  picture: Picture;
  describedBy: string;
  /** The person answered the page and gets the keyboard back in it. */
  back: boolean;
}) {
  const { t } = useTranslation('computer');
  const ref = useRef<HTMLTextAreaElement>(null);
  useTakeoverInput({
    ref,
    computerSessionId: sessionId,
    size: picture,
    onRelease: () => doneRef.current?.focus(),
  });
  useEffect(() => {
    if (back && document.activeElement === document.body) ref.current?.focus();
    // Only when it comes back, and never while the person is somewhere else.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A text field, for input methods and paste. What it gets is sent on and taken out at once.
  return (
    <textarea
      ref={ref}
      aria-label={t('takeover.surface')}
      aria-describedby={describedBy}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
      className="absolute inset-0 size-full cursor-default resize-none rounded-md bg-transparent text-transparent caret-transparent outline-none focus:ring-2 focus:ring-inset focus:ring-ring"
    />
  );
}
