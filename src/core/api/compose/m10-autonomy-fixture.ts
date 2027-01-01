import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import type { PolicySnapshotV1 } from '@koda/contracts/link/policy';
import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import { autonomyOf } from '../compose';
import { type mirrorPair, said } from './m10-mirror-fixture';

/** A host that runs automations of this desktop on its own. */

export type Pair = Awaited<ReturnType<ReturnType<typeof mirrorPair>>>;
export const HOUR = 3_600_000;
export const MINUTE = 60_000;
export const DAY = 24 * HOUR;

export interface Installed {
  id: string;
  installId: string;
}

/** A bundle that the desktop built for this agent. */
export async function bundleOf(h: Pair): Promise<RunBundleV1> {
  await h.load([said('Ready')]);
  const conversationId = await h.talk();
  const { runId } = await h.send(conversationId, 'Get ready');
  await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
  return JSON.parse(
    h.host
      .prepare('select bundle_json from link_runs where run_id = ?')
      .pluck()
      .get(runId) as string,
  ) as RunBundleV1;
}

type Create = Parameters<Pair['t']['client']['automations']['create']>[0];

/** On this computer, and it fires here. */
export async function automation(
  h: Pair,
  { cron = '0 * * * *', ...more }: Partial<Create> & { cron?: string } = {},
): Promise<string> {
  const { value } = await h.t.client.automations.create({
    ...{ name: 'Watch', agentId: h.agentId as `agt_${string}`, prompt: 'Look around' },
    ...{ trigger: { kind: 'schedule', cron, tz: 'UTC' } },
    destination: { kind: 'none', label: '' },
    ...more,
  });
  return value.id;
}

export const installRow = (h: Pair, automationId: string) =>
  h.t.db
    .prepare('select * from host_installs where automation_id = ? order by rowid desc limit 1')
    .get(automationId) as Record<string, string | number | null> | undefined;

/** Puts it on the host with the command of the screen. It is there when this is done. */
export async function install(h: Pair, id: string, copyKnowledge = false): Promise<Installed> {
  const to = { id: id as never, hostId: h.p.id };
  await h.t.client.automations.installOnHost({ ...to, copyKnowledge });
  await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed', last_error: null });
  return { id, installId: String(installRow(h, id)?.['install_id']) };
}

/** A new automation that the host has. */
export const give = async (h: Pair, more: Parameters<typeof automation>[1] = {}) =>
  install(h, await automation(h, more));

/** The runs of an automation as this desktop has them, the oldest first. */
export const runsHere = (h: Pair, automationId: string) =>
  h.t.db
    .prepare(
      `select a.id, a.occurrence_key, a.status, a.origin, a.host_id, a.run_id, a.dup_of_run_id,
         r.status as run, r.conversation_id, h.kind
         from automation_runs a left join runs r on r.id = a.run_id
         left join host_runs h on h.run_id = a.run_id
        where a.automation_id = ? order by a.created_at, a.rowid`,
    )
    .all(automationId) as Record<string, string | null>[];

/** The policy of a desktop that allows exactly what this bundle allowed. */
export function policyOf(bundle: Pick<RunBundleV1, 'agent' | 'guardrails'>, at: number) {
  const { rules, limits, egress, denylistExtra, permissions } = bundle.guardrails;
  const agents = [{ agentId: bundle.agent.id, permissions, grants: [] }];
  return {
    ...{ v: 1, at, killSwitch: false, rules, limits, egress, denylistExtra, agents },
  } as PolicySnapshotV1;
}

/** Hours go by on the host alone. */
export async function pass(h: Pair, ms: number, step = 60_000): Promise<void> {
  for (let left = ms; left > 0; left -= step) {
    h.p.host.clock.advance(Math.min(step, left));
    await new Promise((done) => setImmediate(done));
  }
}

export const AT_WORK = "select count(*) from automation_runs where status in ('queued', 'running')";

