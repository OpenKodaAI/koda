import { Mic, Square } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton, Popover, RingProgress } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { formatPercent } from '@/shared/lib/format';
import { useLocalModel } from '../lib/use-local-model';
import type { Dictation } from '../lib/use-dictation';
import { DictationSetup } from './DictationSetup';

/**
 * Dictation. It is always a button: without a way to transcribe its press says what is missing, and
 * never sends a person to another page without a word (R5934).
 */
export function VoiceButton({ voice, disabled = false }: { voice: Dictation; disabled?: boolean }) {
  const { t } = useTranslation('voice');
  const [open, setOpen] = useState(false);
  const recording = !!voice.recording;
  const missing = voice.supported && !recording && (!voice.available || open);
  const { progress } = useLocalModel(missing);

  if (missing)
    return (
      <Popover
        open={open}
        onOpenChange={setOpen}
        label={t('setup.title')}
        side="top"
        align="end"
        className="w-80 max-w-[calc(100vw-2rem)]"
        trigger={
          <IconButton
            label={
              progress === undefined
                ? t('button.dictate')
                : t('button.downloading', { percent: formatPercent(progress) })
            }
            disabled={disabled}
          >
            {progress === undefined ? (
              <Mic strokeWidth={1.75} />
            ) : (
              <RingProgress value={progress} warnAt={2} criticalAt={2} />
            )}
          </IconButton>
        }
      >
        <DictationSetup
          ready={voice.available}
          onClose={() => setOpen(false)}
          onStart={() => {
            setOpen(false);
            voice.start();
          }}
        />
      </Popover>
    );
  return (
    <IconButton
      label={t(
        recording ? 'button.stop' : voice.supported ? 'button.dictate' : 'button.unsupported',
      )}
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
