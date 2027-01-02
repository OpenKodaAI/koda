import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingSelect } from './SettingSelect';
import type { VoiceSetup } from './use-voice-settings';

type Language = Exclude<VoiceSetup['language'], 'auto'>;
/** The languages of the contract: a missing or a wrong one does not compile. */
const LANGUAGES = {
  ...{ pt: 1, en: 1, es: 1, fr: 1, de: 1, it: 1, nl: 1, pl: 1, ru: 1, uk: 1, sv: 1, da: 1, no: 1 },
  ...{ fi: 1, cs: 1, ro: 1, hu: 1, el: 1, tr: 1, ca: 1, id: 1, vi: 1, ja: 1, ko: 1, zh: 1, ar: 1 },
  ...{ he: 1, hi: 1 },
} satisfies Record<Language, 1>;

/** The language that a person speaks. Without a choice it is found in each recording. */
export function DictationLanguage({ value }: { value: VoiceSetup['language'] }) {
  const { t, i18n } = useTranslation('settings');
  const options = useMemo(() => {
    const names = new Intl.DisplayNames([i18n.language], { type: 'language' });
    return Object.keys(LANGUAGES)
      .map((code) => {
        const name = names.of(code) ?? code;
        return {
          value: code,
          label: name.charAt(0).toLocaleUpperCase(i18n.language) + name.slice(1),
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label, i18n.language));
  }, [i18n.language]);
  return (
    <SettingSelect
      id="dictationLanguage"
      settingKey="voice.dictationLanguage"
      value={value}
      options={[{ value: 'auto', label: t('voice.languageAuto') }, ...options]}
    />
  );
}
