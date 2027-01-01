import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Input } from '@/design-system/primitives';
import { useCommand } from '@/services/data/hooks';
import type { OutputOf } from '@/services/procedures';

type Settings = OutputOf<'bridge.pairings'>['settings'];

const NAME = /^[a-z0-9_]{1,512}$/;
const LANGUAGE = /^[a-z]{2,3}(_[A-Z]{2})?$/;

/** What answers a person after 24 hours. Without one the reply waits (R4303). */
export function WhatsappTemplate({ settings }: { settings: Settings }) {
  const { t } = useTranslation('integrations');
  const id = useId();
  const { whatsappTemplate: saved, accountId } = settings;
  /** What was typed; a field that nobody touched shows what is saved. */
  const [typed, setTyped] = useState<{ name?: string; language?: string }>({});
  const name = typed.name ?? saved?.name ?? '';
  const language = typed.language ?? saved?.language ?? '';
  const [invalid, setInvalid] = useState(false);
  const { run, state } = useCommand('bridge.setSettings');
  const none = name.trim() === '' && language.trim() === '';
  const save = async () => {
    const next = { name: name.trim(), language: language.trim() };
    const wrong = !none && !(NAME.test(next.name) && LANGUAGE.test(next.language));
    setInvalid(wrong);
    if (wrong || state === 'pending') return;
    if (!(await run({ accountId, whatsappTemplate: none ? null : next }))) return;
    // What was typed while the save was on its way is not in what was sent, and stays.
    setTyped((now) => (now.name === typed.name && now.language === typed.language ? {} : now));
  };
  const dirty = name.trim() !== (saved?.name ?? '') || language.trim() !== (saved?.language ?? '');
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h4 className="font-medium">{t('bridge.template')}</h4>
      <p className="text-xs text-fg-muted">
        {t(saved ? 'bridge.templateHint' : 'bridge.templateNone')}
      </p>
      <div className="grid grid-cols-[1fr_7rem] gap-3">
        <Field label={t('bridge.templateName')} htmlFor={`${id}-name`}>
          <Input
            id={`${id}-name`}
            value={name}
            spellCheck={false}
            placeholder="follow_up"
            onChange={(event) => setTyped((now) => ({ ...now, name: event.target.value }))}
          />
        </Field>
        <Field label={t('bridge.templateLanguage')} htmlFor={`${id}-language`}>
          <Input
            id={`${id}-language`}
            value={language}
            spellCheck={false}
            placeholder="pt_BR"
            onChange={(event) => setTyped((now) => ({ ...now, language: event.target.value }))}
          />
        </Field>
      </div>
      {invalid ? (
        <p role="alert" className="text-xs text-danger">
          {t('bridge.templateInvalid')}
        </p>
      ) : null}
      <Button
        type="submit"
        size="sm"
        className="self-start"
        disabled={!dirty}
        loading={state === 'pending'}
      >
        {t('common:actions.save')}
      </Button>
    </form>
  );
}
