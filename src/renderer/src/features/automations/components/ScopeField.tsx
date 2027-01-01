import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox, Field, Input, Skeleton, TagInput } from '@/design-system/primitives';
import type { EventScopeKind } from '@/services';
import { useScopeOptions } from '../data/use-event-sources';

export interface ScopeFieldProps {
  source: string;
  kind: EventScopeKind;
  accountId: string | undefined;
  ids: string[];
  query: string;
  onChange: (scope: { scopeIds?: string[]; query?: string }) => void;
}

/** What the trigger watches: a list where Koda knows it, else the ids of the service as typed. */
export function ScopeField({ source, kind, accountId, ids, query, onChange }: ScopeFieldProps) {
  const { t } = useTranslation('automations');
  const id = useId();
  const { options, loading } = useScopeOptions(source, kind, accountId);
  const label = t(`form.scope.${kind}`);
  const known = options ?? [];
  // A repository that is gone stays visible, so the person can take it out.
  const rows = [
    ...known,
    ...ids
      .filter((one) => !known.some((row) => row.id === one))
      .map((one) => ({ id: one, label: one })),
  ];

  return (
    <>
      {options === null ? (
        <Field label={label} hint={t(`form.scope.${kind}Hint`)} htmlFor={id}>
          <TagInput
            id={id}
            value={ids}
            max={20}
            onValueChange={(scopeIds) => onChange({ scopeIds })}
            removeLabel={(tag) => t('form.scope.remove', { name: tag })}
          />
        </Field>
      ) : (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-sm font-medium">{label}</legend>
          {loading ? <Skeleton className="h-8 w-full" /> : null}
          {!loading && rows.length === 0 ? (
            <p className="text-xs text-fg-muted">{t('form.scope.empty')}</p>
          ) : null}
          <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto">
            {rows.map((row) => (
              <Checkbox
                key={row.id}
                label={row.label}
                checked={ids.includes(row.id)}
                onCheckedChange={(on) =>
                  onChange({
                    scopeIds: on ? [...ids, row.id] : ids.filter((one) => one !== row.id),
                  })
                }
              />
            ))}
          </div>
          <p className="text-xs text-fg-muted">
            {ids.length === 0 ? t('form.scope.all') : t('form.scope.count', { count: ids.length })}
          </p>
        </fieldset>
      )}
      {source === 'gmail' ? (
        <Field
          label={t('form.scope.query')}
          optional
          optionalLabel={t('common:optional')}
          htmlFor={`${id}-query`}
        >
          <Input
            id={`${id}-query`}
            value={query}
            placeholder="from:billing@example.com"
            className="font-mono"
            onChange={(event) => onChange({ query: event.target.value })}
          />
        </Field>
      ) : null}
    </>
  );
}
