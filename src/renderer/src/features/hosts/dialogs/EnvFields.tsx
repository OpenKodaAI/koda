import { Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, IconButton, Input } from '@/design-system/primitives';
import { MAX_ENV, type EnvRow } from '../lib/draft';

export interface EnvFieldsProps {
  rows: EnvRow[];
  invalid: boolean;
  onChange: (rows: EnvRow[]) => void;
}

/** Variables for everything Koda runs on the host. A secret one is typed once and never shown. */
export function EnvFields({ rows, invalid, onChange }: EnvFieldsProps) {
  const { t } = useTranslation('hosts');
  const patch = (index: number, next: Partial<EnvRow>) =>
    onChange(rows.map((row, at) => (at === index ? { ...row, ...next } : row)));
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium text-fg">{t('env.title')}</legend>
      {rows.map((row, index) => (
        <div key={index} className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={t('env.name', { number: index + 1 })}
            autoComplete="off"
            spellCheck={false}
            value={row.key}
            readOnly={row.stored}
            containerClassName="min-w-28 flex-1"
            className="font-mono text-xs"
            onChange={(event) => patch(index, { key: event.target.value })}
          />
          <Input
            aria-label={t('env.value', { number: index + 1 })}
            type={row.secret ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            value={row.value}
            placeholder={row.stored ? t('form.stored') : undefined}
            containerClassName="min-w-32 flex-2"
            className="font-mono text-xs"
            onChange={(event) => patch(index, { value: event.target.value })}
          />
          <Checkbox
            label={t('env.secret')}
            aria-label={t('env.secretOf', { number: index + 1 })}
            checked={row.secret}
            disabled={row.stored}
            onCheckedChange={(checked) => patch(index, { secret: checked === true })}
          />
          <IconButton
            size="sm"
            label={t('env.remove', { number: index + 1 })}
            onClick={() => onChange(rows.filter((_, at) => at !== index))}
          >
            <X strokeWidth={1.75} />
          </IconButton>
        </div>
      ))}
      {invalid ? (
        <p role="alert" className="text-xs text-danger">
          {t('invalid.env')}
        </p>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        className="self-start"
        icon={<Plus strokeWidth={1.75} />}
        disabled={rows.length >= MAX_ENV}
        onClick={() => onChange([...rows, { key: '', value: '', secret: false, stored: false }])}
      >
        {t('env.add')}
      </Button>
    </fieldset>
  );
}
