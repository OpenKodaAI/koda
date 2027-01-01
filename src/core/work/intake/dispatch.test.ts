import { expect, it, onTestFinished } from 'vitest';
import { publishEvent } from '../../db';
import { fullDisk, migratedTestDb } from '../../db/testing';
import { handledValue, valueDigest } from './match';
import type { SourceDefinition } from './ports';
import { fakeVendor, intakeHarness, issue, occurrence, sourceOf, TEAM } from './testing';

const MINUTE = 60_000;
const scope = { scope: { kind: 'team', ids: ['T1'] } };

function setup(patch: Partial<SourceDefinition> = {}) {
  const vendor = fakeVendor();
  const x = intakeHarness(migratedTestDb(), [sourceOf('linear', vendor, patch)]);
  onTestFinished(() => x.close());
  return { x, vendor: vendor.state, accountId: x.addAccount('linear', { actor: 'koda-user' }) };
}
type Setup = ReturnType<typeof setup>;

/** The run of A writes a comment. `held` keeps its tool result back. */
async function reply({ x, accountId }: Setup, id: string | null, held = false) {
  const runId = x.h.starts.at(-1)?.runId ?? '';
  const stepId = x.h.ids.next('stp');
  x.intake.writes.started({ stepId, runId, source: 'linear', accountId, timeoutMs: 120_000 });
  const finish = async () => {
    x.intake.writes.created(stepId, id);
    x.h.db.write((tx) => x.intake.writes.record(tx, stepId));
    await x.flush();
  };
  if (!held) await finish();
  return finish;
}
async function comment(s: Setup, id: string, actor = 'grace') {
  s.vendor.polls = [{ events: [occurrence('comment.created', id, { actor: { id: actor } })] }];
  await s.x.pass(MINUTE);
}
const statuses = (s: Setup, id: string) =>
  s.x.h.runs(id).map((run) => run.skip_reason ?? 'started');

it('L18 AC 68: a reply of A in the thread does not start A, and starts B one level deeper', async () => {
  const s = setup();
  const { x } = s;
  const a = await x.watch('linear', 'comment.created', scope);
  await comment(s, 'c1');
  expect(statuses(s, a)).toEqual(['started']);
  const b = await x.watch('linear', 'comment.created', scope);
  await reply(s, 'c2');
  await comment(s, 'c2', 'koda-user');
  expect(statuses(s, a)).toEqual(['started', 'loop']);
  expect(statuses(s, b)).toEqual(['started']);
  expect(x.h.runs(b)).toMatchObject([{ chain_depth: 1 }]);
  expect(x.received().at(-1)).toMatchObject({ causedByAutomationId: a });
  const blob = x.blobs.get(String(x.received().at(-1)?.['payloadBlobId']));
  expect(JSON.parse(blob?.json ?? '')).toMatchObject({ createdByKoda: true });
});

it('L18 AC 68: the echo that is faster than the answer of the tool waits for it', async () => {
  const s = setup();
  const { x } = s;
  const a = await x.watch('linear', 'comment.created', scope);
  await comment(s, 'c1');
  const finish = await reply(s, 'c2', true);
  s.vendor.polls = [
    { events: [occurrence('comment.created', 'c2', { actor: { id: 'koda-user' } })] },
  ];
  await x.pass(MINUTE);
  expect(x.received()).toHaveLength(2);
  expect(statuses(s, a)).toEqual(['started']);
  await finish();
  await x.pass(MINUTE);
  expect(x.received()).toHaveLength(2);
  expect(statuses(s, a)).toEqual(['started', 'loop']);
});

it('L18 AC 68: a write whose answer names no item is known by its author, during the run and shortly after', async () => {
  const s = setup();
  const { x } = s;
  const a = await x.watch('linear', 'comment.created', scope);
  await comment(s, 'c1');
  await reply(s, null);
  await comment(s, 'c2', 'koda-user');
  expect(statuses(s, a)).toEqual(['started', 'loop']);
  await comment(s, 'c3', 'grace');
  expect(statuses(s, a).filter((status) => status === 'started')).toHaveLength(2);
  await x.h.end({}, x.h.starts[0]?.runId);
  await x.pass(3 * MINUTE);
  await comment(s, 'c4', 'koda-user');
  expect(statuses(s, a).filter((status) => status === 'started')).toHaveLength(3);
});

