import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Textarea } from '@/design-system/primitives';
import { DictationStatus, RecordingBar, useDictation, VoiceButton } from '@/features/voice';
import { SettingRow } from '../components/SettingRow';

/** A place to speak and to read what Koda understood, before a conversation needs it. */
export function TryDictation() {
  const { t } = useTranslation('settings');
  const [text, setText] = useState('');
  const voice = useDictation((words) => setText((now) => (now ? now + ' ' + words : words)));
  return (
    <SettingRow
      id="tryDictation"
      below={
        <div className="flex flex-col gap-2">
          {voice.recording ? (
            <RecordingBar recording={voice.recording} onCancel={voice.cancel} />
          ) : null}
          <DictationStatus voice={voice} />
          <Textarea
            rows={2}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={t('voice.tryHint')}
            aria-label={t('rows.tryDictation.label')}
          />
        </div>
      }
    >
      <VoiceButton voice={voice} />
    </SettingRow>
  );
}
