import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { fakeVendor, intakeHarness, issue, occurrence, sourceOf, TEAM } from './testing';

/** The intake of a host for the automations that a desktop put there. */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const scope = { scope: { kind: 'team', ids: ['T1'] } };

function host() {
  const vendor = fakeVendor();
  const x = intakeHarness(migratedTestDb(), [sourceOf('linear', vendor)]);
  onTestFinished(() => x.close());
  const accountId = x.addAccount('linear', { actor: 'koda-user' });
  const trigger = (automationId: string, event: string) => ({
    ...{ automationId, source: 'linear', accountId, event, delivery: 'auto' as const },
    ...{ scope: { kind: 'team' as const, ids: ['T1'] }, filter: '' },
  });
  return { x, vendor: vendor.state, accountId, trigger };
}

it('L18 §5.13.3: takes home the keys, what changed under a key of its own, and its places', async () => {
  const { x, vendor, accountId, trigger } = host();
  const id = await x.watch('linear', 'issue.status_changed', scope);
  await x.watch('linear', 'comment.created', scope);
  const seen = (status: string) => issue('i1', { state: { status }, fields: { status } });
  for (const status of ['todo', 'done']) {
    vendor.polls = [{ events: [seen(status)], cursor: status }];
    await x.pass(MINUTE);
  }
  vendor.polls = [{ events: [occurrence('comment.created', 'c1')], cursor: 'c' }];
  await x.pass(MINUTE);

  const { handled, cursors } = x.intake.installed.taken(trigger(id, 'issue.status_changed'), 10);
  expect(handled).toEqual([
    { form: 'key', source: 'linear', accountId, dedupKey: 'comment.created:c1', at: x.h.now() },
    {
      ...{ form: 'value', source: 'linear', accountId, itemId: 'i1' },
      ...{ field: 'status', value: 'done', at: x.h.now() - MINUTE },
    },
  ]);
  expect(cursors).toMatchObject([{ source: 'linear', accountId, resource: TEAM, cursor: 'c' }]);
  expect(x.intake.installed.taken(trigger(id, 'issue.status_changed'), 1).handled).toHaveLength(1);
});

it('L18 §5.13.3: says nothing of an event that no trigger has decided about', async () => {
  const { x, vendor, accountId, trigger } = host();
  const id = await x.watch('linear', 'comment.created', scope);
  vendor.polls = [{ events: [occurrence('comment.created', 'c1')] }];
  await x.pass(MINUTE);
  const runId = x.h.starts.at(-1)?.runId ?? '';
  // A write of its own is on its way: who made the next comment is not known yet.
  x.intake.writes.started({
    ...{ stepId: x.h.ids.next('stp'), runId, source: 'linear', accountId, timeoutMs: DAY },
  });
  vendor.polls = [{ events: [occurrence('comment.created', 'c2')] }];
  await x.pass(MINUTE);
  expect(x.received()).toHaveLength(2);
  const { handled } = x.intake.installed.taken(trigger(id, 'comment.created'), 10);
  expect(handled).toMatchObject([{ dedupKey: 'comment.created:c1' }]);
});

it('R82: takes the webhook that the desktop registered for it, also after a long pause', async () => {
  const { x, accountId } = host();
  const id = await x.watch('linear', 'comment.created', scope);
  const receiver = {
    ...{ source: 'linear', accountId, resource: TEAM, token: 't'.repeat(43), scheme: 'jira' },
    secretRef: 'secret://sec_01J00000000000000000000001',
  };
  const place = (wanted: (typeof receiver)[]) =>
    x.h.db.write((tx) => x.intake.installed.receivers(tx, wanted));
  place([receiver]);
  expect(x.subs()).toMatchObject([{ token: receiver.token, state: 'verified' }]);
  x.h.db.write((tx) => x.h.automations.installed.turnOff(tx, id, 'user'));
  await x.pass(8 * DAY, 30 * MINUTE);
  expect(x.subs()).toHaveLength(1);
  place([{ ...receiver, token: 'u'.repeat(43) }]);
  expect(x.subs()).toMatchObject([{ token: 'u'.repeat(43) }]);
  place([]);
  expect(x.subs()).toEqual([]);
});
