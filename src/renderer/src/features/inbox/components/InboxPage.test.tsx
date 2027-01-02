import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { useToasts } from '@/design-system/primitives/toast-store';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { RightPanelProvider } from '@/shared/layout';
import { resetApprovalFacts } from '@/shared/lib/approval-facts';
import { flushHeldAnswers, resetAnswers } from '@/shared/lib/deferred-answers';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { resetInboxStore } from '../store';
import { InboxPage } from './InboxPage';
import { InboxToasts } from './InboxToasts';

initI18n({ inbox: { en, 'pt-BR': ptBR } }, 'en');
const slow = { timeout: 30_000 };

beforeEach(() => {
  resetInboxStore();
  resetAnswers();
  resetApprovalFacts();
  useToasts.setState({ toasts: [] });
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.restoreAllMocks();
});

function open(params = '', path = '/inbox') {
  const harness = createHarness({ target: 'web', params: `live=off&${params}` });
  setDataLayerForTests(harness.layer);
  render(
    <DataLayerProvider layer={harness.layer}>
      <TooltipProvider>
        <RightPanelProvider>
          <MemoryRouter initialEntries={[path]}>
            {path === '/inbox' ? <InboxPage /> : null}
            <InboxToasts />
          </MemoryRouter>
        </RightPanelProvider>
      </TooltipProvider>
    </DataLayerProvider>,
  );
  return harness;
}
const preview = () => within(screen.getByRole('article'));
const pick = async (name: RegExp) =>
  fireEvent.click(await screen.findByRole('button', { name }, slow));

describe('InboxPage on the Core (L25 §9)', () => {
  it('answers a decision with an option that the request offers, with Undo while it is held', async () => {
    const harness = open();
    await pick(/Ship the pricing page/);
    fireEvent.click(await preview().findByRole('button', { name: /Allow once/ }));
    fireEvent.click(await preview().findByRole('button', { name: 'Undo' }));
    fireEvent.click(await preview().findByRole('button', { name: /^Deny/ }));
    await act(() => flushHeldAnswers());
    expect(harness.callsTo('approvals.answer').map((call) => call.input)).toEqual([
      expect.objectContaining({ approvalId: fixtureId('apr', 'in-4'), answer: 'deny' }),
    ]);
    expect(await preview().findByRole('status')).toHaveTextContent('You chose Deny');
    expect(preview().queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('L25 AC 34: Send all sends the held changes of a task and settles its item', async () => {
    const harness = open();
    const id = fixtureId('tsk', 'task-3');
    await pick(/wait for you before Koda sends them/);
    const before = await harness.client.needsYou.count({});
    fireEvent.click(preview().getByRole('button', { name: 'Send all' }));
    expect(await preview().findByText('Done: Send all')).toBeVisible();
    const task = await harness.client.tasks.get({ id });
    expect(task.pushes?.some((push) => push.state === 'awaiting-user') ?? false).toBe(false);
    expect((await harness.client.needsYou.count({})).count).toBe(before.count - 1);
  });

  it('L25 AC 34: discarding what a host kept settles its item', async () => {
    const harness = open();
    await pick(/A change from koda-cloud-1 waits for you/);
    const before = await harness.client.needsYou.count({});
    expect(preview().getByRole('button', { name: 'Apply now' })).toBeEnabled();
    fireEvent.click(preview().getByRole('button', { name: 'Discard' }));
    expect(await preview().findByText('Done: Discard')).toBeVisible();
    expect((await harness.client.needsYou.count({})).count).toBe(before.count - 1);
  });

  it('L25 AC 34: a worker that could not be started stays, and says why', async () => {
    const harness = open('fail=hosts.resolveDeferred');
    await pick(/koda-cloud-1 asked for a worker/);
    const before = await harness.client.needsYou.count({});
    fireEvent.click(preview().getByRole('button', { name: 'Run it now' }));
    expect(await preview().findByRole('alert')).not.toBeEmptyDOMElement();
    expect(preview().getByRole('button', { name: 'Run it now' })).toBeEnabled();
    expect(await harness.client.needsYou.count({})).toEqual(before);
  });

  it('L25 §4.1: marks all as read only while something else than a pending decision is unread', async () => {
    open();
    const button = await screen.findByRole('button', { name: 'Mark all as read' });
    await waitFor(() => expect(button).toBeEnabled(), slow);
    fireEvent.click(button);
    // The decisions are still there, still counted, and none of them can be marked.
    await waitFor(() => expect(button).toBeDisabled(), slow);
    expect(screen.getByRole('tab', { name: /Needs you/ })).toHaveTextContent(/[1-9]/);
    expect(screen.getByRole('button', { name: /Ship the pricing page/ })).toBeVisible();
  });

  it('says it is all caught up in an empty workspace', async () => {
    open('seed=empty');
    expect(await screen.findByText("You're all caught up", undefined, slow)).toBeVisible();
  });

  it('offers Retry when the inbox cannot be read', async () => {
    open('fail=inbox.list');
    expect(await screen.findByRole('button', { name: 'Retry' }, slow)).toBeVisible();
  });
});

describe('the toast of a new item (L25 §5.10)', () => {
  const ask = (harness: Harness) =>
    harness.client.sessions.send({
      conversationId: fixtureId('cnv', 'dm-nova'),
      text: 'fixture:writeNeedsApproval',
      uploadIds: [],
      delivery: 'queue',
    });
  const titles = () => useToasts.getState().toasts.map((item) => item.title);

  it('announces what arrives while the window is in use, and nothing that was there', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const harness = open('', '/home');
    await waitFor(() => expect(harness.callsTo('inbox.latest').length).toBeGreaterThan(0));
    await harness.client.settings.all({});
    expect(titles()).toEqual([]);
    await ask(harness);
    await waitFor(() => expect(titles()).toHaveLength(1), { timeout: 30_000 });
    expect(titles()[0]).toMatch(/asks to use a tool/);
  }, 60_000);
});
