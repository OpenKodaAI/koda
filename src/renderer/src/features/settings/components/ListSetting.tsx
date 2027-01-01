import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, Input } from '@/design-system/primitives';
import { SettingRow } from './SettingRow';

export interface ListSettingProps {
  /** Row id; its label names the list and the field. */
  id: string;
  items: readonly string[] | undefined;
  max: number;
  placeholder: string;
  /** Why the text cannot be added, or undefined when it can. */
  problem?: (text: string) => string | undefined;
  /** Stores the whole list and answers whether the Core took it. */
  onSave: (items: string[]) => Promise<boolean>;
}

/** A list of paths or patterns: one line each with Remove, and a field that adds one. */
export function ListSetting({ id, items, max, placeholder, problem, onSave }: ListSettingProps) {
  const { t } = useTranslation('settings');
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const label = t(`rows.${id}.label`);

  const save = async (next: string[]) => {
    setSaving(true);
    const saved = await onSave(next);
    setSaving(false);
    return saved;
  };
  const add = async () => {
    const value = text.trim();
    if (!items || !value || saving) return;
    const why = items.includes(value)
      ? t('list.duplicate')
      : items.length >= max
        ? t('list.full', { max })
        : problem?.(value);
    setError(why);
    if (!why && (await save([...items, value]))) setText('');
  };

  return (
    <SettingRow
      id={id}
      below={
        items === undefined ? (
          <p className="text-xs text-fg-muted">{t('query.unavailable')}</p>
        ) : (
          <div className="flex flex-col gap-2">
            {items.length ? (
              <ul aria-label={label} className="flex flex-col gap-1">
                {items.map((item) => (
                  <li key={item} className="flex min-h-control-sm items-center gap-2">
                    <span className="min-w-0 flex-1 font-mono text-xs break-all text-fg-secondary">
                      {item}
                    </span>
                    <IconButton
                      size="sm"
                      label={t('list.remove', { item })}
                      disabled={saving}
                      onClick={() => void save(items.filter((other) => other !== item))}
                    >
                      <X strokeWidth={1.75} />
                    </IconButton>
                  </li>
                ))}
              </ul>
            ) : null}
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void add();
              }}
            >
              <Input
                size="sm"
                value={text}
                placeholder={placeholder}
                aria-label={t('list.field', { label })}
                aria-describedby={error ? `list-${id}-error` : undefined}
                invalid={Boolean(error)}
                autoComplete="off"
                spellCheck={false}
                containerClassName="flex-1 font-mono"
                onChange={(event) => {
                  setText(event.target.value);
                  setError(undefined);
                }}
              />
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                icon={<Plus strokeWidth={1.75} />}
                disabled={!text.trim() || saving}
              >
                {t('list.add')}
              </Button>
            </form>
            {error ? (
              <p id={`list-${id}-error`} role="alert" className="text-xs text-danger">
                {error}
              </p>
            ) : null}
          </div>
        )
      }
    />
  );
}
