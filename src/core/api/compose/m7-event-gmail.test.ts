import { expect, it, onTestFinished, vi } from 'vitest';
import { makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import * as access from './m7-event-access';
import { eventDesk, MINUTE, vendorDesktop } from './m7-events-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

/** A Gmail account whose sign-in is done. Its token comes from there, the rest is the real path. */
async function gmail() {
  const token = makeCanary();
  const { eventAccess } = access;
  const boot = vi.spyOn(access, 'eventAccess').mockImplementation((...deps) => {
    const made = eventAccess(...deps);
    return {
      ...made,
      credentials: { ...made.credentials, account: () => Promise.resolve(token) },
    };
  });
  onTestFinished(() => boot.mockRestore());
  const state = { historyId: 10, oldest: 1, added: [] as string[] };
  const { t } = await vendorDesktop(desktop, {
    'gmail.googleapis.com': (request, url) => {
      if (request.headers.get('authorization') !== `Bearer ${token}`)
        return new Response(null, { status: 401 });
      const historyId = String(state.historyId);
      const path = url.pathname.replace('/gmail/v1/users/me', '');
      if (path === '/profile') return Response.json({ emailAddress: 'bob@example.com', historyId });
      if (path === '/history') {
        if (Number(url.searchParams.get('startHistoryId')) < state.oldest)
          return new Response(null, { status: 404 });
        const messages = state.added.splice(0).map((id) => ({ message: { id } }));
        return Response.json({ historyId, history: [{ messagesAdded: messages }] });
      }
      const id = path.replace('/messages/', '');
      return Response.json({
        id,
        threadId: 't1',
        labelIds: ['INBOX'],
        internalDate: String(t.clock.now()),
        payload: { headers: [{ name: 'From', value: 'Alice <alice@example.com>' }] },
      });
    },
  });
  const accountId = 'acc_01KDVDNA0047C4FEZDQK8YZGKA';
  t.db
    .prepare(
      `insert into integration_accounts
         (id, integration_id, external_id, name, handle, auth_method, connected_at)
       values (?, 'gmail', 'g1', 'Bob', 'bob@example.com', 'byo-oauth', ?)`,
    )
    .run(accountId, t.clock.now());
  return { t, state, accountId, ...eventDesk(t) };
}

it('L18 AC 49: Gmail lost its history: the position starts anew, and each trigger says what it missed', async () => {
  const x = await gmail();
  const { agent } = await x.t.chat();
  const trigger = {
    trigger: {
      kind: 'event' as const,
      source: 'gmail',
      event: 'message.received',
      accountId: x.accountId as never,
      scope: { kind: 'label' as const, ids: ['INBOX'] },
    },
  };
  const ids = [await x.watch(agent.id, trigger), await x.watch(agent.id, trigger)];
  await x.pass(2 * MINUTE);
  x.state.historyId = 900;
  x.state.oldest = 500;
  await x.pass(5 * MINUTE);
  for (const id of ids)
    expect(x.runs(id)).toMatchObject([{ status: 'skipped', skip_reason: 'missed', run_id: null }]);
  expect(x.received()).toEqual([]);
  expect(x.t.db.prepare('select cursor from event_polls').pluck().all()).toEqual(['900']);

  // It goes on from there.
  x.state.added = ['m2'];
  await x.t.load([done, done]);
  await x.pass(5 * MINUTE);
  for (const id of ids) await x.ended(id, 1);
  expect(x.received()).toMatchObject([{ dedupKey: 'msg:INBOX:m2' }]);
});
