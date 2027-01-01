import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Field, Select } from '@/design-system/primitives';
import type { CoreAutomation, EventCatalogSource, EventDelivery } from '@/services';

export interface DeliveryFieldProps {
  source: EventCatalogSource;
  value: EventDelivery;
  /** What the Core says about the saved trigger. A new or changed one has none yet. */
  current: CoreAutomation['eventDelivery'];
  onChange: (delivery: EventDelivery) => void;
}

/** How the events arrive and how long they take, or what is missing before any does (§5.7.1). */
export function DeliveryField({ source, value, current, onChange }: DeliveryFieldProps) {
  const { t } = useTranslation('automations');
  const id = useId();
  const { paths, needs } = source;
  const modes: EventDelivery[] = [
    'auto',
    ...(paths.poll ? (['poll'] as const) : []),
    ...(paths.webhook ? (['webhook'] as const) : []),
  ];
  const options = modes.includes(value) ? modes : [...modes, value];
  const seconds = current?.pollSeconds;
  const pace =
    current &&
    (current.active === 'poll' && seconds === undefined
      ? t('latency.pollOwnPace')
      : t(`latency.${last(current.latencyKey)}`, { seconds }));

  return (
    <>
      <Field
        label={t('form.delivery')}
        htmlFor={id}
        hint={pace ?? (needs ? undefined : t('latency.unknown'))}
      >
        <Select
          id={id}
          value={value}
          onValueChange={(next) => onChange(next as EventDelivery)}
          options={options.map((mode) => ({ value: mode, label: t(`delivery.${mode}`) }))}
        />
      </Field>
      {needs ? (
        <p role="status" className="text-xs text-warning">
          {t(`needs.${needs}`)}{' '}
          <Link
            to={
              needs === 'reachable-address'
                ? '/settings/automations'
                : `/integrations?integration=${source.source}`
            }
            className="font-medium underline underline-offset-2"
          >
            {t(needs === 'reachable-address' ? 'needs.openSettings' : 'needs.open')}
          </Link>
        </p>
      ) : null}
      {source.changesFromSecondObservation ? (
        <p className="text-xs text-fg-muted">{t('changes_from_second_observation')}</p>
      ) : null}
    </>
  );
}

/** `automations.latency.poll` → `poll`: the Core's key names a string of this feature. */
const last = (key: string) => key.slice(key.lastIndexOf('.') + 1);
