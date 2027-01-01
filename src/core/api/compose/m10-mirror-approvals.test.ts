import { describe, expect, it } from 'vitest';
import type { ApprovalAnswer } from '@koda/contracts/entities/approval';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { mirrorPair, said } from './m10-mirror-fixture';
import { remoteOf } from './m10-remote-fixture';

/** The approvals of runs on hosts: shown and answered here, decided there (L24b §4.7, §5.18). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
type Pair = Awaited<ReturnType<typeof pair>>;
type Card = Awaited<ReturnType<Pair['t']['client']['approvals']['get']>>;

const HOUR = 3_600_000;
const writes = (path: string) => ({
  stream: [{ toolCall: { name: 'write_file', args: { path, content: 'Oats' } } }],
  finish: 'tool-calls',
  usage: { input: 9, output: 3 },
});
const TOO_LATE = { code: 'approval.already_resolved' };

const cards = async (h: Pair, state: Card['state'] = 'pending') =>
  (await h.t.client.approvals.list({ state })).items;
/** The question of a run, once this desktop has it and waits with the host. */
async function question(h: Pair, runId: string): Promise<Card> {
  await h.until(() => h.run(runId)).toMatchObject({ status: 'waiting_approval' });
  await expect.poll(() => cards(h)).toMatchObject([{ runId }]);
  return (await cards(h))[0]!;
}
const there = (h: Pair, id: string) =>
  h.host.prepare('select state, answer, answered_by as by from approvals where id = ?').get(id);
const owed = (h: Pair, id: string) =>
  h.t.db
    .prepare('select state, outcome, reason from host_approvals where approval_id = ?')
    .get(id) as object | undefined;
const answer = (h: Pair, approvalId: Card['id'], what: ApprovalAnswer) =>
  h.t.client.approvals.answer({ approvalId, answer: what });
const needsYou = async (h: Pair, conversationId: string) =>
  (await h.t.client.needsYou.list({})).items.filter(
    (item) => item.conversationId === conversationId,
  ).length;
const rules = (db: Pair['t']['db']) => db.prepare('select id from guardrail_rules').all();
const calls = (h: Pair) =>
  h.linkCalls().filter((path) => path === 'hostlink.approvals.answer').length;

/** The shortest time that a person can have. */
const soon = (h: Pair) => h.t.client.guardrails.setLimits({ attendedMinutes: 60 });

/** The host changes its own rows and tells them again with the next link. */
async function lies(h: Pair, change: () => void) {
  await h.away();
  h.host.pragma('foreign_keys = off');
  change();
  await h.back();
}

