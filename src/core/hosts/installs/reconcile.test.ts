import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventStore } from '../../db';
import { migratedTestDb } from '../../db/testing';
import { createDomainBus, KodaError, type KodaErrorCode } from '../../kernel';
import type { CoreSession } from '../link/ports';
import { createSyncRows } from '../link/sync-row';
import { createHostRows } from '../registry/rows';
import { DEFAULTS } from '../registry/records';
import { createAnswers } from './answers';
import type { Contents } from './contents';
import type { InstallsDeps } from './ports';
import { createReconcile } from './reconcile';
import { createRecords } from './records';
import { createRenewals } from './renewals';
import { createInstallRows } from './rows';

/** One wish and one answer after the other, against a host of a few lines (L24b §4.8, §5.33.4). */

const HOST = 'hst_01J00000000000000000000001';
const AUT = 'aut_01J00000000000000000000001';
const HOUR = 3_600_000;
const intake = (more: object = {}) => ({
  ...{ automationId: AUT, lastScheduledAt: null, handled: [], cursors: [], firedThrough: null },
  ...more,
});
type Seen = Record<string, unknown>;
interface Asked {
  installId: string;
  generation: number;
  desired: string;
  resumeAfter: number | null;
  templateSha256: string;
}

function rig() {
  const t = migratedTestDb();
  const events = createEventStore(t);
  const seen: object[] = [];
  const deps = {
    ...{ ...t, events, domainBus: createDomainBus(), sync: createSyncRows(t.db) },
    blobs: { removeRef: () => undefined },
    host: () => ({ webhookBase: null, leaseMs: 48 * HOUR }),
    ...{ runs: { push: () => Promise.resolve() }, deliver: () => undefined },
    work: () => ({
      spec: () => ({ intake: intake(), handoff: undefined }),
      observed: (_tx: unknown, _host: string, report: object) => void seen.push(report),
    }),
  } as unknown as InstallsDeps;
  const hosts = createHostRows({ ...t, random: (size) => new Uint8Array(size) });
  t.db.write((tx) =>
    hosts.insert(tx, HOST, { ...DEFAULTS, name: 'mini', address: 'mini.test', username: 'ada' }),
  );
  const rows = createInstallRows(deps);
  const contents = {
    problem: () => null,
    release: () => undefined,
    of: () => Promise.resolve({ sha256: SHA, content: {}, files: [] }),
  } as unknown as Contents;
  const answers = createAnswers(deps, { rows, contents });
  let refreshed = false;
  const reconcile = createReconcile(deps, {
    ...{ rows, contents, answers, renewals: createRenewals() },
    // The content of a new name is made here.
    prepare() {
      const bare = rows.ofHost(HOST).filter((row) => row.template_sha256 === null);
      t.db.write((tx) => {
        for (const row of bare) rows.patch(tx, row.install_id, { template_sha256: SHA });
      });
      return Promise.resolve(refreshed || bare.length > 0);
    },
  });
  const records = createRecords(deps, rows);

  /** What the host has. A test may put another answer in its place. */
  const there = new Map<string, Asked>();
  const calls: Asked[][] = [];
  const puts: { installId: string; intake?: object }[] = [];
  const host = {
    refuses: undefined as KodaErrorCode | undefined,
    afterRefusal: undefined as (() => void) | undefined,
    answer: undefined as ((asked: Asked, round: number) => Seen) | undefined,
    during: undefined as (() => void) | undefined,
  };
  const templates = new Set<string>();
  const call = {
    hostlink: {
      automations: {
        reconcile({ desired }: { desired: Asked[] }) {
          calls.push(desired);
          host.during?.();
          host.during = undefined;
          const observed = desired.map((asked) => {
            const has = there.get(asked.installId);
            if (has || templates.has(asked.installId)) there.set(asked.installId, asked);
            const known = there.has(asked.installId);
            const state =
              asked.desired === 'removed' ? 'removed' : asked.desired === 'paused' ? 'paused' : 'active'; // prettier-ignore
            return {
              ...{ installId: asked.installId, generationApplied: known ? asked.generation : 0 },
              state: known ? state : 'unknown',
              ...(known && state === 'removed' ? { intake: intake() } : {}),
              ...host.answer?.(asked, calls.length),
            };
          });
          const needsTemplate = desired
            .filter(({ installId, desired: want }) => want !== 'removed' && !there.has(installId))
            .map(({ installId }) => installId);
          return Promise.resolve({ observed, needsTemplate, now: t.clock.now() + 5_000 });
        },
        putTemplate(input: { installId: string; intake?: object }) {
          puts.push(input);
          if (host.refuses) {
            const refusal = new KodaError(host.refuses);
            host.afterRefusal?.();
            return Promise.reject(refusal);
          }
          templates.add(input.installId);
          return Promise.resolve({});
        },
      },
    },
  };
  const session = {
    ...{ hostId: HOST, call, signal: new AbortController().signal },
  } as unknown as CoreSession;

  return {
    ...{ t, rows, records, host, there, templates, calls, puts, seen },
    ahead: reconcile.ahead,
    /** An order of the person, whose content is made. */
    install(automationId = AUT) {
      t.db.write((tx) => {
        rows.add(tx, {
          ...{ install_id: t.ids.ulid(), automation_id: automationId, name: 'Watch' },
          ...{ host_id: HOST, rev_wanted: 1, resume_after: 7, template_sha256: SHA },
          ...{ owed_at: t.clock.now(), updated_at: t.clock.now() },
        });
      });
      return rows.newest(automationId)!.install_id;
    },
    want: (desired: 'installed' | 'paused' | 'removed', reason: 'user' | null = 'user') =>
      t.db.write((tx) => records.want(tx, AUT, { desired, reason, rev: 1 })),
    /** Another link to the same host. */
    relink: () => ({ ...session }),
    count: () => rows.ofHost(HOST).length,
    now: (automationId = AUT) => rows.newest(automationId),
    async run({ refresh = false, ...options }: { refresh?: boolean; session?: CoreSession } = {}) {
      refreshed = refresh;
      let first = 0;
      calls.length = 0;
      const { over, atLimit } = await reconcile.run(options.session ?? session, () => {
        first += 1;
        refreshed = false;
        return Promise.resolve();
      });
      if (atLimit) throw new Error('the pass did not end');
      return { over, first, rounds: calls.length };
    },
    told: () =>
      t.db.conn
        .prepare("select payload from events where name = 'host.automation_install_changed'")
        .pluck()
        .all()
        .map((payload) => JSON.parse(payload as string) as Record<string, unknown>),
  };
}
const SHA = 'a'.repeat(64);

