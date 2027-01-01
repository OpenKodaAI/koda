import { screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as services from '@/services';
import { createHarness, installCrypto, fixtureId } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { resetChatStore } from '../../store/chat-store';
import { renderChatPage } from '../chat-page-fixture';

vi.mock('@/services', async (actual) => ({
  ...(await actual<typeof services>()),
  usePhone: vi.fn(),
}));
initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');
installCrypto();
beforeEach(resetChatStore);
afterEach(() => setDataLayerForTests(undefined));

const own = {
  ...{ id: 'dev_1', name: 'Pixel', expiresAt: '2027-01-02T00:00:00.000Z' },
  ...{ confirmOnDevice: false, webauthnRegistered: false, canApprove: true },
};
async function open(device: typeof own & { canChat?: boolean }) {
  vi.mocked(services.usePhone).mockReturnValue({ own: device } as never);
  const h = createHarness({ target: 'pwa', params: 'live=off' });
  setDataLayerForTests(h.layer);
  const { value } = await h.core.client.conversations.create({
    ...{ kind: 'session', title: 'Plans', idempotencyKey: crypto.randomUUID() },
    agentIds: [fixtureId('agt', 'nova') as `agt_${string}`],
  });
  renderChatPage(h.layer, `/chat/${value.id}`);
}

it('R5567: a phone without the right to write says so in the place of the composer', async () => {
  await open({ ...own, canChat: false });
  expect(await screen.findByRole('note')).toHaveTextContent(en.composer.readOnlyPhone);
  expect(screen.queryByRole('textbox', { name: /Ask anything/ })).toBeNull();
});

it.each([{ canChat: true }, {}])('R5567: a phone with it has the composer: %o', async (rest) => {
  await open({ ...own, ...rest });
  expect(await screen.findByRole('textbox', { name: /Ask anything/ })).toBeVisible();
  expect(screen.queryByRole('note')).toBeNull();
});
