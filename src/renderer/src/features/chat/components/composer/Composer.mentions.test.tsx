import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, installCrypto } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { resetChatStore, useChatStore } from '../../store/chat-store';
import { renderChatPage } from '../chat-page-fixture';

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');
installCrypto();
beforeEach(resetChatStore);
afterEach(() => setDataLayerForTests(undefined));

async function open() {
  const harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
  renderChatPage(harness.layer, '/chat/dm-nova');
  const box = await screen.findByRole<HTMLTextAreaElement>('textbox');
  // The box keeps a text once its conversation is read.
  await waitFor(() => expect(useChatStore.getState().chats['dm-nova']).toBeDefined());
  return { harness, box };
}
const type = (box: HTMLTextAreaElement, value: string) =>
  fireEvent.change(box, { target: { value } });
const names = () => screen.getAllByRole('option').map((one) => one.textContent);

it('L19 AC 41: `@` offers the connections, servers, tasks and sources beside the agents', async () => {
  const { box } = await open();
  type(box, '@');
  for (const group of ['integration', 'server', 'task'] as const)
    expect(await screen.findByText(en.menu[group])).toBeInTheDocument();
});

it('L19 AC 41: a chosen integration stands with its logo and name, and goes as `@Name`', async () => {
  const { box } = await open();
  type(box, 'veja @git');
  const option = await screen.findByRole('option', { name: /^GitHub/ });
  expect(option.querySelector('svg')).not.toBeNull();
  fireEvent.mouseDown(option);
  await waitFor(() => expect(box).toHaveValue('veja @GitHub '));
  const mirror = box.parentElement?.querySelector<HTMLElement>('[aria-hidden]');
  expect(within(mirror!).getByText('GitHub')).toBeInTheDocument();
  expect(mirror?.querySelector('svg')).not.toBeNull();
  // One key takes the whole name.
  box.setSelectionRange(12, 12);
  fireEvent.keyDown(box, { key: 'Backspace' });
  await waitFor(() => expect(box).toHaveValue('veja  '));
});

it('L19 AC 41: a name with spaces is found while it is typed, and words after a name are not', async () => {
  const { harness, box } = await open();
  const { items } = await harness.client.tasks.list({ sort: 'updated' });
  const words = /^[a-z]+ [a-z]+(?= )/i;
  const task = items.find(({ title }) => words.test(title));
  type(box, `@${words.exec(task!.title)![0]}`);
  await waitFor(() => expect(names().join()).toContain(task!.key));
  type(box, '@GitHub por favor');
  await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
});
