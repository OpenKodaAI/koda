import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { leftAfterWipe } from '../lib/wipe-left';
import { WipeLeft } from './WipeLeft';

afterEach(() => setDataLayerForTests(undefined));

function start(params: string) {
  initI18n({ onboarding: { en, 'pt-BR': ptBR } }, 'en');
  const h = createHarness({ target: 'web', params });
  setDataLayerForTests(h.layer);
  render(
    <DataLayerProvider layer={h.layer}>
      <WipeLeft />
    </DataLayerProvider>,
  );
  return h;
}

it('L02 §5.11 step 9: the first page says what is still left, and where to end it', async () => {
  start('live=off&seed=empty&wiped=1');
  const list = within(
    await screen.findByRole('region', { name: 'Koda could not delete everything' }),
  );
  await waitFor(() =>
    expect(list.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Koda may still have access at GitHub. Take it back there. Open the page',
      'Data is still on win-build. Delete the folder ~/.koda there by hand.',
    ]),
  );
  expect(list.getByRole('link')).toHaveAttribute('href', 'https://github.com/settings/tokens');
});

it('says nothing on a first start, nor when all is gone', async () => {
  const h = start('live=off&seed=empty');
  await waitFor(() => expect(h.callsTo('audit.list')).toHaveLength(1));
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
});

it('reads only what it knows, and never makes a link of another kind', () => {
  const row = (results: unknown) => [{ name: 'storage.wiped', payload: { results } }] as never;
  expect(leftAfterWipe([])).toEqual([]);
  expect(leftAfterWipe(row('many'))).toEqual([]);
  expect(
    leftAfterWipe(
      row([
        null,
        7,
        { step: 'stop', target: 'work', ok: false },
        { step: 'delete', target: 'blobs', ok: true },
        { step: 'delete', target: 'logs', ok: false },
        { step: 'os', target: 'loginItem.remove', ok: false },
        { step: 'revoke', target: 'hook:evs_1', ok: false, integrationId: 'linear' },
        { step: 'mcp', target: 'notes', ok: false, revokeUrl: 'file:///etc/passwd' },
      ]),
    ).map(({ text, name, url }) => [text, name, url]),
  ).toEqual([
    ['file', 'logs', undefined],
    ['login', 'loginItem.remove', undefined],
    ['hook', 'hook:evs_1', undefined],
    ['server', 'notes', undefined],
  ]);
});
