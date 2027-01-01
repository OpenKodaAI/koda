import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { loadAgentView, runCommand, readQuery } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId } from '@/services/data/test-harness';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { DraftProvider } from '../store/draft-context';
import { createDraftStore } from '../store/draft-store';
import { MemorySection } from './MemorySection';
initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
afterEach(() => setDataLayerForTests(undefined));
it('L11 updates the pinned row from Core without dirtying the agent draft', async () => {
  const h = createHarness({ target: 'web' });
  setDataLayerForTests(h.layer);
  const agent = await loadAgentView('nova');
  if (!agent) throw new Error('Missing fixture');
  const { id } = await runCommand('memory.create', {
    scope: 'agent',
    agentId: agent.coreId,
    kind: 'fact',
    title: 'Travel rule',
    content: 'Prefer rail',
  });
  const store = createDraftStore({ ...agent, memoryEnabled: true });
  showMemory(store);
  const row = (await screen.findByText('Travel rule')).closest('li')!;
  fireEvent.click(within(row).getByRole('button', { name: 'Pin' }));
  expect(await screen.findByRole('button', { name: 'Unpin' })).toBeVisible();
  expect(await readQuery('memory.get', { id })).toMatchObject({ pinned: true });
  expect(store.getState().draft).toEqual(store.getState().original);
});

function showMemory(store: ReturnType<typeof createDraftStore>) {
  render(
    <MemoryRouter>
      <TooltipProvider>
        <DraftProvider store={store}>
          <MemorySection />
        </DraftProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
}
it.each([
  { decision: 'accept', edit: false },
  { decision: 'reject', edit: false },
  { decision: 'accept', edit: true },
  { decision: 'reject', edit: true },
] as const)(
  'L11 §9: $decision the exact proposal (edited $edit) and independently review a pending import',
  async ({ decision, edit }) => {
    const h = createHarness({ target: 'web' });
    setDataLayerForTests(h.layer);
    const { state, client } = h.core;
    const conversationId = fixtureId('cnv', 'dm-nova');
    const agentId = fixtureId('agt', 'nova');
    const model = state.providers.models[0]!;
    state.conversation(conversationId).modelId = model.id;
    model.profile.runtime = 'native';
    const owner = state.agent(agentId);
    owner.memoryEnabled = true;
    owner.permissions.mode = 'ask';
    const agent = await loadAgentView('nova');
    if (!agent) throw new Error('Missing fixture');
    const title = 'Imported preference';
    const {
      value: { id },
    } = await client.memory.create({
      scope: 'agent',
      agentId,
      kind: 'fact',
      title,
      content: 'Imported dates',
    });
    state.memories.set(id, {
      ...state.memories.get(id)!,
      source: 'import',
      reviewedAt: null,
      status: 'pending',
    });
    const content = 'Use nautical miles when discussing travel distances.';
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await client.sessions.send({
        conversationId,
        text: '/remember  ' + content,
        delivery: 'queue',
        uploadIds: [],
      });
      await vi.advanceTimersByTimeAsync(20_000);
    } finally {
      vi.useRealTimers();
    }
    const list = () => client.memory.list({ agentId, scope: 'agent', status: 'pending' });
    const pending = (await list()).items;
    const proposal = pending.find((row) => row.content === content)!;
    let approvalId = proposal.provenance?.approvalId;
    expect(approvalId).toBeDefined();
    showMemory(createDraftStore({ ...agent, memoryEnabled: true }));
    fireEvent.click(await screen.findByRole('tab', { name: /Pending/ }));
    let displayed = content;
    if (edit) {
      await screen.findAllByText(content);
      displayed = 'Edited distance preference';
      await runCommand('memory.update', {
        id: proposal.id,
        patch: { title: displayed, content: displayed },
      });
      const fresh = (await list()).items.find((row) => row.id === proposal.id)!;
      expect(fresh.source).toBe('user');
      expect(fresh.provenance?.approvalId).toBeDefined();
      expect(fresh.provenance?.approvalId).not.toBe(approvalId);
      expect(await client.approvals.get({ approvalId: approvalId! })).toMatchObject({
        state: 'cancelled',
      });
      approvalId = fresh.provenance?.approvalId;
    }
    const click = async (text: string, label: string) => {
      const element = (await screen.findAllByText(text))[0]!.closest('li')!;
      const button = within(element).getByRole('button', { name: label });
      expect(button).toBeEnabled();
      fireEvent.click(button);
    };
    const accept = decision === 'accept';
    await click(displayed, accept ? 'Accept' : 'Reject');
    await waitFor(() =>
      expect(h.callsTo('approvals.answer')).toMatchObject([
        { input: { approvalId, answer: accept ? 'allow-once' : 'deny' } },
      ]),
    );
    await waitFor(() => expect(screen.queryAllByText(displayed)).toHaveLength(0));
    expect(h.callsTo('memory.reviewImported')).toHaveLength(0);
    await click(title, accept ? 'Reject' : 'Accept');
    await waitFor(() =>
      expect(h.callsTo('memory.reviewImported')).toMatchObject([
        { input: { ids: [id], action: accept ? 'reject' : 'accept' } },
      ]),
    );
    await waitFor(() => expect(screen.queryByText(title)).toBeNull());
    expect((await list()).items).toHaveLength(0);
    expect(
      (await client.approvals.list({ state: 'pending', kind: 'memory.write' })).items,
    ).toHaveLength(0);
    expect((await client.memory.get({ id: accept ? proposal.id : id })).status).toBe('active');
  },
);

it('R5448: a save of an entry keeps the text that another window wrote', async () => {
  const h = createHarness({ target: 'web' });
  setDataLayerForTests(h.layer);
  const agent = await loadAgentView('nova');
  if (!agent) throw new Error('Missing fixture');
  const { id } = await runCommand('memory.create', {
    scope: 'agent',
    agentId: agent.coreId,
    kind: 'fact',
    title: 'Travel rule',
    content: 'Prefer rail',
  });
  showMemory(createDraftStore({ ...agent, memoryEnabled: true }));
  const row = (await screen.findByText('Travel rule')).closest('li')!;
  fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
  const dialog = within(await screen.findByRole('dialog'));
  await runCommand('memory.update', { id, patch: { content: 'Prefer night trains' } });
  const [title] = dialog.getAllByRole('textbox');
  fireEvent.change(title!, { target: { value: 'Trips' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
  await waitFor(async () =>
    expect(await h.core.client.memory.get({ id })).toMatchObject({
      title: 'Trips',
      content: 'Prefer night trains',
    }),
  );
});
