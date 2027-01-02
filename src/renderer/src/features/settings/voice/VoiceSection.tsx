import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { stopReading } from '@/features/voice';
import { useDataLayer } from '@/services';
import { QueryNotice } from '../components/QueryNotice';
import { SettingGroup } from '../components/SettingGroup';
import { DictationLanguage } from './DictationLanguage';
import { DictationWith } from './DictationWith';
import { Microphone } from './Microphone';
import { ReadAloud } from './ReadAloud';
import { SpeechModel } from './SpeechModel';
import { TryDictation } from './TryDictation';
import { useVoiceSettings } from './use-voice-settings';

/** A model that the list does not have yet is called what its provider calls it. */
const slugOf = (id: string) => id.slice(id.indexOf(':') + 1);

/** Settings → Providers → Voice: speaking to Koda, and Koda speaking (L14 §5.5). */
export function VoiceSection() {
  const { t } = useTranslation('settings');
  const atComputer = useDataLayer().target !== 'pwa';
  const voice = useVoiceSettings();
  const setup = voice.setup.data;
  useEffect(() => stopReading, []);
  if (!setup)
    return (
      <SettingGroup id="dictation">
        <QueryNotice query={voice.setup} />
      </SettingGroup>
    );
  const speaker = setup.speech && (voice.nameOf(setup.speech) ?? { model: slugOf(setup.speech) });
  return (
    <>
      <SettingGroup id="dictation" description={t('voice.about')}>
        <DictationWith setup={setup} names={voice} disabled={!atComputer} />
        <SpeechModel />
        <DictationLanguage value={setup.language} />
        <Microphone />
        <TryDictation />
      </SettingGroup>
      <SettingGroup id="readAloud">
        <ReadAloud
          model={speaker ? Object.values(speaker).filter(Boolean).join(', ') : undefined}
        />
      </SettingGroup>
    </>
  );
}
