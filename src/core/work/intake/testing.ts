import { createHmac } from 'node:crypto';
import { createKernelMeta } from '../../db';
import type { AutomationDraft } from '@koda/contracts/entities/automations';
import { KodaError } from '../../kernel';
// The intake is only worth testing over real automations, and their harness is no part of their API.
// eslint-disable-next-line boundaries/dependencies -- a test helper, used by the tests of this folder
import { automationHarness, OWNER } from '../automations/testing';
import { eventNames } from './catalog';
import { createEventIntake } from './create';
import type { KeySet } from './google-jwt';
import type {
  AccountFacts,
  DeliveryReceiver,
  EventInterest,
  KodaFacts,
  LinkInterest,
  PollResult,
  SourceDefinition,
  VendorEvent,
  VendorItem,
  VendorOccurrence,
} from './ports';

/** The intake over a real database and real automations. The vendor is a table a test fills. */

export const TEAM = 'linear-team:T1';

type Observed = Partial<Omit<VendorItem, 'kind'>>;

export const issue = (id: string, patch: Observed = {}): VendorItem => ({
  kind: 'item',
  occurredAt: null,
  actor: { id: 'grace' },
  resource: TEAM,
  item: { kind: 'issue', id },
  thread: id,
  fields: { status: patch.state?.['status'] ?? null },
  raw: { id },
  state: { status: 'todo' },
  version: null,
  ...patch,
});

export const occurrence = (
  event: string,
  id: string,
  patch: Partial<Omit<VendorOccurrence, 'kind' | 'event'>> = {},
): VendorOccurrence => ({
  kind: 'occurrence',
  event,
  key: `${event}:${id}`,
  occurredAt: null,
  actor: { id: 'grace', name: 'Grace' },
  resource: TEAM,
  item: { kind: 'comment', id },
  thread: 'i1',
  title: 'Tides',
  fields: {},
  raw: { id, text: 'hello' },
  ...patch,
});

/** A source that answers what the test put there, and counts what it was asked. */
export function fakeVendor() {
  const state = {
    /** Answers of the next polls. After them a poll finds nothing new. */
    polls: [] as (Partial<PollResult> | KodaError)[],
    delivery: [] as readonly VendorEvent[],
    current: null as VendorItem | null,
    calls: { poll: 0, read: 0 },
    interests: [] as EventInterest[],
    hooks: new Map<string, { url: string; secretRef: string; events: readonly string[] }>(),
    hookError: null as KodaError | null,
    hang: false,
    /** What a hook call does before it answers. */
    onHook: null as (() => void) | null,
  };
  let serial = 0;
  const hookCall = async () => {
    state.onHook?.();
    if (state.hang) await new Promise(() => undefined);
    if (state.hookError) throw state.hookError;
  };
  return {
    state,
    adapter: {
      poll(_resource, cursor, _signal, interest) {
        state.calls.poll += 1;
        state.interests.push(interest);
        const next = state.polls.shift() ?? {};
        if (next instanceof KodaError) return Promise.reject(next);
        serial += 1;
        return Promise.resolve({
          events: [],
          cursor: cursor === null ? 'c0' : `c${serial}`,
          nextPollAt: 0,
          ...next,
        });
      },
      ingest: () => Promise.resolve(state.delivery),
      read() {
        state.calls.read += 1;
        return Promise.resolve(state.current);
      },
      async registerHook(_resource, { url, secretRef, events }) {
        await hookCall();
        const vendorHookId = `wh_${(serial += 1)}`;
        state.hooks.set(vendorHookId, { url, secretRef, events });
        return { vendorHookId };
      },
      async updateHook(_resource, { vendorHookId, url, secretRef, events }) {
        await hookCall();
        state.hooks.set(vendorHookId, { url, secretRef, events });
      },
      async removeHook(_resource, vendorHookId) {
        await hookCall();
        state.hooks.delete(vendorHookId);
      },
    } satisfies SourceDefinition['adapter'],
  };
}

export type FakeVendor = ReturnType<typeof fakeVendor>;