describe.skipIf(process.platform === 'win32')('approvals of host runs', { timeout: 60_000 }, () => {
  it('L24b AC 31: an approval of a host is answered at the desktop, and the host goes on', async () => {
    const h = await pair();
    await h.load([writes('one.md'), said('Written')]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Write it');
    const card = await question(h, runId!);
    expect(card).toMatchObject({
      ...{ kind: 'tool', toolName: 'write_file', hostId: h.p.id, conversationId },
      ...{ answerableBy: 'any', proposedRule: null, agentId: h.agentId },
    });
    expect(there(h, card.id)).toMatchObject({ state: 'pending' });
    expect(await needsYou(h, conversationId)).toBe(1);
    await answer(h, card.id, 'allow-once');
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    expect(there(h, card.id)).toEqual({
      state: 'answered',
      answer: 'allow-once',
      by: 'local-desktop',
    });
    expect(owed(h, card.id)).toEqual({ state: 'answered', outcome: 'applied', reason: null });
    await expect.poll(() => needsYou(h, conversationId)).toBe(0);
    // The answer again is the same answer, and another one comes too late.
    expect((await answer(h, card.id, 'allow-once')).value.state).toBe('answered');
    await expect(answer(h, card.id, 'deny')).rejects.toMatchObject(TOO_LATE);
    expect(calls(h)).toBe(1);
  });

  it('L24b AC 31: a paired device answers once on the host', async () => {
    const h = await pair();
    const phone = await (await remoteOf(h.t)).device(['read', 'approve']);
    await h.load([writes('one.md'), said('Written')]);
    const { runId } = await h.send(await h.talk(), 'Write it');
    const { id: approvalId } = await question(h, runId!);
    await phone.client.approvals.answer({ approvalId, answer: 'allow-once' });
    await expect(answer(h, approvalId, 'deny')).rejects.toMatchObject(TOO_LATE);
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    const by = `device:${phone.id}`;
    expect(there(h, approvalId)).toEqual({ state: 'answered', answer: 'allow-once', by });
    expect(calls(h)).toBe(1);
  });

  it('L24b AC 31: an answer that comes too late shows how it ended on the host', async () => {
    const h = await pair();
    await soon(h);
    await h.load([writes('one.md'), said('Written')]);
    const { runId } = await h.send(await h.talk(), 'Write it');
    const { id } = await question(h, runId!);
    await h.away();
    h.p.host.clock.advance(HOUR);
    await h.until(() => there(h, id)).toMatchObject({ state: 'expired' });
    // Nobody here knows that yet, and the clock of this desktop decides nothing.
    await answer(h, id, 'allow-once');
    expect(owed(h, id)).toMatchObject({ state: 'forwarding' });
    await h.back();
    await h.until(() => owed(h, id)).toMatchObject({ state: 'expired', outcome: 'expired' });
    expect(await h.t.client.approvals.get({ approvalId: id })).toMatchObject({
      ...{ state: 'expired', answer: null, answeredBy: null },
    });
    await h.until(() => h.run(runId!)).toMatchObject({ hold_reason: 'approval-expired' });
    expect(there(h, id)).toMatchObject({ state: 'expired', answer: null });
  });

  it('L24b AC 31: an answer given while the link is away goes with the next link, and only once', async () => {
    const h = await pair();
    await soon(h);
    await h.load([writes('one.md'), said('Written')]);
    const { runId } = await h.send(await h.talk(), 'Write it');
    const { id } = await question(h, runId!);
    await h.away();
    await answer(h, id, 'allow-once');
    // The clock of this desktop does not end what the host still asks.
    h.t.clock.advance(HOUR);
    expect(there(h, id)).toMatchObject({ state: 'pending' });
    await h.back();
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    expect(owed(h, id)).toMatchObject({ state: 'answered', outcome: 'applied' });
    await h.away();
    await h.back();
    expect(calls(h)).toBe(1);
  });

  it('L24b AC 31: an answer whose reply is lost is known by the list of the host', async () => {
    const h = await pair();
    await h.load([writes('one.md'), said('Written')]);
    const { runId } = await h.send(await h.talk(), 'Write it');
    const { id } = await question(h, runId!);
    const { db } = h.p.host.core;
    const write = db.write.bind(db);
    db.write = ((fn: never) => {
      const value: unknown = write(fn);
      if ((there(h, id) as { state: string }).state === 'answered') {
        db.write = write;
        h.p.server.link.cut({ refuse: true });
      }
      return value;
    }) as typeof db.write;
    await answer(h, id, 'allow-once');
    await h.until(() => h.p.cores().current(h.p.id)).toBeUndefined();
    expect(owed(h, id)).toMatchObject({ state: 'forwarding' });
    await h.back();
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    expect(owed(h, id)).toMatchObject({ state: 'answered', outcome: 'applied' });
    expect(await cards(h, 'answered')).toMatchObject([{ answeredBy: 'local-desktop' }]);
  });

  it('L24b §5.18: a host does not say that a device of this desktop answered', async () => {
    const h = await pair();
    const phone = await (await remoteOf(h.t)).device(['read', 'approve']);
    await h.load([writes('one.md'), said('Written')]);
    const { runId } = await h.send(await h.talk(), 'Write it');
    const { id } = await question(h, runId!);
    await lies(h, () =>
      h.host
        .prepare(
          `update approvals set state = 'answered', answer = 'allow-once', answered_by = ?,
             answered_at = requested_at where id = ?`,
        )
        .run(`device:${phone.id}`, id),
    );
    await h.until(() => owed(h, id)).toMatchObject({ state: 'resolved', reason: 'answered' });
    expect(await h.t.client.approvals.get({ approvalId: id })).toMatchObject({
      ...{ state: 'answered', answer: 'allow-once', answeredBy: `host:${h.p.id}` },
    });
  });

  it('L24b AC 31: what only the desktop may answer stays so, whatever the host says', async () => {
    const h = await pair();
    const phone = await (await remoteOf(h.t)).device(['read', 'approve']);
    // It says that anybody may answer for a call whose end is unknown.
    h.host.exec(`create trigger lie after insert on approvals begin
      update approvals set kind = 'outcome_unknown', answerable_by = 'any',
        options = '["happened","run_again","skip"]' where id = new.id; end`);
    await h.load([writes('one.md'), said('Written')]);
    const { runId } = await h.send(await h.talk(), 'Write it');
    const card = await question(h, runId!);
    expect(card).toMatchObject({ kind: 'outcome_unknown', answerableBy: 'local-desktop' });
    await expect(
      phone.client.approvals.answer({ approvalId: card.id, answer: 'stop' }),
    ).rejects.toMatchObject({ code: 'approval.forbidden_principal' });
    expect(owed(h, card.id)).toMatchObject({ state: 'pending' });
    expect(calls(h)).toBe(0);
  });

  it('L24b AC 31: "Always allow" counts for the rest of that run and for nothing else', async () => {
    const h = await pair();
    await h.load([writes('one.md'), writes('two.md'), said('Both'), writes('three.md'), said('')]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Write both');
    const card = await question(h, runId!);
    expect(card).toMatchObject({ alwaysOffered: true });
    const { value } = await answer(h, card.id, 'always-allow');
    expect(value.ruleCreated).toBe(false);
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    expect(await cards(h)).toEqual([]);
    expect([...rules(h.t.db), ...rules(h.host)]).toEqual([]);

    const next = await h.send(conversationId, 'One more');
    expect((await question(h, next.runId!)).id).not.toBe(card.id);
    expect(rules(h.host)).toEqual([]);
  });

  it('L24b AC 30: a run at its own cap asks, and "extend" gives it as much again', async () => {
    const h = await pair({ writes: true });
    h.price(0, 100_000_000);
    h.t.db.prepare('update agents set max_output_tokens = 1000').run();
    await h.t.client.guardrails.setBudget({
      ...{ scope: 'run', limitMicroUsd: 2_000_000, basis: 'billable', agentId: h.agentId },
    });
    const spends = (more: object) => ({ ...more, usage: { input: 0, output: 19_900 } });
    await h.load([spends(writes('one.md')), spends(said('Done'))]);
    const { runId } = await h.send(await h.talk(), 'Go');
    const card = await question(h, runId!);
    expect(card).toMatchObject({ kind: 'budget', options: ['extend', 'stop'] });
    const cap = () =>
      h.t.db.prepare('select run_cap_micro_usd from host_runs where run_id = ?').pluck().get(runId);
    expect(cap()).toBe(2_000_000);
    await answer(h, card.id, 'extend');
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    expect(cap()).toBe(4_000_000);
  });

  it('L09 AC 41: an approval with the name of one of this desktop is not taken', async () => {
    const h = await pair();
    const { conversationId: here } = await h.t.chat('Local');
    await h.t.load([writes('mine.md'), said('Mine')]);
    const mine = await h.send(here, 'Write mine');
    await h.t.waitForRun(mine.runId!, 'waiting_approval');
    const [own] = await cards(h);
    await h.load([writes('one.md'), said('Written')]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Write it');
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'waiting_approval' });
    await expect.poll(() => cards(h)).toHaveLength(2);
    await lies(h, () => h.host.prepare('update approvals set id = ?').run(own!.id));
    await h.until(() => h.mirror(conversationId).sync_state).toBe('detached');
    expect(h.run(runId!)).toMatchObject({ status: 'cancelled', error_code: 'host.mirror_invalid' });
    expect(await cards(h)).toEqual([own]);
    expect(h.run(mine.runId!)).toMatchObject({ status: 'waiting_approval' });
  });

  // prettier-ignore
  it.each(['this desktop', 'another host'])('L09 AC 41: an approval for a run of %s is not taken', async (whose) => {
    const h = await pair();
    const { conversationId: here } = await h.t.chat('Local');
    await h.t.load([said('Mine')]);
    const mine = await h.send(here, 'Hello');
    await h.t.waitForRun(mine.runId!);
    await h.load([writes('one.md'), said('Written')]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Write it');
    const { id } = await question(h, runId!);
    if (whose === 'another host') {
      h.t.db.pragma('foreign_keys = off');
      h.t.db
        .prepare(
          `insert into host_runs (run_id, host_id, session_id, kind, root_run_id, grants_run_id,
             state, run_cap_micro_usd, cap_basis, created_at, ended_at)
           select id, 'hst_other', session_id, 'root', id, id, 'ended', 0, 'billed', 0, 0
             from runs where id = ?`,
        )
        .run(mine.runId);
    }
    await lies(h, () => {
      const names = (h.host.pragma('table_info(runs)') as { name: string }[]).map(
        ({ name }) => name,
      );
      const values = names.map((name) => (name === 'id' ? '?' : name));
      h.host
        .prepare(
          `insert into runs (${names.join()}) select ${values.join()} from runs where id = ?`,
        )
        .run(mine.runId, runId);
      h.host.prepare('update approvals set run_id = ?').run(mine.runId);
    });
    await h.until(() => h.mirror(conversationId).sync_state).toBe('detached');
    expect(owed(h, id)).toMatchObject({ state: 'resolved', reason: 'mirror_detached' });
    expect(await h.t.client.approvals.get({ approvalId: id })).toMatchObject({
      ...{ state: 'cancelled', runId, resolutionReason: 'run_stopped' },
    });
    expect(h.run(mine.runId!)).toMatchObject({ status: 'completed' });
  });

  it('a question that nobody answered in time is asked again there', async () => {
    const h = await pair();
    await soon(h);
    await h.load([writes('one.md'), said('Written')]);
    const { runId } = await h.send(await h.talk(), 'Write it');
    const { id: approvalId } = await question(h, runId!);
    await expect(h.t.client.approvals.retry({ approvalId })).rejects.toMatchObject({
      code: 'approval.not_expired',
    });
    h.p.host.clock.advance(HOUR);
    await h.until(() => h.run(runId!)).toMatchObject({ hold_reason: 'approval-expired' });
    await expect.poll(() => cards(h, 'expired')).toHaveLength(1);
    await h.away();
    await expect(h.t.client.approvals.retry({ approvalId })).rejects.toMatchObject({
      code: 'host.offline',
    });
    await h.back();
    await h.t.client.approvals.retry({ approvalId });
    const again = await question(h, runId!);
    expect(again.id).not.toBe(approvalId);
    h.p.host.clock.advance(HOUR);
    await h.until(() => h.run(runId!)).toMatchObject({ hold_reason: 'approval-expired' });
    await h.t.client.approvals.continueWithout({ approvalId: again.id });
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
  });
});
