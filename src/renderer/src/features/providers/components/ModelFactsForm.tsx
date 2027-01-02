import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, Field, Input } from '@/design-system/primitives';
import { providerCommands } from '@/services';
import {
  draftOf,
  levelsOf,
  patchOf,
  PRICES,
  problemsOf,
  READS,
  ruleOf,
  type FactsDraft,
  type ModelFacts,
} from '../lib/model-facts';
import { useRuntimeAction } from '../runtimes/use-runtime-action';

interface FormProps {
  facts: ModelFacts;
  catalogueKey: string;
  priced: boolean;
  /** Reads the facts again: a form that opens next starts from what this one saved. */
  reread(): Promise<void>;
  onClose(): void;
}

function Group({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium text-fg-secondary">{label}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-2">{children}</div>
      <p className="text-xs text-fg-muted">{hint}</p>
    </fieldset>
  );
}

const toggled = <T,>(list: readonly T[], item: T, on: boolean) =>
  on ? [...list, item] : list.filter((other) => other !== item);

export function ModelFactsForm({ facts, catalogueKey, priced, reread, onClose }: FormProps) {
  const { t, i18n } = useTranslation('providers');
  const locale = i18n.language;
  // The text starts from what the form was opened with. A later answer does not change it.
  const [start] = useState(facts);
  const [draft, setDraft] = useState(() => draftOf(facts, locale));
  const [checked, setChecked] = useState(false);
  const { pending, failure, run } = useRuntimeAction();
  const change = (part: Partial<FactsDraft>) => setDraft((now) => ({ ...now, ...part }));
  const problems = checked ? problemsOf(start, draft, locale, priced) : [];
  const source = (field: keyof ModelFacts['sources']) => {
    const from = start.sources[field] ?? 'inferred';
    const listed = from === 'bundled' || from === 'remote' || from === 'koda-overrides';
    return t(`drawer.facts.source.${listed ? 'list' : from}`);
  };
  const priceSource =
    start.priceSource === null
      ? t('price_unknown')
      : t(`drawer.facts.source.${start.priceSource === 'user' ? 'user' : 'list'}`);

  const save = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (problemsOf(start, draft, locale, priced).length > 0) return;
    void run(async () => {
      const patch = patchOf(start, draft, locale);
      const rule = priced ? ruleOf(start, draft, locale) : null;
      if (patch) await providerCommands.setModelFacts(catalogueKey, patch);
      if (rule) await providerCommands.setModelPrice(catalogueKey, rule);
      if (patch ?? rule) await reread();
    }, onClose);
  };

  return (
    <form noValidate onSubmit={save} className="flex flex-col gap-4">
      <Field
        label={t('drawer.facts.context')}
        hint={source('contextWindow')}
        error={problems.includes('context') ? t('drawer.facts.tokensRange') : undefined}
      >
        <Input
          inputMode="numeric"
          value={draft.context}
          onChange={(event) => change({ context: event.target.value })}
        />
      </Field>
      <Field
        label={t('drawer.facts.reply')}
        hint={source('maxOutput')}
        error={problems.includes('reply') ? t('drawer.facts.tokensRange') : undefined}
      >
        <Input
          inputMode="numeric"
          value={draft.reply}
          onChange={(event) => change({ reply: event.target.value })}
        />
      </Field>
      <Group label={t('drawer.facts.reads')} hint={source('input')}>
        {READS.map((kind) => (
          <Checkbox
            key={kind}
            label={t(`drawer.facts.read.${kind}`)}
            checked={draft.reads.includes(kind)}
            onCheckedChange={(on) => change({ reads: toggled(draft.reads, kind, on === true) })}
          />
        ))}
      </Group>
      <Group
        label={t('drawer.facts.can')}
        hint={source(start.sources.tools === 'user' ? 'tools' : 'structuredOutput')}
      >
        <Checkbox
          label={t('drawer.facts.tools')}
          checked={draft.tools}
          onCheckedChange={(on) => change({ tools: on === true })}
        />
        <Checkbox
          label={t('drawer.facts.structured')}
          checked={draft.structured}
          onCheckedChange={(on) => change({ structured: on === true })}
        />
      </Group>
      <Group label={t('drawer.facts.efforts')} hint={source('efforts')}>
        {levelsOf(start).map((level) => (
          <Checkbox
            key={level}
            label={t(`common:effort.${level}`)}
            checked={draft.efforts.includes(level)}
            onCheckedChange={(on) =>
              change({ efforts: toggled(draft.efforts, level, on === true) })
            }
          />
        ))}
      </Group>
      {priced ? (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-sm font-medium text-fg-secondary">
            {t('drawer.facts.price')}
          </legend>
          {PRICES.map((part) => (
            <Field
              key={part}
              label={t(`drawer.facts.${part}`)}
              error={problems.includes(part) ? t('drawer.facts.priceRange') : undefined}
            >
              <Input
                inputMode="decimal"
                value={draft.prices[part]}
                onChange={(event) =>
                  change({ prices: { ...draft.prices, [part]: event.target.value } })
                }
              />
            </Field>
          ))}
          <p className="text-xs text-fg-muted">
            {priceSource}
            {start.price?.tiers?.length ? ` · ${t('drawer.facts.tiers')}` : null}
          </p>
        </fieldset>
      ) : null}
      {failure ? (
        <p role="alert" className="text-xs text-danger">
          {failure}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onClose}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" size="sm" variant="primary" disabled={pending}>
          {t('common:actions.save')}
        </Button>
      </div>
    </form>
  );
}
