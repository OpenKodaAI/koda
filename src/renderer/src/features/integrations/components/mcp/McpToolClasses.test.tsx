import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { ServerReview } from './ServerReview';

let h: Harness;
afterEach(() => {
  h.layer.dispose();
  h.core.dispose();
});

async function open(locale: 'en' | 'pt-BR' = 'en') {
  await initI18n({ integrations: { en, 'pt-BR': ptBR } }, locale);
  h = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(h.layer);
  const server = [...h.core.state.connections.servers.values()].find(
    ({ view, config, tools }) => view.enabled && config.transport === 'stdio' && tools.length > 0,
  )!;
  server.tools.splice(1);
  server.tools[0]!.risk = ['read'];
  render(
    <DataLayerProvider layer={h.layer}>
      <ServerReview id={server.view.id} />
    </DataLayerProvider>,
  );
  return server.tools[0]!.exposedName;
}
const box = (name: string) => screen.getByRole('checkbox', { name });

it('L08 §5.2: a person corrects what a tool of a server does, and can take it back', async () => {
  const name = await open();
  expect(await screen.findByText('Read, Execute')).toBeVisible();
  fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
  expect(box('Execute')).toBeChecked();
  fireEvent.click(box('Execute'));
  fireEvent.click(box('Delete'));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Read, Delete')).toBeVisible();
  expect(h.callsTo('tools.setOverride')[0]!.input).toMatchObject({
    name,
    classes: ['read', 'delete'],
  });

  fireEvent.click(screen.getByRole('button', { name: 'Change' }));
  fireEvent.click(screen.getByRole('button', { name: 'Use what the server says' }));
  await waitFor(() => expect(screen.getByText('Read, Execute')).toBeVisible());
  expect(h.callsTo('tools.setOverride')[1]!.input).toMatchObject({ name, classes: null });
});

it('says what stays because the server says it, in both languages', async () => {
  await open('pt-BR');
  fireEvent.click(await screen.findByRole('button', { name: 'Mudar' }));
  fireEvent.click(box('Ler'));
  fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
  expect(await screen.findByRole('status')).toHaveTextContent('continua valendo: Ler.');
  expect(screen.getByText('Ler, Executar')).toBeVisible();
});
