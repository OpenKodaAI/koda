import { KeyRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Field, Input } from '@/design-system/primitives';
import { defaultBaseUrl, isLocalBrand } from '../lib/catalog';
import type { useKeyInput } from '../lib/key-input';
import type { ProviderChoice } from './ProviderPickerGrid';

/** Name and base URL; the key is never part of the draft (`key` reads the uncontrolled field). */
export interface AddProviderDraft {
  name: string;
  baseUrl: string;
}

export interface AddProviderFormProps {
  choice: ProviderChoice;
  draft: AddProviderDraft;
  onChange: (draft: AddProviderDraft) => void;
  onSubmit: () => void;
  /** The key field's callback ref and change handler (`useKeyInput`). */
  attachKey: ReturnType<typeof useKeyInput>['attach'];
  onKeyChange: ReturnType<typeof useKeyInput>['onChange'];
}

/** Step 2: name, base URL and key, depending on the kind of provider. */
export function AddProviderForm({
  choice,
  draft,
  onChange,
  onSubmit,
  attachKey,
  onKeyChange,
}: AddProviderFormProps) {
  const { t } = useTranslation('providers');
  const set = (patch: Partial<AddProviderDraft>) => onChange({ ...draft, ...patch });
  const catalog = choice.kind === 'catalog';

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {!catalog ? (
        <Field label={t('add.name')}>
          <Input
            autoFocus
            value={draft.name}
            onChange={(event) => set({ name: event.target.value })}
          />
        </Field>
      ) : null}
      {choice.kind !== 'local' && !(catalog && isLocalBrand(choice.provider.brand)) ? (
        <Field
          label={t('connection.apiKey')}
          hint={t('add.keyHint')}
          optional={!catalog}
          optionalLabel={t('common:optional')}
        >
          <Input
            ref={attachKey}
            autoFocus={catalog}
            type="password"
            autoComplete="off"
            spellCheck={false}
            onChange={onKeyChange}
            placeholder={t('connection.pasteKey')}
            leading={<KeyRound strokeWidth={1.75} className="size-3.5" />}
            className="font-mono"
          />
        </Field>
      ) : null}
      <Field
        label={t('connection.baseUrl')}
        optional={catalog}
        optionalLabel={t('common:optional')}
        hint={choice.kind === 'local' ? t('local.baseUrlHint') : undefined}
      >
        <Input
          value={draft.baseUrl}
          spellCheck={false}
          placeholder={catalog ? defaultBaseUrl(choice.provider.brand) : 'https://llm.acme.dev/v1'}
          onChange={(event) => set({ baseUrl: event.target.value })}
          className="font-mono text-xs"
        />
      </Field>
      <button type="submit" hidden aria-hidden tabIndex={-1} />
    </form>
  );
}
