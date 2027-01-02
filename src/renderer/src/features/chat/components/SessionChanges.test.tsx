import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import type { SourceControlView } from '@/services/code';
import { codePeer, exampleRepo } from '@/services/data/code-test-peer';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, withoutCapabilities, type Harness } from '@/services/data/test-harness';
import { KodaError } from '@/services/integrations';
import { initI18n } from '@/shared/i18n';
import { RightPanelProvider, RightPanelSlot } from '@/shared/layout';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { resetChatStore } from '../store/chat-store';
import { ChatPage } from './ChatPage';

initI18n({ chat: { en, 'pt-BR': pt } }, 'en');
let peer: Harness;
beforeEach(() => resetChatStore());
afterEach(() => {
  setDataLayerForTests(undefined);
  peer?.layer.dispose();
  peer?.core.dispose();
});
const tree = exampleRepo.worktrees[0]!;
const clean: SourceControlView = {
  worktreeId: tree.id,
  branch: tree.branch,
  baseBranch: 'main',
  ahead: 0,
  behind: 0,
  changes: [],
  recentCommits: [],
  notes: [],
  truncated: false,
};
const listRepos = async () => ({ items: [exampleRepo], nextCursor: null });
async function show() {
  setDataLayerForTests(peer.layer);
  render(
    <MemoryRouter initialEntries={['/chat/s-address']}>
      <DataLayerProvider layer={peer.layer}>
        <TooltipProvider>
          <RightPanelProvider>
            <Routes>
              <Route path="/chat/:conversationId" element={<ChatPage />} />
            </Routes>
            <RightPanelSlot />
          </RightPanelProvider>
        </TooltipProvider>
      </DataLayerProvider>
    </MemoryRouter>,
  );
  const heading = await screen.findByRole('heading', { name: /Changed files/ });
  return within(heading.closest('section')!);
}
const empty = 'No uncommitted changes yet.';

it('L20 §9.3: the session only shows zero changes once the current checkout is known clean', async () => {
  let release!: () => void;
  const loading = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sourceControl = vi.fn(async () => {
    await loading;
    return clean;
  });
  peer = codePeer({ listRepos, sourceControl });
  const panel = await show();
  await waitFor(() => expect(sourceControl).toHaveBeenCalledTimes(1));
  expect(panel.queryByText(empty)).toBeNull();
  expect(panel.queryByText('0')).toBeNull();
  expect(panel.getByRole('status')).toBeVisible();
  await act(async () => {
    release();
    await loading;
  });
  expect(await panel.findByText(empty)).toBeVisible();
  expect(panel.getByText('0')).toBeVisible();
});

it('L30 §5.3: a missing source-control capability shows unavailability and no file count', async () => {
  peer = createHarness({ target: 'web', client: withoutCapabilities('code.sourceControl') });
  const panel = await show();
  expect(await panel.findByText('Coming soon')).toBeVisible();
  expect(panel.queryByText(empty)).toBeNull();
  expect(panel.queryByText('0')).toBeNull();
  expect(peer.callsTo('code.sourceControl')).toHaveLength(0);
});

it('L20 §9.3: retrying the failed source query shows the actual changed file and target', async () => {
  const sourceControl = vi
    .fn()
    .mockRejectedValueOnce(new KodaError('code.worktree_not_found'))
    .mockResolvedValue({
      ...clean,
      changes: [
        { path: 'src/example.ts', status: 'modified', added: 1, removed: 0, staged: false },
      ],
    });
  peer = codePeer({ listRepos, sourceControl });
  const panel = await show();
  const retry = await panel.findByRole('button', { name: 'Retry' });
  expect(panel.getByRole('alert')).toBeVisible();
  expect(panel.queryByText(empty)).toBeNull();
  expect(panel.queryByText('0')).toBeNull();
  fireEvent.click(retry);
  expect(await panel.findByRole('link', { name: /example.ts/ })).toHaveAttribute(
    'href',
    '/code/acme-web/changes/wt-checkout',
  );
  expect(panel.queryByRole('alert')).toBeNull();
  expect(sourceControl).toHaveBeenCalledTimes(2);
});

it('L20 §9.3: a missing worktree has no count and never triggers a source read', async () => {
  const sourceControl = vi.fn(async () => clean);
  peer = codePeer({ listRepos: async () => ({ items: [], nextCursor: null }), sourceControl });
  const panel = await show();
  expect(await panel.findByText('Changes are unavailable for this worktree.')).toBeVisible();
  expect(panel.queryByText('0')).toBeNull();
  expect(panel.queryByText(empty)).toBeNull();
  expect(sourceControl).not.toHaveBeenCalled();
});

it('L20 §9.3: retrying project discovery resolves the session checkout before reading changes', async () => {
  const projects = vi
    .fn()
    .mockRejectedValueOnce(new KodaError('code.repo_not_found'))
    .mockImplementation(listRepos);
  const sourceControl = vi.fn(async () => clean);
  peer = codePeer({ listRepos: projects, sourceControl });
  const panel = await show();
  const retry = await panel.findByRole('button', { name: 'Retry' });
  expect(sourceControl).not.toHaveBeenCalled();
  fireEvent.click(retry);
  expect(await panel.findByText(empty)).toBeVisible();
  expect(sourceControl).toHaveBeenCalledTimes(1);
  expect(projects).toHaveBeenCalledTimes(2);
});

it('L20 §9.3: a truncated change list shows a lower bound and never a clean checkout', async () => {
  const file = { path: 'a.ts', status: 'modified' as const, added: 1, removed: 0, staged: false };
  let changes = [file];
  peer = codePeer({
    listRepos,
    sourceControl: async () => ({ ...clean, truncated: true, changes }),
  });
  const panel = await show();
  expect(await panel.findByText('1+')).toBeVisible();
  expect(panel.getByText('Only part of the file list is shown.')).toBeVisible();
  changes = [];
  act(() =>
    peer.layer.cache.applyFeedItem({ topic: 'worktrees', entityId: tree.id, op: 'upsert', seq: 9 }),
  );
  expect(await panel.findByText('0+')).toBeVisible();
  expect(panel.queryByText(empty)).toBeNull();
});

it('R5886: a session in a folder without Git names the folder, and asks for no changes', async () => {
  const sourceControl = vi.fn(async () => clean);
  const plain = {
    ...exampleRepo,
    name: 'notes',
    owner: 'local',
    host: 'local',
    git: false,
  } as const;
  peer = codePeer({
    listRepos: async () => ({ items: [plain], nextCursor: null }),
    sourceControl,
  });
  const panel = await show();
  expect(await panel.findByText(en.panel.noGit)).toBeVisible();
  const opens = screen.getByRole('link', { name: new RegExp(en.header.openFolder) });
  expect(opens).toHaveTextContent('notes');
  expect(opens).not.toHaveTextContent(tree.branch);
  expect(panel.queryByRole('alert')).toBeNull();
  expect(sourceControl).not.toHaveBeenCalled();
});
