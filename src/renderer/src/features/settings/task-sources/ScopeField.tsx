import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Combobox, Field, Input } from '@/design-system/primitives';
import { useQuery } from '@/services';
import { SourceNotice } from './SourceNotice';
import type { TrackerAccount } from './use-trackers';

export interface ScopeFieldProps {
  account: TrackerAccount;
  value: string;
  onChange: (id: string) => void;
  /** A choice from the list is looked up at once; typed text on Enter. */
  onLook: (id: string) => void;
}

/** The team or project: picked from what the account can see, or typed as an id or key. */
export function ScopeField({ account, value, onChange, onLook }: ScopeFieldProps) {
  const { t } = useTranslation('settings');
  const { source, id: accountId } = account;
  const scopes = useQuery('taskSources.scopes', { source, accountId });
  const [typing, setTyping] = useState(false);
  const kind = source === 'jira' ? 'project' : 'team';
  const label = t(`taskSources.dialog.${kind}`);
  const options = (scopes.data ?? []).map((scope) => ({
    value: scope.id,
    label: scope.name,
    ...(scope.key ? { description: scope.key } : {}),
  }));

  if (scopes.status === 'loading')
    return (
      <p role="status" className="text-sm text-fg-muted">
        {t('taskSources.dialog.checking')}
      </p>
    );
  if (options.length > 0 && !typing)
    return (
      <div className="flex flex-col items-start gap-2">
        <Field label={label} className="w-full">
          <Combobox
            value={value}
            options={options}
            placeholder={t(`taskSources.dialog.${kind}Pick`)}
            searchPlaceholder={t('taskSources.fields.searchScopes')}
            emptyText={t('taskSources.fields.none')}
            onValueChange={(id) => {
              onChange(id);
              onLook(id);
            }}
          />
        </Field>
        <Button size="sm" variant="ghost" onClick={() => setTyping(true)}>
          {t('taskSources.dialog.type')}
        </Button>
      </div>
    );
  return (
    <>
      <Field label={label} hint={t(`taskSources.dialog.${kind}Hint`)}>
        <Input
          value={value}
          maxLength={256}
          spellCheck={false}
          autoFocus={typing}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') onLook(value);
          }}
        />
      </Field>
      {scopes.status === 'error' ? (
        <SourceNotice
          error={scopes.error}
          account={{ source, accountId }}
          onRetry={() => void scopes.refetch()}
        />
      ) : null}
    </>
  );
}
