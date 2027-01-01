import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input } from '@/design-system/primitives';
import { isValidationError } from '@/services';
import { SettingRow } from '../components/SettingRow';
import { writeSettings } from '../lib/core-settings';

const KEY = 'automations.webhookBaseUrl';

/** An origin over https without a path, as the registry asks for (L18 §5.5). */
function originOf(text: string): string | undefined {
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && url.pathname === '/' && !url.search && !url.hash
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

/** The public address of a tunnel to this computer. Empty means that nothing outside reaches it. */
export function WebhookAddress({ value, disabled }: { value: string | null; disabled: boolean }) {
  const { t } = useTranslation('settings');
  const [draft, setDraft] = useState<string>();
  const [state, setState] = useState<'idle' | 'saving' | 'invalid'>('idle');
  const text = draft ?? value ?? '';
  const dirty = text.trim() !== (value ?? '');
  const save = async () => {
    const typed = text.trim();
    const next = typed === '' ? null : originOf(typed);
    if (next === undefined) return setState('invalid');
    setState('saving');
    try {
      await writeSettings({ [KEY]: next });
      setDraft(undefined);
      setState('idle');
    } catch (error) {
      setState(isValidationError(error) ? 'invalid' : 'idle');
    }
  };
  return (
    <SettingRow
      id="webhookBaseUrl"
      htmlFor="webhook-base-url"
      below={
        <form
          noValidate
          className="flex flex-col gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="webhook-base-url"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              value={text}
              disabled={disabled}
              placeholder={t('automations.addressPlaceholder')}
              invalid={state === 'invalid'}
              aria-describedby="webhook-base-url-note"
              containerClassName="min-w-48 flex-1"
              onChange={(event) => {
                setDraft(event.target.value);
                setState('idle');
              }}
            />
            {dirty && (
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                disabled={disabled}
                loading={state === 'saving'}
              >
                {t('automations.saveAddress')}
              </Button>
            )}
          </div>
          <p
            id="webhook-base-url-note"
            role={state === 'invalid' ? 'alert' : undefined}
            className={state === 'invalid' ? 'text-xs text-danger' : 'text-xs text-fg-muted'}
          >
            {t(
              state === 'invalid'
                ? 'automations.addressInvalid'
                : value
                  ? 'automations.addressSet'
                  : 'automations.addressMissing',
            )}
          </p>
        </form>
      }
    />
  );
}
