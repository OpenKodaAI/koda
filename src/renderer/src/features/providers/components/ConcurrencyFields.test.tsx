import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { DataLayerProvider, readQuery, toProviderView, useProviderViews } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { ConcurrencyFields } from './ConcurrencyFields';

let h: Harness;
afterEach(() => {
  setDataLayerForTests(undefined);
  h.layer.dispose();
  h.core.dispose();
});

function Live({ id }: { id: string }) {
  const provider = useProviderViews().data?.find((row) => row.id === id);
  return provider ? <ConcurrencyFields provider={provider} /> : null;
}

async function show(target: 'web' | 'pwa' = 'web') {
  initI18n({ providers: { en, 'pt-BR': pt } }, 'en');
  h = createHarness({ target, params: 'live=off' });
  setDataLayerForTests(h.layer);
  const row = (await readQuery('providers.list', {})).find(({ brand }) => brand === 'openai');
  if (!row) throw new Error('no openai row');
  render(
    <DataLayerProvider layer={h.layer}>
      <Live id={toProviderView(row).id} />
    </DataLayerProvider>,
  );
  await screen.findByRole('textbox', { name: 'Agents working' });
  return row;
}
const patches = () => h.callsTo('providers.updateConnection').map(({ input }) => input);
function type(name: string, value: string) {
  const field = screen.getByRole('textbox', { name });
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
  return field;
}

it('L04 §9.1: the runs and the requests of a connection are shown and changed one by one', async () => {
  const row = await show();
  expect(screen.getByRole('textbox', { name: 'Agents working' })).toHaveValue('4');
  const field = type('Requests', '2');
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(patches()[0]).toMatchObject({ id: row.id, maxInFlight: 2 });
  expect(patches()[0]).not.toHaveProperty('maxConcurrentRuns');
  await waitFor(() => expect(field).toHaveValue('2'));
  type('Agents working', '1');
  await waitFor(() => expect(patches()[1]).toMatchObject({ id: row.id, maxConcurrentRuns: 1 }));
});

it('L04 §9.1: a number out of range says so and is not sent', async () => {
  await show();
  type('Agents working', '17');
  expect(screen.getByRole('alert')).toHaveTextContent('from 1 to 16');
  type('Requests', '4');
  expect(patches()).toEqual([]);
});

it('L04 §3: a phone sees the limits and cannot change them', async () => {
  await show('pwa');
  expect(screen.getByRole('textbox', { name: 'Requests' })).toBeDisabled();
});