let r: ReturnType<typeof rig>;
beforeEach(() => {
  r = rig();
});
afterEach(() => r.t.close());

describe('L24b §4.8: what is wanted and what the host has', () => {
  it('a new one: the host asks for its content, and works with the same generation', async () => {
    const id = r.install();
    expect(r.now()).toMatchObject({ state: 'installing', install_sent_at: null });
    expect(await r.run({ refresh: true })).toEqual({ over: [], first: 1, rounds: 2 });
    expect(r.puts).toMatchObject([{ installId: id, intake: { automationId: AUT } }]);
    expect(r.now()).toMatchObject({
      ...{ state: 'installed', generation_acked: 1, rev_installed: 1, owed_at: null },
      intake_json: null,
    });
    expect(r.seen).toEqual([{ automationId: AUT, state: 'active' }]);
    expect(r.ahead(HOST)).toBe(5_000);
    const before = r.now();
    // Said again it is the same, and one round is enough.
    expect(await r.run()).toMatchObject({ rounds: 1 });
    expect({ ...r.now(), observed_json: null }).toEqual({ ...before, observed_json: null });
    expect(r.told()).toMatchObject([{ from: 'installing', to: 'installed' }]);
  });

  it('a host that asks for the same content for ever gets it once in each run', async () => {
    r.install();
    r.host.answer = () => ({ state: 'unknown', generationApplied: 0 });
    // It says that it has it, and asks for it all the same.
    r.templates.add = () => r.templates;
    await r.run();
    expect(r.puts).toHaveLength(1);
    expect(r.now()).toMatchObject({ state: 'installing' });
  });

  it('an order that comes while the host answers is asked for again', async () => {
    const id = r.install();
    await r.run();
    r.host.during = () => r.want('paused');
    expect(await r.run()).toMatchObject({ rounds: 2 });
    expect(r.calls.map(([asked]) => [asked!.generation, asked!.desired])).toEqual([
      [1, 'installed'],
      [2, 'paused'],
    ]);
    expect(r.now()).toMatchObject({ install_id: id, state: 'installed', desired: 'paused' });
    expect(r.seen.at(-1)).toMatchObject({ state: 'paused' });
  });

  it('a name that the host has used up gets a new one, which goes on where the old one was', async () => {
    const id = r.install();
    r.host.answer = ({ installId }) =>
      installId === id
        ? { state: 'tombstoned', generationApplied: 4, intake: intake({ lastScheduledAt: 9 }) }
        : {};
    const { over } = await r.run();
    const next = r.now()!;
    expect(next.install_id).not.toBe(id);
    expect(next).toMatchObject({ state: 'installed', generation: 1 });
    expect(r.calls[1]!.find(({ installId }) => installId === next.install_id)).toMatchObject({
      resumeAfter: 9,
    });
    expect(r.puts.at(-1)).toMatchObject({
      installId: next.install_id,
      intake: { lastScheduledAt: 9 },
    });
    // The old one is only kept until its runs are here, and it owes nothing.
    expect(over).toEqual([id]);
    expect(r.rows.get(id)).toMatchObject({ desired: 'removed', uninstall_owed: 0, owed_at: null });
  });

  it('content for an older name than the host has: the wish gets another name, and the old one ends', async () => {
    const id = r.install();
    r.host.refuses = 'host.install_stale';
    r.host.afterRefusal = () => (r.host.refuses = undefined);
    await r.run();
    const next = r.now()!;
    expect(next.install_id).not.toBe(id);
    expect(next).toMatchObject({ state: 'installed', owed_at: null });
    // The host has something under the old name, so that has to go.
    expect(r.calls[1]!.find(({ installId }) => installId === id)).toMatchObject({
      ...{ generation: 2, desired: 'removed' },
    });
    expect(r.rows.get(id)).toMatchObject({ desired: 'removed', uninstall_owed: 0 });
  });

  it('one that the host lost is sent again, and is told', async () => {
    const id = r.install();
    r.host.answer = () => ({ lastScheduledAt: 3 * HOUR });
    await r.run();
    expect(r.now()).toMatchObject({ host_last_scheduled: 3 * HOUR });
    r.there.clear();
    r.templates.clear();
    r.host.answer = undefined;
    await r.run();
    expect(r.now()).toMatchObject({ install_id: id, state: 'installed' });
    expect(r.calls[1]![0]).toMatchObject({ resumeAfter: 3 * HOUR });
    // It worked there once, so what this desktop had seen by then is not sent again.
    expect(r.puts.at(-1)).toHaveProperty('intake');
    expect(r.told()).toContainEqual(expect.objectContaining({ lost: true }));
  });

  it('a removal is over when the host says what it had handled', async () => {
    const id = r.install();
    await r.run();
    r.want('removed');
    expect(r.now()).toMatchObject({ state: 'uninstall_owed', uninstall_owed: 1 });
    r.host.answer = (_asked, round) =>
      round === 1 ? { intake: undefined } : { intake: intake({ lastScheduledAt: 11 }) };
    expect(await r.run()).toEqual({ over: [id], first: 1, rounds: 2 });
    expect(r.now()).toMatchObject({ state: 'desktop', uninstall_owed: 0, removed_at: 0 + r.t.clock.now() }); // prettier-ignore
    expect(r.seen.at(-1)).toMatchObject({ state: 'removed', intake: { lastScheduledAt: 11 } });
    expect(r.seen).toHaveLength(2);
    // A run of it that is still at work keeps the record.
    r.host.answer = () => ({ running: true });
    expect(await r.run()).toMatchObject({ over: [] });
    expect(r.seen).toHaveLength(2);
  });

  it('what is wrong with one stays with it, and what is wrong with the link ends the run', async () => {
    const other = 'aut_01J00000000000000000000002';
    r.install();
    r.install(other);
    r.host.refuses = 'automation.not_installable';
    await r.run();
    expect([r.now(), r.now(other)]).toMatchObject([
      { state: 'installing', last_error: 'automation.not_installable' },
      { state: 'installing', last_error: 'automation.not_installable' },
    ]);
    expect(r.puts).toHaveLength(2);
    r.host.refuses = 'host.offline';
    await expect(r.run()).rejects.toMatchObject({ code: 'host.offline' });
    expect(r.puts).toHaveLength(3);
    r.host.refuses = undefined;
    await r.run();
    expect([r.now(), r.now(other)]).toMatchObject([
      { state: 'installed', last_error: null },
      { state: 'installed', last_error: null },
    ]);
  });

  it('an answer that leaves one out, or has one twice, is no answer', async () => {
    const id = r.install();
    await r.run();
    const before = r.now();
    const twin = 'aut_01J00000000000000000000003';
    r.install(twin);
    r.host.answer = () => ({ installId: id });
    await expect(r.run()).rejects.toMatchObject({ code: 'rpc.invalid_input' });
    expect(r.now()).toEqual(before);
    expect(r.now(twin)).toMatchObject({ state: 'installing', generation_acked: null });
  });

  describe('R5435: a host that always says no', () => {
    const stuck = { state: 'installing', last_error: 'host.install_stale', desired: 'installed' };

    it.each([
      ['every name is used up', { state: 'tombstoned', generationApplied: 0 }],
      ['every name is gone', { state: 'removed', generationApplied: 9, intake: intake() }],
    ])('%s: three other names on a link, and then it waits', async (_what, says) => {
      r.install();
      r.host.answer = ({ desired }) => (desired === 'removed' ? {} : says);
      expect(await r.run()).toMatchObject({ rounds: 4 });
      expect(r.count()).toBe(4);
      expect(r.now()).toMatchObject(stuck);
      const held = r.now();
      expect(await r.run()).toMatchObject({ rounds: 1 });
      expect(r.now()).toEqual(held);
      // The next link tries again, and a host that means it takes it.
      r.host.answer = undefined;
      await r.run({ session: r.relink() });
      expect(r.now()).toMatchObject({ install_id: held!.install_id, state: 'installed' });
    });

    it('content that is always too old there ends the same way', async () => {
      r.install();
      r.host.refuses = 'host.install_stale';
      await r.run();
      expect(r.now()).toMatchObject(stuck);
      expect(r.puts).toHaveLength(4);
      await r.run();
      expect(r.puts).toHaveLength(4);
      // The person wants something else of it.
      r.host.refuses = undefined;
      r.want('installed', null);
      await r.run();
      expect(r.now()).toMatchObject({ state: 'installed', last_error: null });
    });

    it('a count that jumps is followed three times', async () => {
      r.install();
      r.host.answer = ({ generation }) => ({ state: 'active', generationApplied: generation + 1 });
      expect(await r.run()).toMatchObject({ rounds: 4 });
      expect(r.now()).toMatchObject({ ...stuck, generation: 7 });
    });

    it('an older version and an unknown name are asked once', async () => {
      r.install();
      await r.run();
      r.want('paused');
      r.host.answer = () => ({ state: 'active', generationApplied: 1, rev: 0 });
      expect(await r.run()).toMatchObject({ rounds: 1 });
      expect(r.now()).toMatchObject({ state: 'installing', desired: 'paused' });
      r.host.answer = () => ({ state: 'unknown', generationApplied: 0 });
      expect(await r.run()).toMatchObject({ rounds: 1 });
    });

    it('what removed ones had handled is asked for as long as answers bring some', async () => {
      const others = [1, 2, 3].map((n) => `aut_01J0000000000000000000001${n}`);
      for (const one of others) r.install(one);
      await r.run();
      for (const one of others)
        r.t.db.write((tx) =>
          r.records.want(tx, one, { desired: 'removed', reason: 'user', rev: 1 }),
        );
      const left = [...others];
      let told = '';
      r.host.answer = ({ installId }) => {
        if (r.rows.get(installId)?.removed_at !== null) return {};
        if (told === '' && left.length > 1) told = installId;
        return installId === told ? {} : { intake: undefined };
      };
      // One of three in the first answer, and nothing more after it.
      expect(await r.run()).toMatchObject({ rounds: 2 });
      expect(others.filter((one) => r.now(one)?.uninstall_owed === 1)).toHaveLength(2);
    });
  });
});
