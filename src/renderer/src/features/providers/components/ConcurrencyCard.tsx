import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '@/domain';
import { Card, CardBody, CardHeader, CardTitle, Field, Input } from '@/design-system/primitives';
import { useDataLayer } from '@/services';
import { CONNECTION_LIMITS } from '@/services/limits';
import { setConcurrency } from '../lib/actions';

type Limit = keyof typeof CONNECTION_LIMITS;

/** How much Koda asks of one connection at the same time (L04 §5.10, §9.1 item 4). */
export function ConcurrencyCard({ provider }: { provider: Provider }) {
  const { t } = useTranslation('providers');
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('concurrency.title')}</CardTitle>
      </CardHeader>
      <CardBody className="grid gap-4 sm:grid-cols-2">
        {(['maxConcurrentRuns', 'maxInFlight'] as const).map((name) => (
          <LimitField key={name} provider={provider} name={name} />
        ))}
      </CardBody>
    </Card>
  );
}

/** Saves when the field is left or on Enter; Escape puts the stored number back. */
function LimitField({ provider, name }: { provider: Provider; name: Limit }) {
  const { t } = useTranslation('providers');
  const away = useDataLayer().target === 'pwa';
  const stored = provider[name];
  const [typed, setTyped] = useState<{ text: string; over: number }>();
  const { min, max } = CONNECTION_LIMITS[name];
  const text = typed && typed.over === stored ? typed.text : String(stored);
  const number = /^\d+$/.test(text.trim()) ? Number(text) : Number.NaN;
  const invalid = !(number >= min && number <= max);
  const commit = () => {
    if (!invalid && number !== stored) void setConcurrency(provider.id, { [name]: number });
  };
  return (
    <Field
      label={t(`concurrency.${name}`)}
      hint={t(`concurrency.${name}Hint`)}
      error={invalid ? t('concurrency.range', { min, max }) : undefined}
    >
      <Input
        inputMode="numeric"
        autoComplete="off"
        value={text}
        disabled={away}
        onChange={(event) => setTyped({ text: event.target.value, over: stored })}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
          if (event.key === 'Escape') setTyped(undefined);
        }}
      />
    </Field>
  );
}
