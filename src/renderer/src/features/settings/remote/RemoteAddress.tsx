import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input } from '@/design-system/primitives';
import { SettingRow } from '../components/SettingRow';

export interface RemoteAddressProps {
  /** Row id from the settings index. */
  id: string;
  value: string | undefined;
  placeholder: string;
  /** The text as it is stored, or undefined when it cannot be. An empty text is `null`. */
  parse: (text: string) => string | null | undefined;
  /** Shown when `parse` refuses. */
  invalid: string;
  note?: ReactNode;
  /** Stores the text and answers whether the Core took it. */
  onSave: (value: string | null) => Promise<boolean>;
}

/** One text of the way in, saved with Enter or the button that a change brings: a half-typed address must not move Koda. */
export function RemoteAddress(props: RemoteAddressProps) {
  const { id, value, placeholder, parse, invalid, note, onSave } = props;
  const { t } = useTranslation('settings');
  const field = useId();
  const [draft, setDraft] = useState<string>();
  const [state, setState] = useState<'idle' | 'saving' | 'invalid'>('idle');
  const text = draft ?? value ?? '';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next = parse(text.trim());
    if (next === undefined) return setState('invalid');
    setState('saving');
    if (await onSave(next)) setDraft(undefined);
    setState('idle');
  };
  return (
    <SettingRow
      id={id}
      htmlFor={field}
      below={
        <div className="flex flex-col gap-2">
          <form
            noValidate
            className="flex items-center gap-2"
            onSubmit={(event) => void submit(event)}
          >
            <Input
              id={field}
              autoComplete="off"
              spellCheck={false}
              value={text}
              placeholder={placeholder}
              invalid={state === 'invalid'}
              aria-describedby={state === 'invalid' ? `${field}-note` : undefined}
              containerClassName="min-w-0 flex-1"
              onChange={(event) => {
                setDraft(event.target.value);
                setState('idle');
              }}
            />
            {text.trim() !== (value ?? '') && (
              <Button type="submit" size="sm" variant="secondary" loading={state === 'saving'}>
                {t('automations.saveAddress')}
              </Button>
            )}
          </form>
          {state === 'invalid' ? (
            <p id={`${field}-note`} role="alert" className="text-xs text-danger">
              {invalid}
            </p>
          ) : null}
          {note}
        </div>
      }
    />
  );
}
