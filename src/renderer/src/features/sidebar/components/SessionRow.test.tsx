import { screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Conversation } from '@/domain';
import { setDataLayerForTests } from '@/services/data/runtime';
import { fixtureId } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen } from '@/testing/mount-screen';
import { SidebarDataContext } from '../hooks/sidebar-context';
import { useSidebarData } from '../hooks/use-sidebar-data';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { SessionRow } from './SessionRow';

beforeEach(() => {
  initI18n({ sidebar: { en, 'pt-BR': ptBR } }, 'en');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const session: Conversation = {
  ...{ id: 's-address', kind: 'session', title: 'Port the parser', agentIds: ['nova'] },
  ...{ preview: '', unread: 0, updatedAt: new Date().toISOString() },
};
function Row() {
  return (
    <SidebarDataContext value={useSidebarData()}>
      <SessionRow session={session} />
    </SidebarDataContext>
  );
}
/** The state of the row when the Core names these runs as the open ones. */
async function shown(...states: string[]) {
  const items = states.map((state, at) => ({
    id: `run_${String(at)}`,
    conversationId: fixtureId('cnv', 's-address'),
    agentId: fixtureId('agt', 'nova'),
    state,
  }));
  await mountScreen(<Row />, {
    answers: { 'runs.listActive': () => ({ items, nextCursor: null }) },
  });
  await advance(1_000);
  return screen.getByRole('img').getAttribute('aria-label');
}

it('R5587: a session without an open run does not work, however new its last message is', async () => {
  expect(await shown()).toBe('Idle');
});

it.each([
  [['running'], 'Working'],
  [['queued', 'running'], 'Working'],
  [['running', 'waiting_approval'], 'Needs you'],
  [['waiting_input'], 'Needs you'],
  [['held'], 'Waiting'],
  [['paused'], 'Waiting'],
])('R5587: the runs %j of a session show as %s', async (states, said) => {
  expect(await shown(...states)).toBe(said);
});