/** Hours go by on both computers. What fires ends before more time goes by. */
export async function together(h: Pair, ms: number, step = HOUR / 4): Promise<void> {
  for (let left = ms; left > 0; left -= step) {
    h.t.clock.advance(Math.min(step, left));
    await pass(h, Math.min(step, left), step);
    await h
      .until(() => [h.host, h.t.db].map((db) => db.prepare(AT_WORK).pluck().get()))
      .toEqual([0, 0]);
  }
}

/**
 * The next full hour comes on both, and the link is there all the time: a jump of more than 45 s
 * ends it, so the last minutes go by in small steps.
 */
export async function onTheHour(h: Pair, automationId: string) {
  const both = (ms: number) => {
    h.t.clock.advance(ms);
    h.p.host.clock.advance(ms);
  };
  const slowly = { timeout: 30_000, interval: 20 };
  const before = firedBy(h, automationId).length;
  both(Math.max(0, HOUR - (h.p.host.clock.now() % HOUR) - 5 * 60_000));
  await expect.poll(() => (both(1_000), h.p.link().state), slowly).toBe('linked');
  const over = () => firedBy(h, automationId).filter(({ status }) => status === 'success').length;
  await expect.poll(() => (both(2_000), over()), slowly).toBeGreaterThan(before);
  return firedBy(h, automationId);
}

export const firedBy = (h: Pair, automationId: string) =>
  h.host
    .prepare(
      `select a.id, a.occurrence_key, a.status, r.status as run, r.hold_reason, l.kind, l.install_id,
         r.id as run_id
         from automation_runs a left join runs r on r.id = a.run_id
         left join link_runs l on l.run_id = r.id
        where a.automation_id = ? order by a.created_at, a.rowid`,
    )
    .all(automationId) as Record<string, string | null>[];

/** Every file of the host's own folder that holds this text. */
export function findIn(folder: string, canary: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((name) => {
    const path = join(folder, name);
    return statSync(path).isFile() && readFileSync(path).includes(canary);
  });
}

/**
 * Hours of the host alone, until this many runs of the automation are over. A run that began ends
 * before more minutes go by: a request of it that is on its way would run into its time limit.
 */
export async function fire(h: Pair, automationId: string, runs: number, step = HOUR) {
  const all = () => firedBy(h, automationId).map(({ status }) => String(status));
  const over = () =>
    all().filter((status) => !['queued', 'running', 'skipped'].includes(status)).length;
  // The hour has come, and its row is not there yet: on a slow computer that takes a while.
  const due = h.host.prepare(
    'select count(*) from automations where id = ? and enabled = 1 and next_run_at <= ?',
  );
  const atWork = () =>
    due.pluck().get(automationId, h.p.host.clock.now()) !== 0 ||
    all().some((status) => status === 'queued' || status === 'running');
  const soon = { timeout: 8_000 };
  while (over() < runs) {
    const before = over();
    for (let left = step; left > 0; left -= MINUTE) {
      await pass(h, Math.min(MINUTE, left));
      if (atWork())
        await expect.poll(() => (h.p.host.clock.advance(100), atWork()), soon).toBe(false);
    }
    await expect.poll(() => (h.p.host.clock.advance(1_000), over()), soon).toBeGreaterThan(before);
  }
  return firedBy(h, automationId);
}

/** Both statements are agreed to, as the dialog sends it. */
export const optIn = (h: Pair, more: object = {}) =>
  h.t.client.hosts.setAutonomy({ id: h.p.id, enabled: true, ackVersion: 1, ...more });

export const alone = (h: Pair) => autonomyOf(h.t.core)!;

export const indexOf = (h: Pair) =>
  h.t.db
    .prepare('select ref, kind, state, scope_json as scope from host_vault_index order by ref')
    .all() as { ref: string; kind: string; state: string; scope: string }[];

export const vaultOf = (h: Pair) =>
  h.host.prepare('select ref, kind, scope_json as scope from host_vault order by ref').all() as {
    ref: string;
    kind: string;
    scope: string;
  }[];

/** The value that no file of the host may hold: the key that a run of the desktop sent there. */
export const keyOf = (h: Pair) => h.t.providerKey;
