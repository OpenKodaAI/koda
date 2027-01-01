import { AudioLines, ChevronDown, Pause, Play } from 'lucide-react';
import { useBlobUrl } from '@/services';
import { useMemo, useRef, useState } from 'react';
import { Collapse } from '@/design-system/motion';
import { cn } from '@/shared/lib/cn';
import { BlockCard } from '../BlockCard';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { audioCaptions, formatAudioTime, nextSpeed, type Speed } from './audio';
import { Waveform } from './Waveform';

export interface AudioBlockProps {
  block: BlockOf<'audio'>;
}

export function AudioBlock({ block }: AudioBlockProps) {
  const ref = block.blobId ? 'koda-blob://' + block.blobId : block.src;
  return <AudioPlayer key={ref} block={block} reference={ref} />;
}

function AudioPlayer({ block, reference }: { block: BlockOf<'audio'>; reference?: string }) {
  const { t } = useBlocksT();
  const { status, url } = useBlobUrl(reference);
  const audio = useRef<HTMLAudioElement>(null);
  const [duration, setDuration] = useState(block.durationSeconds);
  const [position, setPosition] = useState(0);
  const [active, setActive] = useState(false);
  const [failed, setFailed] = useState(false);
  const [speed, setSpeed] = useState<Speed>(1);
  const [showTranscript, setShowTranscript] = useState(false);
  const captions = useMemo(
    () => audioCaptions(block.transcript, duration),
    [block.transcript, duration],
  );
  const available = !!url && !failed;
  const toggle = () => {
    const player = audio.current;
    if (!player || !available) return;
    if (active) {
      player.pause();
      return;
    }
    if (player.ended) player.currentTime = 0;
    void player.play().catch(() => setFailed(true));
  };
  const seek = (seconds: number) => {
    if (!audio.current || !available) return;
    audio.current.currentTime = seconds;
    setPosition(seconds);
  };
  const faster = () => {
    if (!audio.current || !available) return;
    const next = nextSpeed(speed);
    audio.current.playbackRate = next;
    setSpeed(next);
  };
  const time = `${formatAudioTime(position)} / ${formatAudioTime(duration)}`;

  return (
    <BlockCard narrow className="p-3">
      {url ? (
        <audio
          ref={audio}
          src={url}
          preload="metadata"
          onPlay={() => setActive(true)}
          onPause={() => setActive(false)}
          onEnded={() => setActive(false)}
          onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
          onDurationChange={(e) => {
            const n = e.currentTarget.duration;
            if (Number.isFinite(n) && n > 0) setDuration(n);
          }}
          onError={() => {
            setActive(false);
            setFailed(true);
          }}
        >
          <track kind="captions" src={captions} />
        </audio>
      ) : null}
      {!reference || failed || status === 'error' ? (
        <p role="alert" className="text-xs text-fg-muted">
          {t('audio.unavailable')}
        </p>
      ) : null}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={toggle}
          disabled={!available}
          aria-label={active ? t('audio.pause') : t('audio.play')}
          aria-pressed={active}
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg shadow-sm transition-[background-color,transform] duration-(--duration-fast) hover:bg-accent-hover active:scale-[0.94]"
        >
          {active ? (
            <Pause strokeWidth={1.75} className="size-4" fill="currentColor" />
          ) : (
            <Play strokeWidth={1.75} className="ml-0.5 size-4" fill="currentColor" />
          )}
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-1.5 text-xs">
            <AudioLines strokeWidth={1.75} className="size-3.5 text-fg-muted" aria-hidden />
            <span className="truncate font-medium text-fg-secondary">{block.title}</span>
            <span className="ml-auto shrink-0 text-fg-muted tabular">{time}</span>
          </div>
          <Waveform
            bars={block.waveform}
            position={position}
            duration={duration}
            onSeek={seek}
            disabled={!available || duration <= 0}
            label={t('audio.seek')}
            valueText={time}
          />
        </div>
        <button
          type="button"
          onClick={faster}
          disabled={!available}
          aria-label={t('audio.speed', { speed })}
          className="h-control-sm w-10 shrink-0 rounded-sm border border-line text-xs font-medium text-fg-secondary tabular transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
        >
          {speed}×
        </button>
      </div>
      {block.transcript ? (
        <div className="mt-2 border-t border-line pt-2">
          <button
            type="button"
            aria-expanded={showTranscript}
            onClick={() => setShowTranscript((value) => !value)}
            className="flex items-center gap-1 rounded-sm text-xs font-medium text-fg-muted transition-colors hover:text-fg"
          >
            {showTranscript ? t('audio.hideTranscript') : t('audio.showTranscript')}
            <ChevronDown
              strokeWidth={1.75}
              aria-hidden
              className={cn(
                'size-3.5 transition-transform duration-(--duration-base)',
                showTranscript && 'rotate-180',
              )}
            />
          </button>
          <Collapse open={showTranscript}>
            <p className="pt-1.5 text-sm leading-relaxed text-fg-secondary">{block.transcript}</p>
          </Collapse>
        </div>
      ) : null}
    </BlockCard>
  );
}
