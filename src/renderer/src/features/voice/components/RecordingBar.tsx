import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from '@/design-system/primitives';
import { runCommand } from '@/services';
import type { Dictation } from '../lib/use-dictation';

/** What became of a dictation, with the next step where there is one (L14 §5.5.2). */
export function DictationStatus({ voice }: { voice: Dictation }) {
  const { t } = useTranslation('voice');
  const { status, place } = voice;
  if (!status) return null;
  const waiting = status === 'request' || status === 'transcribe';
  const settings = status === 'refused' && (place === 'mac' || place === 'win');
  return (
    <div
      role={waiting ? 'status' : 'alert'}
      className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2 text-sm text-fg-secondary"
    >
      <span className="min-w-0 flex-1 basis-60">
        {t(status === 'refused' ? `status.refused.${place}` : `status.${status}`)}
      </span>
      <span className="flex items-center gap-1">
        {settings ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              void runCommand('voice.allowMicrophone', { action: 'settings' }).catch(
                () => undefined,
              )
            }
          >
            {t(`openSettings.${place}`)}
          </Button>
        ) : null}
        {voice.retryable ? (
          <Button variant="ghost" size="sm" onClick={voice.retry}>
            {t('status.retry')}
          </Button>
        ) : null}
        <IconButton
          label={t(voice.busy ? 'bar.discard' : 'common:actions.close')}
          size="sm"
          onClick={voice.cancel}
        >
          <X />
        </IconButton>
      </span>
    </div>
  );
}

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function RecordingBar({
  recording,
  onCancel,
}: {
  recording: NonNullable<Dictation['recording']>;
  onCancel: () => void;
}) {
  const { t } = useTranslation('voice');
  const { levels, seconds } = recording;
  return (
    <div className="flex h-11 items-center gap-3" role="status" aria-label={t('bar.recording')}>
      <IconButton label={t('bar.discard')} size="sm" onClick={onCancel}>
        <X strokeWidth={1.75} />
      </IconButton>
      <span
        className="size-2 shrink-0 animate-pulse-soft rounded-full bg-danger-mark"
        aria-hidden
      />
      <div className="flex h-8 min-w-0 flex-1 items-center gap-0.75 overflow-hidden" aria-hidden>
        {levels.map((level, index) => (
          <span
            key={index}
            className="w-0.75 shrink-0 rounded-full bg-fg-secondary transition-[height] duration-(--duration-fast) ease-out"
            style={{ height: `${Math.round(level * 100)}%`, opacity: 0.35 + level * 0.65 }}
          />
        ))}
      </div>
      <span className="w-10 shrink-0 text-right text-sm text-fg-secondary tabular">
        {clock(seconds)}
      </span>
    </div>
  );
}
