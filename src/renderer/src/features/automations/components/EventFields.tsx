import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { BrandIcon } from '@/design-system/brands';
import { Combobox, Field, Input, Select, Skeleton } from '@/design-system/primitives';
import type { CoreAutomation, EventCatalogSource } from '@/services';
import {
  KODA_SOURCE,
  OPEN_SOURCES,
  resourceOf,
  useEventCatalog,
  useScopeOptions,
  useSourceAccounts,
} from '../data/use-event-sources';
import { eventKey, type AutomationDraft } from '../lib/draft';
import { DeliveryField } from './DeliveryField';
import { InstantDelivery } from './InstantDelivery';
import { PayloadRequestSwitch } from './PayloadRequestSwitch';
import { ScopeField } from './ScopeField';

type EventDraft = AutomationDraft['event'];

export interface EventFieldsProps {
  value: EventDraft;
  delivery: CoreAutomation['eventDelivery'];
  onChange: (event: EventDraft) => void;
}

const ANY = 'default';

/** Service → event → account → what to watch → how it arrives → filter (L18 §3.2, §5.7). */
export function EventFields({ value, delivery, onChange }: EventFieldsProps) {
  const { t } = useTranslation('automations');
  const id = useId();
  const { sources, ready, label } = useEventCatalog();
  const source = sources.find((row) => row.source === value.source);
  const accounts = useSourceAccounts(source);
  const accountId = value.accountId || accounts.find((row) => row.isDefault)?.id || accounts[0]?.id;
  const { options } = useScopeOptions(value.source, value.scopeKind, accountId);
  const set = (patch: Partial<EventDraft>) => onChange({ ...value, ...patch });
  const eventLabel = (name: string) => t(eventKey(value.source, name), { defaultValue: name });

  const pickEvent = (from: EventCatalogSource | undefined, name: string, more = {}) => {
    const scopeKind = from?.events.find((row) => row.name === name)?.scope ?? null;
    const same = scopeKind === value.scopeKind && Object.keys(more).length === 0;
    set({ ...more, event: name, scopeKind, ...(same ? {} : { scopeIds: [], query: '' }) });
  };
  const pickSource = (next: string) => {
    const from = sources.find((row) => row.source === next);
    pickEvent(from, from?.events[0]?.name ?? '', { source: next, accountId: '', delivery: 'auto' });
  };

  if (!ready) return <Skeleton className="h-16 w-full" />;
  const fields = source?.events.find((row) => row.name === value.event)?.fields ?? [];
  const names = source?.events.map((row) => row.name) ?? [];
  const eventNames = names.includes(value.event) || !value.event ? names : [...names, value.event];

  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('form.integration')} htmlFor={`${id}-integration`}>
          <Combobox
            id={`${id}-integration`}
            value={value.source}
            onValueChange={pickSource}
            searchPlaceholder={t('form.search')}
            emptyText={t('form.noMatch')}
            options={sources.map((row) => ({
              value: row.source,
              label: label(row.source),
              description: row.needs ? t(`needs.${row.needs}Short`) : undefined,
              icon:
                row.source === KODA_SOURCE ? undefined : (
                  <BrandIcon brand={row.source} label={null} />
                ),
            }))}
          />
        </Field>
        <Field label={t('form.event')} htmlFor={`${id}-event`}>
          <Select
            id={`${id}-event`}
            value={value.event}
            onValueChange={(name) => pickEvent(source, name)}
            options={eventNames.map((name) => ({ value: name, label: eventLabel(name) }))}
          />
        </Field>
      </div>
      {OPEN_SOURCES.includes(value.source) ? (
        <Field label={t('form.eventName')} hint={t('form.eventNameHint')} htmlFor={`${id}-name`}>
          <Input
            id={`${id}-name`}
            value={value.event}
            className="font-mono"
            onChange={(event) => set({ event: event.target.value })}
          />
        </Field>
      ) : null}
      {accounts.length > 0 ? (
        <Field label={t('form.account')} htmlFor={`${id}-account`}>
          <Select
            id={`${id}-account`}
            value={value.accountId || ANY}
            onValueChange={(next) =>
              set({ accountId: next === ANY ? '' : next, scopeIds: [], query: '' })
            }
            options={[
              { value: ANY, label: t('form.accountDefault') },
              ...accounts.map((account) => ({ value: account.id, label: account.label })),
            ]}
          />
        </Field>
      ) : null}
      {value.scopeKind ? (
        <ScopeField
          source={value.source}
          kind={value.scopeKind}
          accountId={accountId}
          ids={value.scopeIds}
          query={value.query}
          onChange={set}
        />
      ) : null}
      {source && value.source !== KODA_SOURCE ? (
        <DeliveryField
          source={source}
          value={value.delivery}
          current={delivery}
          onChange={(next) => set({ delivery: next })}
        />
      ) : null}
      {source?.paths.webhook && accountId && value.delivery !== 'poll' ? (
        <InstantDelivery
          source={value.source}
          name={label(value.source)}
          accountId={accountId}
          watched={(value.scopeKind ? value.scopeIds : [undefined]).flatMap((scopeId) => {
            const resource = resourceOf(value.source, value.scopeKind, scopeId);
            const name = options?.find((row) => row.id === scopeId)?.label ?? scopeId;
            return resource ? [{ resource, label: name ?? label(value.source) }] : [];
          })}
        />
      ) : null}
      <Field
        label={t('form.filter')}
        hint={
          fields.length > 0
            ? t('form.filterFields', { fields: fields.join(', ') })
            : t('form.filterHint')
        }
        optional
        optionalLabel={t('common:optional')}
        htmlFor={`${id}-filter`}
      >
        <Input
          id={`${id}-filter`}
          value={value.filter}
          onChange={(event) => set({ filter: event.target.value })}
          placeholder={t('form.filterPlaceholder')}
          className="font-mono"
        />
      </Field>
      <PayloadRequestSwitch
        kind="event"
        checked={value.payloadIsRequest}
        onChange={(payloadIsRequest) => set({ payloadIsRequest })}
      />
    </>
  );
}
