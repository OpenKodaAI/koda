import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { providersFeature } from '@/features/providers';
import { initI18n } from '@/shared/i18n';
import { DataLayerProvider, useConversationViews } from '@/services';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { SidebarDataContext } from '../hooks/sidebar-context';
import { ConversationRow } from './ConversationRow';
import { SessionRow } from './SessionRow';

initI18n({ providers: providersFeature.locales }, 'en');
let peer: Harness;
afterEach(() => {
  peer?.layer.dispose();
  peer?.core.dispose();
});

function Rows() {
  const list = useConversationViews();
  const session = list.data?.find((row) => row.kind === 'session');
  const dm = list.data?.find((row) => row.kind === 'dm');
  return (
    <SidebarDataContext
      value={{
        ready: true,
        agents: new Map(),
        conversations: new Map(),
        repos: new Map(),
        hosts: new Map(),
        unread: 0,
        needsYou: 0,
      }}
    >
      {session && <SessionRow session={session} />}
      {dm && (
        <ConversationRow
          conversation={dm}
          section={{ id: 'agents', kind: 'agents', name: 'Agents', collapsed: false, items: [] }}
          index={0}
          isLast
          unread={0}
          muted={false}
          pinned={false}
        />
      )}
    </SidebarDataContext>
  );
}

it('L05 AC 32: sidebar rows follow the conversation projection and clear the warning without per-row queries', async () => {
  peer = createHarness({ target: 'web' });
  render(
    <MemoryRouter>
      <TooltipProvider>
        <DataLayerProvider layer={peer.layer}>
          <Rows />
        </DataLayerProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
  const page = await peer.client.conversations.list({});
  const session = page.items.find((row) => row.kind === 'session')!;
  const dm = page.items.find((row) => row.kind === 'dm')!;
  expect(await screen.findByText(session.title)).toBeVisible();
  expect(screen.getByText(dm.title)).toBeVisible();
  const warnings = () => screen.queryAllByRole('img', { name: 'Not enforced by Koda' });
  expect(warnings()).toHaveLength(0);
  const update = (keys: string[]) =>
    act(() =>
      peer.layer.cache.seed(
        'conversations.list',
        {},
        {
          items: [
            { ...session, notEnforced: keys },
            { ...dm, notEnforced: keys },
          ],
          nextCursor: null,
        },
      ),
    );
  update(['scope', 'egress']);
  expect(warnings()).toHaveLength(2);
  update([]);
  expect(warnings()).toHaveLength(0);
  expect(peer.callsTo('sessions.list')).toHaveLength(0);
});
