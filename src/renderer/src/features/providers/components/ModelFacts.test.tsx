import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, wrapClient, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { ModelFactsSection } from './ModelFactsSection';

/** What Koda believes about a model, and how a person corrects it (L04 §9 item 9, R5597). */

let h: Harness | undefined;

afterEach(() => {
  setDataLayerForTests(undefined);
  h?.layer.dispose();
  h?.core.dispose();
  h = undefined;
});

const facts = en.drawer.facts;

function show({ listed = true, locale = 'en' as 'en' | 'pt-BR' } = {}, modelId = 'gpt-6-astra') {
  initI18n({ providers: { en, 'pt-BR': pt } }, locale);
  h = createHarness({
    target: 'web',
    params: 'live=off',
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'providers.profile' && !listed
          ? async (input, options) => ({
              ...((await call(input, options)) as object),
              catalogueKey: null,
            })
          : call,
      ),
  });
  setDataLayerForTests(h.layer);
  render(
    <TooltipProvider>
      <DataLayerProvider layer={h.layer}>
        <ModelFactsSection modelId={modelId} local={false} />
      </DataLayerProvider>
    </TooltipProvider>,
  );
  return h;
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('L04 §9: a person corrects one fact, and only that one is theirs', async () => {
  const { callsTo } = show();
  fireEvent.click(await screen.findByRole('button', { name: facts.edit }));
  // No vendor API takes ultra, so it cannot be stated for a model of one (L04 §5.6).
  expect(screen.getByRole('checkbox', { name: 'Max' })).toBeInTheDocument();
  expect(screen.queryByRole('checkbox', { name: 'Ultra' })).toBeNull();
  type(facts.context, '150,000');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(callsTo('providers.setModelOverride')).toHaveLength(1));
  expect(callsTo('providers.setModelOverride')[0]?.input).toMatchObject({
    patch: { contextWindow: 150_000 },
  });
  expect(callsTo('providers.setPriceOverride')).toHaveLength(0);

  // The next change takes the first one along: the Core keeps one patch for each model.
  fireEvent.click(await screen.findByRole('button', { name: facts.edit }));
  expect(screen.getByLabelText(facts.context)).toHaveValue('150000');
  expect(screen.getByText(facts.source.user)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: facts.read.pdf }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(callsTo('providers.setModelOverride')).toHaveLength(2));
  expect(callsTo('providers.setModelOverride')[1]?.input).toMatchObject({
    patch: { contextWindow: 150_000, input: expect.any(Array) as unknown },
  });

  fireEvent.click(await screen.findByRole('button', { name: facts.publishedFacts }));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: facts.publishedFacts })).toBeNull(),
  );
  expect(callsTo('providers.setModelOverride')[2]?.input).toMatchObject({ patch: {} });
});

it('R5597: a person enters a price in their language and takes it back', async () => {
  const { callsTo } = show({ locale: 'pt-BR' });
  const own = pt.drawer.facts;
  fireEvent.click(await screen.findByRole('button', { name: own.edit }));
  type(own.input, '2.5');
  fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
  expect(await screen.findByText(own.priceRange)).toBeInTheDocument();
  type(own.input, '2,5');
  fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
  await waitFor(() => expect(callsTo('providers.setPriceOverride')).toHaveLength(1));
  expect(callsTo('providers.setPriceOverride')[0]?.input).toMatchObject({
    rule: { base: { input: 2_500_000 }, currency: 'USD' },
  });
  expect(callsTo('providers.setModelOverride')).toHaveLength(0);
  fireEvent.click(await screen.findByRole('button', { name: own.publishedPrice }));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: own.publishedPrice })).toBeNull(),
  );
  expect(callsTo('providers.setPriceOverride')[1]?.input).toMatchObject({ rule: null });
});

it('offers no change of a model that the public list does not have', async () => {
  show({ listed: false });
  expect(await screen.findByText(facts.unlisted)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: facts.edit })).toBeNull();
});
