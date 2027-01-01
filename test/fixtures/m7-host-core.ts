import { createHmac } from 'node:crypto';
import type { AutomationRun } from '@koda/contracts/entities/automation-runs';
import type { AutomationDraft } from '@koda/contracts/entities/automations';
import type { WriteTx } from '../../src/core/db';
import { createTestIdGenerator } from '../../src/core/kernel';
import {
  valueText,
  type AutomationIntakeV1,
  type AutomationSpecV1,
  type HandledEntry,
  type HostObserved,
  type HostRun,
  type Install,
} from '../../src/core/work/hosts';
import type { SourceDefinition } from '../../src/core/work/intake';
import { intakeHarness, OWNER } from '../../src/core/work/intake/testing';

/**
 * A host that runs on its own: the automations and the intake of the Core over their own database
 * and their own clock, so what this computer hands over wrongly really fires twice. The process, the
 * model and the vault of a host are left out. `intakeHarness` stands in for those.
 */

type Base = Parameters<typeof intakeHarness>[0];
const DAY = 24 * 3_600_000;
const MINUTE = 60_000;

const TABLES = `
create table if not exists fake_applied (
  automation_id text primary key, install integer not null, generation integer not null,
  rev integer not null, state text not null, stopped text, lease_until integer,
  final text, fired_through integer);
create table if not exists fake_sent (run_id text primary key);
`;

interface Applied {
  automation_id: string;
  install: number;
  generation: number;
  rev: number;
  state: 'active' | 'paused' | 'removed';
  /** Why it stopped by itself (L24b §4.8 rule 2). */
  stopped: 'lease_expired' | 'orphan_stopped' | null;
  lease_until: number | null;
  final: string | null;
}

/** One install in the reconcile call (L24b §5.33.4). */
export interface Order {
  automationId: string;
  install: number;
  generation: number;
  desired: Install['desired'];
  rev: number;
  resumeAfter: number | null;
  /** Null: until the person changes it. */
  leaseDays: number | null;
  spec?: AutomationSpecV1;
}

/** A stored trigger names its source as the UI does. */
function draftOf(trigger: AutomationSpecV1['trigger']) {
  if (trigger.kind !== 'event') return trigger;
  const { integrationId: source, ...rest } = trigger;
  return { ...rest, source };
}

export type Report = HostObserved & { webhookPath: string | null };