/** The shape of a source with creations, comments and one field that changes. */
export function sourceOf(
  source: string,
  vendor: FakeVendor,
  patch: Partial<SourceDefinition> = {},
): SourceDefinition {
  return {
    source,
    events: [
      { name: 'issue.created', fields: ['status'], scope: 'team', created: true },
      { name: 'issue.status_changed', fields: ['status'], scope: 'team' },
      { name: 'issue.assigned', fields: ['assignee'], scope: 'team' },
      { name: 'comment.created', fields: ['author'], scope: 'team', created: true },
    ],
    paths: { poll: true, webhook: true },
    adapter: vendor.adapter,
    resources: (_account, _event, scope) =>
      (scope?.ids.length ? scope.ids : ['*']).map((id) => `linear-team:${id}`),
    changed: ({ field }) =>
      field === 'status' ? 'issue.status_changed' : field === 'assignee' ? 'issue.assigned' : null,
    webhook: { scheme: 'jira', recorded: true, secret: 'koda', koda: true },
    ...patch,
  };
}

const TEST_KEY = 'a secret of this test';

type TestBase = Parameters<typeof automationHarness>[0];

export function intakeHarness(t: TestBase, sources: readonly SourceDefinition[]) {
  const accounts = new Map<string, AccountFacts & { actor: string | null }>();
  const names = eventNames(sources);
  const h = automationHarness(t, names);
  const blobs = new Map<string, { json: string; owners: Set<string> }>();
  const values = new Map<string, string>();
  const links: LinkInterest[] = [];
  /** Resources whose changes the links were not told. */
  const missed: string[] = [];
  const settings = {
    pollSeconds: 60,
    reconcileMinutes: 15,
    baseUrl: 'https://tunnel.test' as string | null,
  };
  const state = {
    googleKeys: { keys: [] } as KeySet,
    locked: false,
    koda: null as KodaFacts | null,
    /** How many reads of a Koda event fail first. */
    kodaFailures: 0,
  };
  const chats: Record<string, DeliveryReceiver> = {};
  let serial = 0;

  function boot() {
    const intake = createEventIntake({
      db: h.db,
      clock: h.clock,
      ids: h.ids,
      feed: h.feed,
      publisher: h.publisher,
      logger: h.logger,
      meta: createKernelMeta(h),
      settings: {
        pollSeconds: () => settings.pollSeconds,
        reconcileMinutes: () => settings.reconcileMinutes,
      },
      sources,
      chats,
      accounts: {
        get: (id) => accounts.get(id),
        list: () => [...accounts.values()],
        actorOf: (id) => accounts.get(id)?.actor ?? null,
      },
      automations: {
        triggers: () => h.automations.external.triggers(),
        fire: (tx, id, start) => h.automations.external.fire(tx, id, start),
        skip: (tx, id, skip) => h.automations.external.skip(tx, id, skip),
      },
      links: {
        interests: () => links,
        missed: (_tx, { resource }) => void missed.push(resource),
      },
      runs: {
        get(runId) {
          const row = h.db.conn
            .prepare(
              `select r.status, r.updated_at, a.automation_id, a.chain_depth from runs r
                 left join automation_runs a on a.run_id = r.id where r.id = ?`,
            )
            .get(runId) as
            | {
                status: string;
                updated_at: number;
                automation_id: string | null;
                chain_depth: number;
              }
            | undefined;
          return (
            row && {
              automationId: row.automation_id,
              chainDepth: row.chain_depth,
              endedAt: ['completed', 'failed', 'cancelled'].includes(row.status)
                ? row.updated_at
                : null,
            }
          );
        },
      },
      koda: {
        describe() {
          if (state.kodaFailures === 0) return state.koda;
          state.kodaFailures -= 1;
          throw new Error('The item could not be read');
        },
      },
      payloads: {
        put(owner, json) {
          const id = `blb_${(serial += 1).toString(16).padStart(64, '0')}`;
          blobs.set(id, { json, owners: new Set([owner]) });
          h.blobs.set(id, json);
          return Promise.resolve(id);
        },
        read: (id) => JSON.parse(blobs.get(id)?.json ?? 'null') as unknown,
        share: (_tx, id, owner) => void blobs.get(id)?.owners.add(owner),
        drop: (_tx, id, owner) => void blobs.get(id)?.owners.delete(owner),
        sweep(keep) {
          for (const { owners } of blobs.values())
            for (const owner of owners) if (!keep(owner)) owners.delete(owner);
        },
      },
      secrets: {
        create(id) {
          const ref = `secret://${h.ids.next('sec')}`;
          values.set(ref, `${TEST_KEY} ${id}`);
          return Promise.resolve(ref);
        },
        store(_id, value) {
          const ref = `secret://${h.ids.next('sec')}`;
          values.set(ref, value);
          return Promise.resolve(ref);
        },
        read(ref) {
          if (state.locked) throw new KodaError('vault.locked');
          const value = values.get(ref);
          if (value === undefined) throw new KodaError('secret.not_found');
          return value;
        },
        claim(_tx, formId) {
          values.set(`secret://${formId}`, TEST_KEY);
          return `secret://${formId}`;
        },
        remove: () => undefined,
      },
      listener: h.automations.listener,
      token: () => h.ids.ulid().padEnd(43, 'x'),
      workEvents: h.automations.workEvents,
      googleKeys: () => Promise.resolve(state.googleKeys),
    });
    names.path = intake.pathOf;
    intake.start();
    return intake;
  }

  h.setBaseUrl(() => settings.baseUrl);
  let current = boot();
  /** What the changes feed does in the Core: definitions changed, so the interest did. */
  const off = h.bus.on('feed.appended', () => current.refresh());

  const flush = async () => {
    for (let i = 0; i < 3; i += 1) {
      await h.flush();
      await current.idle();
    }
  };

  const x = {
    h,
    /** Set before a restart: what takes whole deliveries, by source. */
    chats,
    accounts,
    blobs,
    links,
    missed,
    settings,
    state,
    values,
    flush,
    get intake() {
      return current;
    },
    get service() {
      return current.service;
    },
    addAccount(source: string, patch: Partial<AccountFacts & { actor: string | null }> = {}) {
      const id = h.ids.next('acc');
      accounts.set(id, {
        id,
        integrationId: source,
        status: 'connected',
        isDefault: true,
        actor: null,
        ...patch,
      });
      h.state.connected.add(id);
      h.db.conn
        .prepare(
          `insert into integration_accounts
             (id, integration_id, external_id, name, handle, auth_method, connected_at)
           values (?, ?, ?, 'x', 'x', 'token', 0)`,
        )
        .run(id, source, id);
      return id;
    },
    async watch(source: string, event: string, on: Record<string, unknown> = {}): Promise<string> {
      const agentId = h.addAgent(`Agent ${h.agents.size}`);
      const made = await h.service.create(
        {
          name: 'Watch',
          agentId,
          prompt: 'Handle {{event.title}}',
          trigger: { kind: 'event', source, event, ...on },
        } as AutomationDraft,
        OWNER,
      );
      await flush();
      return made.value.id;
    },
    /** Lets the clock run in steps and everything that follows from each step. */
    async pass(ms: number, step = 60_000) {
      for (let left = ms; left > 0; left -= step) {
        h.clock.advance(Math.min(step, left));
        await flush();
      }
    },
    async down() {
      await current.stop();
      await h.down();
    },
    async up() {
      await h.up();
      h.setBaseUrl(() => settings.baseUrl);
      current = boot();
      await flush();
    },
    async close() {
      off();
      await x.down();
      h.close();
    },
    /** One signed delivery of the `jira` preset. */
    deliver(token: string, id: string, body: object = {}, patch: { secret?: string } = {}) {
      const row = x.subs().find((sub) => sub.token === token);
      const text = JSON.stringify(body);
      const secret = patch.secret ?? values.get(row?.secret_ref ?? '') ?? '';
      return h.request(
        `/events/${token}`,
        {
          'x-hub-signature': `sha256=${createHmac('sha256', secret).update(text).digest('hex')}`,
          'x-atlassian-webhook-identifier': id,
        },
        text,
      );
    },
    /** A subscription that the vendor made through its API. */
    async subscribe(source: string, accountId: string, registration: 'koda' | 'manual' = 'koda') {
      await current.service.register(
        { source, accountId, resource: TEAM, registration } as never,
        OWNER,
      );
      await flush();
      const sub = x.subs().at(-1);
      if (!sub) throw new Error('no subscription');
      return sub;
    },
    received: () => h.eventsNamed('integration.event_received'),
    polls: () => h.db.conn.prepare('select * from event_polls').all() as Record<string, unknown>[],
    subs: () =>
      h.db.conn.prepare('select * from event_subscriptions order by created_at, id').all() as {
        id: string;
        token: string;
        secret_ref: string;
        state: string;
        vendor_hook_id: string | null;
        last_error: string | null;
        last_throttled_at: number | null;
      }[],
  };
  return x;
}

export type IntakeHarness = ReturnType<typeof intakeHarness>;
export { OWNER };
