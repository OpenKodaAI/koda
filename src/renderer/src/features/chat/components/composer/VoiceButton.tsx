import { Mic, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button, IconButton, Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import type { Dictation } from './use-dictation';

/** Dictation. Without a model that can transcribe, the same place leads to where one is connected. */
export function VoiceButton({ voice, disabled }: { voice: Dictation; disabled: boolean }) {
  const { t } = useTranslation('chat');
  const recording = !!voice.recording;
  if (!voice.available && !recording) {
    const label = t('dictation.connect');
    return (
      <Tooltip content={label}>
        <Button variant="ghost" size="md" asChild className="w-control-md px-0 text-fg-muted">
          <Link to="/settings/providers" aria-label={label}>
            <Mic strokeWidth={1.75} className="size-4" />
          </Link>
        </Button>
      </Tooltip>
    );
  }
  return (
    <IconButton
      label={
        recording
          ? t('composer.stopRecording')
          : t(voice.supported ? 'composer.voice' : 'dictation.unsupported')
      }
      disabled={!recording && (disabled || !voice.supported)}
      onClick={voice.toggle}
      active={recording}
      className={cn(recording && 'text-danger hover:text-danger')}
    >
      {recording ? (
        <Square strokeWidth={0} className="size-3 fill-current" />
      ) : (
        <Mic strokeWidth={1.75} />
      )}
    </IconButton>
  );
}
