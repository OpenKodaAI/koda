import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  fixtureId,
  MockScripts,
  wrapClient,
  type Harness,
} from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { resetAnswers } from '@/shared/lib/deferred-answers';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { resetChatStore } from '../../store/chat-store';
import { selectNativeChat } from '../../store/chat-fixtures';
import { renderChatPage } from '../chat-page-fixture';

let harness: Harness;
const retries: unknown[] = [];
beforeEach(() => {
  retries.length = 0;
  initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetChatStore();
  resetAnswers();
  harness = createHarness({
    target: 'web',
    params: 'live=off',
    client: ({ client }) =>
      wrapClient(client, (path, call) => async (input, options) => {
        if (path !== 'runs.retry') return call(input, options);
        retries.push(input);
        // A phone over the relay: the answer to the command takes its time.
        await new Promise((resolve) => setTimeout(resolve, 500));
        return call(input, options);
      }),
  });
  setDataLayerForTests(harness.layer);
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

it('L06 §5.7, R5760: two presses on Retry of the last answer ask for one new answer', async () => {
  const id = fixtureId('cnv', 'dm-nova');
  await selectNativeChat(harness, id);
  const model = (await harness.client.providers.models({ kind: 'chat' })).find(
    (m) => m.id.endsWith(':gpt-6-mini') && m.enabled && m.available,
  );
  const scripts = new MockScripts();
  Object.assign(harness.core.state, { scripts });
  scripts.load(String(model?.providerId), {
    turns: [
      { error: { kind: 'timeout' } },
      { stream: [{ text: 'Answer one.' }] },
      { stream: [{ text: 'Answer two.' }] },
    ],
  });
  renderChatPage(harness.layer, '/chat/dm-nova');
  await advance(100);
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  await user.click(await screen.findByRole('textbox', { name: /Message Nova/ }));
  await user.keyboard('please answer{Enter}');
  await advance(20_000);
  const alert = await screen.findByRole('alert');
  const inBlock = within(alert).getByRole('button', { name: 'Retry' });
  const button = screen
    .getAllByRole('button', { name: 'Retry' })
    .filter((other) => other !== inBlock)
    .at(-1);
  expect(button).toBeEnabled();
  // A double click: the second press comes before the Core's event of the first is drawn.
  await user.dblClick(button as HTMLElement);
  expect(button).toBeDisabled();
  await advance(30_000);
  expect(retries).toHaveLength(1);
  expect(screen.getByText('Answer one.')).toBeInTheDocument();
  expect(screen.queryByText('Answer two.')).toBeNull();
}, 60_000);