/** `base`: a database of its own. `start`: what its clock says when it is set up. */
export async function hostCore(
  base: Base,
  { sources, start }: { sources: readonly SourceDefinition[]; start: number },
) {
  base.clock.sleep(start - base.clock.now());
  const x = intakeHarness({ ...base, ids: createTestIdGenerator(base.clock, 77) }, sources);
  const { h } = x;
  const { conn } = h.db;
  conn.exec(TABLES);
  const answers = {
    /** What the agent says. Null: it goes on. */
    text: ((): string | null => 'Ready') as (automationId: string) => string | null,
  };

  const applied = (id: string) =>
    conn.prepare<[string], Applied>('select * from fake_applied where automation_id = ?').get(id);
  const all = () => conn.prepare<[], Applied>('select * from fake_applied order by rowid').all();
  function keep(id: string, values: Partial<Applied>) {
    const names = Object.keys(values);
    conn
      .prepare(
        `update fake_applied set ${names.map((name) => `${name} = @${name}`).join(', ')}
          where automation_id = @id`,
      )
      .run({ ...values, id });
  }

  /** A stop of the process and its next start: what it reads then is what the database says. */
  async function restart() {
    await x.down();
    await x.up();
  }

  function addAgent(id: string) {
    if (h.agents.has(id)) return;
    conn
      .prepare(
        `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
           output_dir, sort_key, created_at, updated_at)
         values (?, ?, ?, 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
      )
      .run(id, id, id);
    h.agents.set(id, { name: id, state: 'active', maxRunSeconds: null });
  }
  function addAccount(source: string, id: string) {
    if (x.accounts.has(id)) return;
    x.accounts.set(id, {
      id,
      integrationId: source,
      status: 'connected',
      isDefault: true,
      actor: null,
    });
    h.state.connected.add(id);
    conn
      .prepare(
        `insert into integration_accounts
           (id, integration_id, external_id, name, handle, auth_method, connected_at)
         values (?, ?, ?, 'x', 'x', 'token', 0)`,
      )
      .run(id, source, id);
  }

  /** The template bundle: the row, what was handled before it, and from when it counts. */
  async function install(spec: AutomationSpecV1, { resumeAfter }: Order) {
    const id = spec.automationId;
    const { trigger, agentId } = spec;
    if (agentId === null) throw new Error('no agent');
    addAgent(agentId);
    if (trigger.kind === 'event' && trigger.accountId)
      addAccount(trigger.integrationId, trigger.accountId);
    const draft = {
      name: spec.name,
      agentId,
      prompt: spec.prompt,
      trigger: draftOf(trigger),
      destination: { kind: 'none', label: '' },
      maxRunSeconds: spec.maxRunSeconds,
      maxRunsPerHour: spec.maxRunsPerHour,
    } as AutomationDraft;
    if (h.row(id) as unknown) {
      await h.service.update({ id: id as never, patch: draft as never }, OWNER);
      h.service.setEnabled({ id: id as never, enabled: true }, OWNER);
    } else {
      const { value } = await h.service.create(draft, OWNER);
      h.db.write((tx) => {
        tx.conn.pragma('defer_foreign_keys = on');
        tx.conn.prepare('update automations set id = ? where id = ?').run(id, value.id);
      });
    }
    await x.flush();
    const last = resumeAfter ?? spec.intake?.lastScheduledAt ?? null;
    h.db.write((tx) => {
      tx.conn.prepare('update automations set last_scheduled_at = ? where id = ?').run(last, id);
      // It read its first position before it had the one of this computer.
      tx.conn.prepare('delete from event_polls').run();
      if (spec.intake) seed(tx, id, spec.intake);
    });
    await restart();
  }

  function seed(tx: WriteTx, id: string, intake: AutomationIntakeV1) {
    const keys = intake.handled.filter((entry) => entry.form === 'key');
    const deliveries = intake.handled.filter((entry) => entry.form === 'delivery');
    x.intake.handOver.adopt(tx, {
      automationId: id,
      hostId: 'seed',
      handled: keys,
      through: intake.firedThrough ?? 0,
      cursors: intake.cursors,
      leftAt: 0,
      backAt: 0,
    });
    h.automations.handOver.reserve(tx, id, deliveries);
  }

  /** `AutomationIntakeV1` of what it fired or filtered (L18 §5.13.3). */
  function intakeOf(id: string): AutomationIntakeV1 {
    const row = h.row(id);
    const handled: HandledEntry[] = h.automations.handOver
      .deliveries(id)
      .map((delivery) => ({ form: 'delivery' as const, ...delivery }));
    const events = conn
      .prepare(
        `select e.payload, k.seen_at as at from events e
           join event_keys k on k.event_id = e.id where e.name = 'integration.event_received'`,
      )
      .all() as { payload: string; at: number }[];
    if (row.trigger_kind === 'event')
      for (const { payload, at } of events) {
        const event = JSON.parse(payload) as {
          source: string;
          accountId: string;
          dedupKey: string;
          payloadBlobId: string;
        };
        const { source, accountId, dedupKey } = event;
        const own = /:([^:]+):desktop:\d+$/.exec(dedupKey)?.[1];
        if (own === undefined)
          handled.push({ form: 'key', source, accountId, dedupKey, at } as never);
        else {
          const { resource, fields } = JSON.parse(
            x.blobs.get(event.payloadBlobId)?.json ?? '{}',
          ) as {
            resource: { id: string };
            fields: Record<string, unknown>;
          };
          handled.push({
            form: 'value',
            source,
            accountId,
            itemId: resource.id,
            field: own,
            toValue: valueText(fields[own]),
            at,
          } as never);
        }
      }
    const { cursors } = x.intake.handOver.seed(id, 1);
    return {
      automationId: id as never,
      lastScheduledAt: row.last_scheduled_at,
      handled,
      cursors: cursors.map((at) => ({ ...at, vendorVersions: {} })) as never,
      firedThrough: h.now(),
    };
  }

  const enable = (id: string, enabled: boolean) =>
    void h.service.setEnabled({ id: id as never, enabled }, OWNER);

  /** The lease ran out, or its vault is gone. */
  function stop(id: string, stopped: NonNullable<Applied['stopped']>) {
    enable(id, false);
    keep(id, { stopped });
  }

  async function finishRuns() {
    const open = conn
      .prepare(
        "select id, automation_id from automation_runs where status = 'running' and run_id is not null",
      )
      .all() as { id: string; automation_id: string }[];
    for (const run of open) {
      const text = answers.text(run.automation_id);
      const runId = conn
        .prepare('select run_id from automation_runs where id = ?')
        .pluck()
        .get(run.id) as string;
      if (text !== null)
        await h.end(
          text.startsWith('!') ? { status: 'failed', code: 'net.offline' } : { text },
          runId,
        );
    }
  }

  const pathOf = (id: string) => {
    const { webhook_token: token } = h.row(id);
    return token === null ? null : `/hooks/${token}`;
  };

  const host = {
    x,
    answers,
    now: () => h.now(),
    applied,
    stop,
    restart,
    /** Time on this side alone. */
    async pass(ms: number, step = 5 * MINUTE) {
      for (let left = ms; left > 0; left -= step) {
        for (const { automation_id: id, lease_until: until, state, stopped } of all())
          if (state === 'active' && !stopped && until !== null && h.now() >= until)
            stop(id, 'lease_expired');
        h.clock.advance(Math.min(step, left));
        await x.flush();
        await finishRuns();
      }
    },
    /** Reconcile, one install: applied in this database before it answers. */
    async apply(order: Order): Promise<Report> {
      const { automationId: id, desired, generation } = order;
      const before = applied(id);
      const leaseUntil = order.leaseDays === null ? null : h.now() + order.leaseDays * DAY;
      const here = before?.install === order.install ? before : undefined;
      if (desired === 'removed') {
        if (!here) return { automationId: id as never, state: 'unknown', webhookPath: null };
        // A removal that is asked for again is answered with the same intake.
        if (here.final === null) {
          const final = JSON.stringify(intakeOf(id));
          enable(id, false);
          keep(id, { state: 'removed', final, generation, stopped: null });
        }
        return {
          automationId: id as never,
          state: 'removed',
          intake: JSON.parse(applied(id)?.final ?? '') as AutomationIntakeV1,
          webhookPath: null,
        };
      }
      if (here?.state === 'removed')
        return { automationId: id as never, state: 'tombstoned', webhookPath: null };
      const resumed = here?.stopped != null;
      if (!here) {
        if (!order.spec) throw new Error('a new install without its template');
        await install(order.spec, order);
        conn
          .prepare(
            `insert into fake_applied (automation_id, install, generation, rev, state)
             values (?, ?, ?, ?, 'active') on conflict do update set install = excluded.install,
               generation = excluded.generation, rev = excluded.rev, state = 'active',
               stopped = null, final = null`,
          )
          .run(id, order.install, generation, order.rev);
      } else if (order.spec && here.rev !== order.rev) {
        const { name, prompt, trigger } = order.spec;
        await h.service.update(
          { id: id as never, patch: { name, prompt, trigger: draftOf(trigger) } as never },
          OWNER,
        );
        keep(id, { rev: order.rev });
      }
      const paused = desired === 'paused';
      const newer = !here || here.generation !== generation;
      const on = h.row(id).enabled === 1;
      if (paused && on) enable(id, false);
      // Only a new wish clears a pause of its own. A stop is cleared by the answer itself.
      if (!paused && !on && (newer || resumed)) enable(id, true);
      const now = h.row(id);
      const active = now.enabled === 1;
      keep(id, {
        generation,
        lease_until: leaseUntil,
        stopped: null,
        state: active ? 'active' : 'paused',
      });
      await x.flush();
      return {
        automationId: id as never,
        state: active ? 'active' : 'paused',
        ...(active
          ? {}
          : {
              pausedReason:
                now.paused_reason === 'failures' ? 'failures' : (here?.stopped ?? 'desktop'),
            }),
        ...(now.last_scheduled_at === null ? {} : { lastScheduledAt: now.last_scheduled_at }),
        consecutiveFailures: now.consecutive_failures,
        ...(resumed ? { resumed } : {}),
        webhookPath: pathOf(id),
      };
    },
    /** Runs that ended and were not acknowledged, oldest first. */
    async unsent(hostId: string): Promise<HostRun[]> {
      const pages = await Promise.all(
        all().map(({ automation_id: id }) => h.service.runs({ id: id as never, limit: 200 })),
      );
      const sent = new Set(conn.prepare('select run_id from fake_sent').pluck().all());
      return pages
        .flatMap(({ items }) => items as AutomationRun[])
        .filter((run) => run.endedAt !== null && !sent.has(run.id))
        .reverse()
        .map((run) => ({
          run: { ...run, origin: 'host', hostId: hostId as never },
          occurrenceKey: conn
            .prepare('select occurrence_key from automation_runs where id = ?')
            .pluck()
            .get(run.id) as string | null,
        }));
    },
    /** A run that was fired before a removal goes on, and its end is still to come. */
    busy: (id: string) =>
      conn
        .prepare('select 1 from automation_runs where automation_id = ? and ended_at is null')
        .get(id) !== undefined,
    acknowledge(ids: readonly string[]) {
      for (const id of ids)
        conn.prepare('insert into fake_sent values (?) on conflict do nothing').run(id);
    },
    /** What its agent said in a run. */
    said: (runId: string) => h.finals.get(runId) ?? '',
    runNow: async (id: string, cause: 'manual' | 'test') => {
      const { value } = await (cause === 'manual'
        ? h.service.runNow({ id: id as never }, OWNER)
        : h.service.test({ id: id as never }, OWNER));
      return value.runId as string;
    },
    /** What this side took for its own. */
    fired: (id: string) =>
      conn
        .prepare(
          `select coalesce(occurrence_key, cause) from automation_runs
            where automation_id = ? and skip_reason is not 'missed' order by rowid`,
        )
        .pluck()
        .all(id) as string[],
    /** A signed delivery that reaches its own listener. */
    async post(id: string, delivery: string, body = '{}') {
      if (!applied(id)) return { status: 404 };
      const { webhook_secret_ref: ref } = h.row(id);
      const at = String(Math.floor(h.now() / 1_000));
      const v1 = createHmac('sha256', h.secrets.get(ref ?? '') ?? '')
        .update(`${at}.${body}`)
        .digest('hex');
      const answer = await h.request(
        pathOf(id) ?? '',
        { 'koda-signature': `t=${at},v1=${v1}`, 'koda-delivery': delivery },
        body,
      );
      await x.flush();
      await finishRuns();
      return { status: answer.status };
    },
    close: () => x.close(),
  };
  return host;
}

export type HostCore = Awaited<ReturnType<typeof hostCore>>;