it('L18 AC 68: a call whose answer was lost leaves the same trace', async () => {
  const s = setup();
  const { x, accountId } = s;
  const a = await x.watch('linear', 'comment.created', scope);
  await comment(s, 'c1');
  const runId = x.h.starts[0]?.runId ?? '';
  x.intake.writes.started({
    stepId: 'stp_x',
    runId,
    source: 'linear',
    accountId,
    timeoutMs: 1_000,
  });
  x.intake.writes.failed('stp_x', true);
  await comment(s, 'c2', 'koda-user');
  expect(statuses(s, a)).toEqual(['started', 'loop']);
});

it('L18 AC 68: a call cut off by a crash leaves the same trace, and one that made nothing leaves none', async () => {
  const s = setup();
  const { x, accountId } = s;
  const a = await x.watch('linear', 'comment.created', scope);
  await comment(s, 'c1');
  const call = {
    stepId: 'stp_x',
    runId: x.h.starts[0]?.runId ?? '',
    source: 'linear',
    accountId,
    timeoutMs: MINUTE,
  };
  const rows = () =>
    x.h.db.conn.prepare('select vendor_id from vendor_writes order by vendor_id').pluck().all();
  x.intake.writes.started(call);
  expect(rows()).toEqual(['actor:stp_x']);
  x.intake.writes.failed('stp_x', false);
  expect(rows()).toEqual([]);
  // An answer with the id says more than the author does.
  x.intake.writes.started(call);
  x.intake.writes.created('stp_x', 'c7');
  expect(x.intake.writes.wrote('stp_x')).toBe(true);
  x.h.db.write((tx) => x.intake.writes.record(tx, 'stp_x'));
  expect(rows()).toEqual(['c7']);
  x.intake.writes.started({ ...call, stepId: 'stp_y' });
  expect(x.intake.writes.wrote('stp_y')).toBe(false);
  await x.down();
  await x.up();
  await comment(s, 'c8', 'koda-user');
  expect(statuses(s, a)).toEqual(['started', 'loop']);
});

it('L18 §5.12: a source that knows the run itself needs no row', async () => {
  const s = setup();
  const { x } = s;
  const a = await x.watch('linear', 'comment.created', scope);
  await comment(s, 'c1');
  s.vendor.polls = [
    {
      events: [occurrence('comment.created', 'c2', { causedByRunId: x.h.starts[0]?.runId ?? '' })],
    },
  ];
  await x.pass(MINUTE);
  expect(statuses(s, a)).toEqual(['started', 'loop']);
  expect(x.received().at(-1)).toMatchObject({ causedByAutomationId: a });
});

it('L18 §5.12: a chain of automations ends at the third level', async () => {
  const s = setup();
  const { x, accountId } = s;
  const a = await x.watch('linear', 'comment.created', scope);
  x.h.db.conn
    .prepare(
      `insert into vendor_writes (source, account_id, vendor_id, run_id, chain_depth, at)
       values ('linear', ?, 'deep', ?, 2, 0)`,
    )
    .run(accountId, x.h.ids.next('run'));
  await comment(s, 'deep');
  expect(statuses(s, a)).toEqual(['loop']);
});

it('L18 §5.7.3: an event that waits is matched after a restart too, and once', async () => {
  const s = setup();
  const { x } = s;
  await x.watch('linear', 'comment.created', scope);
  await comment(s, 'c1');
  const b = await x.watch('linear', 'comment.created', scope);
  await reply(s, 'c9', true);
  await comment(s, 'c2');
  expect(statuses(s, b)).toEqual([]);
  await x.down();
  await x.up();
  await x.pass(MINUTE);
  expect(statuses(s, b)).toEqual(['started']);
  expect(waitingEvents(s)).toBe('[]');
});

it('L18 §5.6: filters and scopes choose what starts', async () => {
  const s = setup();
  const { x, vendor } = s;
  const yes = await x.watch('linear', 'issue.status_changed', { ...scope, filter: 'status:done' });
  const no = await x.watch('linear', 'issue.status_changed', { ...scope, filter: 'status:todo' });
  const other = await x.watch('linear', 'issue.status_changed', {
    scope: { kind: 'team', ids: ['T2'] },
  });
  const seen = (status: string) => issue('i1', { state: { status }, fields: { status } });
  // Two resources are watched, so each poll of the round takes one answer.
  vendor.polls = [{ events: [seen('todo')] }, {}];
  await x.pass(MINUTE);
  vendor.polls = [{ events: [seen('done')] }, {}];
  await x.pass(MINUTE);
  expect([yes, no, other].map((id) => statuses(s, id))).toEqual([['started'], [], []]);
});

