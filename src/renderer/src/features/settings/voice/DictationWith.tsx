import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { HEARING_BRANDS } from './brands';
import { SettingSelect } from './SettingSelect';
import type { useVoiceSettings, VoiceSetup } from './use-voice-settings';

export interface DictationWithProps {
  setup: VoiceSetup;
  names: Pick<ReturnType<typeof useVoiceSettings>, 'nameOf' | 'routeName'>;
  disabled: boolean;
}

/** What turns speech into text: the way that a person chose, and the one that is used now. */
export function DictationWith({ setup, names, disabled }: DictationWithProps) {
  const { t } = useTranslation('settings');
  const { route, models } = setup;
  // A model whose provider is gone stays in the list while it is the choice.
  const listed = ['auto', 'local', ...models].includes(setup.with)
    ? models
    : [...models, setup.with as VoiceSetup['models'][number]];
  const options = [
    { value: 'auto', label: t('voice.auto'), description: t('voice.autoHint') },
    { value: 'local', label: t('voice.local'), description: t('voice.localHint') },
    ...listed.map((id) => {
      const name = names.nameOf(id);
      return {
        value: id as string,
        label: name?.model ?? t('voice.gone'),
        description: name?.provider,
      };
    }),
  ];
  const now = names.routeName();
  return (
    <SettingSelect
      id="dictationWith"
      settingKey="voice.dictationWith"
      value={setup.with}
      options={options}
      disabled={disabled}
      detail={
        route
          ? t('voice.now', {
              way: now ? [now.model, now.provider].filter(Boolean).join(', ') : t('voice.local'),
            })
          : t('voice.nothing')
      }
      below={
        models.length === 0 ? (
          <p className="text-sm text-fg-muted">
            {t('voice.noProvider', { brands: HEARING_BRANDS.join(', ') })}{' '}
            <Link to="/providers" className="text-fg underline underline-offset-2">
              {t('voice.connect')}
            </Link>
          </p>
        ) : null
      }
    />
  );
}
