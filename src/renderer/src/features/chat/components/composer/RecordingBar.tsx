import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from '@/design-system/primitives';
import type { Dictation } from './use-dictation';

export function DictationStatus({ voice }: { voice: Dictation }) {
  const { t } = useTranslation('chat');
  if (!voice.status) return null;
  return (
    <div
      role={voice.status === 'request' || voice.status === 'transcribe' ? 'status' : 'alert'}
      className="flex items-center justify-between gap-2 px-3 pt-2 text-xs text-fg-secondary"
    >
      {t('dictation.' + voice.status)}
      {voice.retryable ? (
        <Button variant="ghost" size="sm" onClick={voice.retry}>
          {t('dictation.retry')}
        </Button>
      ) : null}
      <IconButton label={t('composer.cancelRecording')} size="sm" onClick={voice.cancel}>
        <X />
      </IconButton>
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
  const { t } = useTranslation('chat');
  const { levels, seconds } = recording;
  return (
    <div
      className="flex h-11 items-center gap-3"
      role="status"
      aria-label={t('composer.recording')}
    >
      <IconButton label={t('composer.cancelRecording')} size="sm" onClick={onCancel}>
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