it('L18 §5.13.3: a key that a host handled is not run again, and a value one time', async () => {
  const s = setup();
  const { x, vendor, accountId } = s;
  const id = await x.watch('linear', 'comment.created', scope);
  x.h.db.conn
    .prepare(
      `insert into automation_handled_keys (automation_id, form, dedup_key, host_id, through, at)
       values (?, 'key', 'comment.created:c1', 'hst_1', 0, 0)`,
    )
    .run(id);
  await comment(s, 'c1');
  expect(statuses(s, id)).toEqual([]);

  const changed = await x.watch('linear', 'issue.status_changed', scope);
  const seen = (status: string) => issue('i1', { state: { status }, fields: { status } });
  const poll = async (status: string) => {
    vendor.polls = [{ events: [seen(status)] }];
    await x.pass(MINUTE);
  };
  await poll('todo');
  x.h.db.conn
    .prepare(
      `insert into automation_handled_keys (automation_id, form, dedup_key, host_id, through, at)
       values (?, 'value', ?, 'hst_1', ?, 0)`,
    )
    .run(
      changed,
      handledValue({ source: 'linear', accountId }, 'i1', 'status', valueDigest('done')),
      x.h.now() + 1,
    );
  await poll('done');
  expect(statuses(s, changed)).toEqual([]);
  await poll('todo');
  await x.h.end();
  await poll('done');
  expect(statuses(s, changed)).toEqual(['started', 'started']);
});

/** An automation that waits for an account to expire, and what makes one expire. */
async function onExpiry({ x, accountId }: Setup) {
  const id = await x.watch('koda', 'integration.account_expired');
  x.state.koda = {
    item: { kind: 'account', id: 'acc_1' },
    title: 'Linear',
    fields: { integration: 'linear' },
    cause: null,
  };
  const emit = () =>
    x.h.db.write((tx) => {
      publishEvent(x.h.publisher, tx, 'integration.account_expired', 'system', {
        accountId: accountId as never,
        integrationId: 'linear',
        actor: 'system',
        reason: 'mcp.auth_required',
      });
      x.h.feed.append(tx, [{ topic: 'integrations', entityId: null, op: 'invalidate' }]);
    });
  return { id, emit };
}
const waitingEvents = ({ x }: Setup) =>
  x.h.db.conn.prepare("select value from kernel_meta where key = 'intake.waiting'").pluck().get();

it('L18 §5.7: an event of Koda starts its automation within a second, also after a stop', async () => {
  const s = setup();
  const { x } = s;
  const { id, emit } = await onExpiry(s);
  emit();
  await x.flush();
  const [event] = x.h.db.conn
    .prepare("select id from events where name = 'integration.account_expired'")
    .pluck()
    .all();
  expect(x.h.runs(id)).toMatchObject([{ trigger_ref: event, cause: 'event' }]);
  await x.h.end();
  // The process ends right after the commit.
  await x.down();
  emit();
  await x.up();
  expect(x.h.runs(id)).toHaveLength(2);
  expect(TEAM).toBe('linear-team:T1');
});

it('L18 §2.5: a waiting event that fails is tried three times in all and does not hold the next', async () => {
  const s = setup();
  const { x } = s;
  const { id, emit } = await onExpiry(s);
  x.state.kodaFailures = 1;
  emit();
  await x.flush();
  expect(x.h.runs(id)).toHaveLength(0);
  // Another event does not use up the attempts.
  await x.flush();
  await x.pass(MINUTE);
  expect(x.h.runs(id)).toHaveLength(1);
  await x.h.end();
  x.state.kodaFailures = 3;
  emit();
  await x.flush();
  await x.pass(MINUTE);
  expect(x.state.kodaFailures).toBe(1);
  await x.pass(2 * MINUTE);
  expect(x.state.kodaFailures).toBe(0);
  expect(waitingEvents(s)).toBe('[]');
  expect(x.h.runs(id)).toHaveLength(1);
  emit();
  await x.flush();
  expect(x.h.runs(id)).toHaveLength(2);
});

it('R5769: an event waits for as long as nothing can be written, and then starts its automation', async () => {
  const s = setup();
  const { x } = s;
  const { id, emit } = await onExpiry(s);
  emit();
  const room = fullDisk(x.h.db);
  try {
    for (let i = 0; i < 6; i += 1) {
      x.h.clock.advance(MINUTE);
      await x.intake.idle();
    }
  } finally {
    room();
  }
  expect(x.h.runs(id)).toHaveLength(0);
  await x.pass(2 * MINUTE);
  expect(x.h.runs(id)).toHaveLength(1);
});
