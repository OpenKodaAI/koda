import { useTranslation } from 'react-i18next';
import { Checkbox, Field, Input, Select } from '@/design-system/primitives';
import { publicHost, validTarget, type PostgresDraft, type TlsMode } from '../lib/postgres';

interface Props {
  draft: PostgresDraft;
  onChange: (next: PostgresDraft) => void;
}

export function PostgresFields({ draft, onChange }: Props) {
  const { t } = useTranslation('integrations');
  const { tls, host, port } = draft;
  const target = validTarget(draft);
  const edit = (patch: Partial<PostgresDraft>) =>
    onChange({ ...draft, ...patch, confirmed: false });
  return (
    <div className="flex flex-col gap-3">
      <Field label={t('database.tls')}>
        <Select<TlsMode>
          value={tls}
          onValueChange={(tls) => edit({ tls, host: '', port: '' })}
          options={[
            { value: 'verify-full', label: t('database.mode.verify-full') },
            { value: 'require', label: t('database.mode.require') },
            { value: 'disable', label: t('database.mode.disable') },
          ]}
        />
      </Field>
      <Field label={t('database.timeout')} hint={t('database.timeoutHint')}>
        <Input
          type="number"
          min={1}
          max={300}
          step={1}
          required
          value={draft.timeout}
          onChange={(event) => edit({ timeout: event.currentTarget.value })}
        />
      </Field>
      {tls !== 'verify-full' ? (
        <>
          <p role="status" className="text-sm text-warning">
            {t(`database.risk.${tls}`)}
          </p>
          <div className="grid grid-cols-3 items-start gap-2">
            <Field className="col-span-2" label={t('database.host')} hint={t('database.hostHint')}>
              <Input
                autoComplete="off"
                spellCheck={false}
                required
                maxLength={253}
                value={host}
                onChange={(event) => edit({ host: publicHost(event.currentTarget.value) })}
              />
            </Field>
            <Field label={t('database.port')}>
              <Input
                type="number"
                min={1}
                max={65535}
                step={1}
                required
                value={port}
                onChange={(event) => edit({ port: event.currentTarget.value })}
              />
            </Field>
          </div>
          <Checkbox
            checked={draft.confirmed}
            disabled={!target}
            onCheckedChange={(checked) => onChange({ ...draft, confirmed: checked === true })}
            label={
              target ? (
                <span className="break-all">{t('database.accept', { tls, host, port })}</span>
              ) : (
                t('database.enterTarget')
              )
            }
          />
        </>
      ) : null}
    </div>
  );
}
