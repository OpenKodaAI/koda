import { expect, vi } from 'vitest';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { PATIENCE } from '../../../../test/setup/patience';
import { createInProcessClient } from '../testing';
import type { DesktopOptions } from './m4-fixture';
import { twoCores, type HostCoreOptions } from './m10-two-cores-fixture';

/**
 * A desktop that works with an agent on a host with a Core of its own (L24b §4.5): both Cores are
 * real, each with its clock, and the model of the host is the fake one.
 */

export interface LogRow {
  seq: number;
  type: string;
  payload: string;
}
type PairOptions = NonNullable<Parameters<ReturnType<typeof twoCores>>[0]>;
interface Options {
  /** What the world of the desktop has. */
  desktop?: DesktopOptions;
  /** How the Core of the host is made, for each version that runs there. */
  host?: HostCoreOptions | ((version: string, home: string) => HostCoreOptions);
  /** The version that is there already. Null: Koda never was on this host. */
  installed?: string | null;
  /** Before anything of the host is there. */
  offline?: boolean;
  /** The agent programs that the desktop finds. */
  runtimeHost?: PairOptions['runtimeHost'];
  /** What the SSH server of the host allows. */
  server?: PairOptions['server'];
  resources?: PairOptions['resources'];
  /** What the user of the host has in the home folder. */
  before?: (home: string) => void;
  /** The agent may write files without a question. */
  writes?: boolean;
  /** The agent may send messages, and asks first. */
  sends?: boolean;
  /** Nothing asks. */
  full?: boolean;
}
interface RunRow {
  status: string;
  hold_reason: string | null;
  error_code: string | null;
}

/** Less than the time of a test, so that what did not happen has a name. */
const SOON = { timeout: PATIENCE ?? 8_000 };

export const said = (text: string, more: object = {}) => ({
  stream: [{ text }],
  finish: 'stop',
  usage: { input: 9, output: 3 },
  ...more,
});

export const mirrorPair = (start: Parameters<typeof twoCores>[0]) => {
  const pair = twoCores(start);
  return async (options: Options = {}) => {
    const { desktop, host, installed, offline, server, before, writes, full, sends } = options;
    const { resources, runtimeHost } = options;
    const p: Awaited<ReturnType<typeof pair>> = await pair({
      ...desktop,
      ...(installed === undefined ? {} : { installed }),
      ...(server ? { server } : {}),
      ...(resources ? { resources } : {}),
      ...(before ? { before } : {}),
      ...(runtimeHost ? { runtimeHost } : {}),
      host: (home, version) => {
        const there = typeof host === 'function' ? host(version, home) : host;
        return {
          ...there,
          ports: { ...there?.ports, network: { testProviderBase: p.t.server.url } },
        };
      },
    });
    const { t } = p;
    const { providers, agents, conversations } = t.client;
    /** An account of a vendor, with a key and one model. */
    const cloud = async (name: string) => {
      const connection = await providers.addConnection({
        ...{ kind: 'catalog', brand: 'anthropic', name },
      });
      const connectionId = connection.value.id;
      const secretFormId = await t.providerForm();
      const key = await providers.addCredential({
        ...{ connectionId, secretFormId, kind: 'api-key', label: 'Key' },
      });
      const credentialId = key.value.id;
      expect((await providers.test({ credentialId })).value.ok).toBe(true);
      await providers.syncModels({ connectionId });
      const [model] = await providers.models({ connectionId, kind: 'chat' });
      await providers.setModelEnabled({ modelId: model!.id, enabled: true });
      // The list of the fake vendor says nothing about its size.
      t.db
        .prepare(
          "update models set profile_json = json_set(profile_json, '$.contextWindow', 131072)",
        )
        .run();
      return { connectionId, credentialId, modelId: model!.id };
    };
    const { connectionId, credentialId, modelId } = await cloud('Cloud');
    const permissions = {
      ...{ mode: full ? 'full-access' : writes ? 'auto-edit' : 'ask', audience: 'only-me' },
      ...{
        canSendMessages: sends === true,
        canSpendMoney: false,
        canDeleteFiles: false,
        canPublish: false,
      },
    };
    const form = tableForm(connectionId, { modelId, name: 'Rune', permissions });
    const agent = (await agents.create({ form })).value;

    /** The clocks of both computers go on while the test waits. */
    const until = <T>(ask: () => T) =>
      expect.poll(() => {
        t.clock.advance(10);
        if (p.starts().length) p.host.clock.advance(10);
        return ask();
      }, SOON);
    const folders = t.db
      .prepare("select capabilities ->> '$.folders.home' is not null from hosts where id = ?")
      .pluck();
    const probed = () => folders.get(p.id);
    const connected = async () => {
      await p.trust();
      await p.reaches('linked');
      await p.cores().current(p.id)!.ready;
      // The rules for a run on the host name its folders, which the first probe finds.
      await until(probed).toBe(1);
    };
    const talk = async (title = 'On the host', agentId = agent.id) =>
      (
        await conversations.create({
          ...{ kind: 'session', title, agentIds: [agentId], hostId: p.id },
        })
      ).value.id;
    const run = (id: string) =>
      t.db.prepare('select status, hold_reason, error_code from runs where id = ?').get(id) as
        RunRow | undefined;
    const mirror = (conversationId: string) =>
      t.db
        .prepare(
          `select id, sync_state, mirror_of, last_seq, status from sessions
            where conversation_id = ? order by rowid desc limit 1`,
        )
        .get(conversationId) as {
        id: string;
        sync_state: string | null;
        mirror_of: string | null;
        last_seq: number;
        status: string;
      };
    /** The numbers of a page follow the log. Its times are the ones of the host too. */
    const logOf = (db: typeof t.db, sessionId: string | null) =>
      db
        .prepare('select seq, type, payload from session_events where session_id = ? order by seq')
        .all(sessionId) as LogRow[];
    let rules = 0;
    if (!offline) await connected();
    return {
      ...{
        p,
        t,
        cloud,
        connectionId,
        credentialId,
        modelId,
        agentId: agent.id,
        until,
        connected,
        talk,
        run,
        mirror,
      },
      /** The link is gone, and stays that way until `back`. */
      async away() {
        p.server.link.cut({ refuse: true });
        await until(() => p.cores().current(p.id)).toBeUndefined();
      },
      async back() {
        p.server.link.restore();
        await t.client.hosts.connect({ id: p.id });
        await until(() => p.link().state).toBe('linked');
        await p.cores().current(p.id)!.ready;
      },
      /** The clock of the host jumps. That ends the link too, and it comes back at once. */
      async later(ms: number) {
        const before = p.cores().current(p.id);
        p.host.clock.advance(ms);
        // Between two looks it may have come back already: then it is another link.
        await until(() => p.cores().current(p.id) !== before).toBe(true);
        await this.back();
      },
      hostRun: (runId: string) =>
        t.db
          .prepare(
            `select state, pending_control, input_json, bundle_sha256
               from host_runs where run_id = ?`,
          )
          .get(runId) as Record<string, unknown> | undefined,
      hostRunsOf: (runId: string) =>
        p.host.core.db.conn.prepare('select id, status from runs where id = ?').all(runId),
      /** Every call that reached the host, in their order. */
      linkCalls: () =>
        p.host.sink.records.flatMap(({ msg, procedure }) =>
          msg === 'link call' ? [String(procedure)] : [],
        ),
      /** The newest Core of the host. */
      get host() {
        return p.host.core.db.conn;
      },
      async send(conversationId: string, text: string, uploadIds: string[] = []) {
        const sent = await t.client.sessions.send({
          conversationId,
          text,
          uploadIds,
          delivery: 'queue',
        });
        return sent.value;
      },
      /**
       * The host has the run and the desktop never hears of it: the link breaks in the transaction
       * that writes it. The run was sent while the link was away.
       */
      async loseAnswer(runId: string) {
        const { db } = p.host.core;
        const write = db.write.bind(db);
        const spy = vi.spyOn(db, 'write').mockImplementation(((fn: never) => {
          const value: unknown = write(fn);
          if (db.conn.prepare('select 1 from link_runs where run_id = ?').get(runId)) {
            spy.mockRestore();
            p.server.link.cut({ refuse: true });
          }
          return value;
        }) as typeof db.write);
        p.server.link.restore();
        await until(() => this.hostRunsOf(runId)).toHaveLength(1);
        await until(() => p.cores().current(p.id)).toBeUndefined();
      },
      /** The run was sent, and the link broke before the host heard of it. */
      async loseRequest(runId: string) {
        const { db } = t.core;
        const write = db.write.bind(db);
        const state = db.conn.prepare('select state from host_runs where run_id = ?').pluck();
        const spy = vi.spyOn(db, 'write').mockImplementation(((fn: never) => {
          const value: unknown = write(fn);
          if (state.get(runId) === 'dispatching') {
            spy.mockRestore();
            p.server.link.cut({ refuse: true });
          }
          return value;
        }) as typeof db.write);
        p.server.link.restore();
        await until(() => state.get(runId)).toBe('dispatching');
        await until(() => p.cores().current(p.id)).toBeUndefined();
      },
      /** One question and its answer, from the first word to the last. */
      async ask(conversationId: string, text: string, uploadIds: string[] = []) {
        const { runId, messageId } = await this.send(conversationId, text, uploadIds);
        await until(() => run(runId)).toMatchObject({ status: 'completed' });
        await until(() => mirror(conversationId).sync_state).toBe('live');
        return messageId;
      },
      /** What a million tokens cost, on the desktop. The host is told with each run. */
      price(input: number, output: number, id = modelId) {
        const key = `test/${id.split(':')[1] ?? id}`;
        t.db.prepare('update models set catalogue_key = ? where id = ?').run(key, id);
        t.db
          .prepare("insert into price_rules values (?, ?, 1, 0, 'user', ?, 0)")
          .run(
            `prr_01JT${String((rules += 1)).padStart(22, '0')}`,
            key,
            JSON.stringify({ base: { input, output }, currency: 'USD' }),
          );
      },
      load: (turns: object[], id = connectionId) =>
        createInProcessClient(p.host.core).test.fakeModel.load({
          connectionId: id,
          script: { turns },
        }),
      calls: async (id = connectionId) =>
        (await createInProcessClient(p.host.core).test.fakeModel.calls({ connectionId: id })).calls,
      /** A clock that jumps before the model was asked does not count for a late answer. */
      async asked(times: number) {
        await until(async () => (await this.calls()).length).toBeGreaterThanOrEqual(times);
      },
      /** What the desktop and the host have of a session, side by side. */
      logs(conversationId: string) {
        const { id, mirror_of } = mirror(conversationId);
        return { here: logOf(t.db, id), there: logOf(p.host.core.db.conn, mirror_of) };
      },
      said: async (conversationId: string) =>
        (await t.client.messages.list({ conversationId, limit: 50 })).items.map((message) => ({
          id: message.id,
          author: message.author.kind,
          branch: message.branch,
          ...(message.pending ? { pending: message.pending.state } : {}),
          text: message.blocks
            .flatMap((block) => (block.type === 'text' ? [block.markdown] : []))
            .join(''),
          status: message.status,
        })),
    };
  };
};

interface Linked {
  p: { id: string; cores: Awaited<ReturnType<ReturnType<typeof twoCores>>>['cores'] };
}
/** A host that is not ours: it answers this call otherwise. The result makes it honest again. */
export function replaced(
  h: Linked,
  area: string,
  name: string,
  answer: (honest: (input: unknown) => unknown, input: unknown) => unknown,
) {
  const session = h.p.cores().current(h.p.id)!;
  const { call } = session;
  const over = <T extends object>(whole: T, key: string, value: unknown): T =>
    new Proxy(whole, { get: (all, asked) => (asked === key ? value : Reflect.get(all, asked)) });
  const services = Reflect.get(call.hostlink, area) as Record<string, (input: unknown) => unknown>;
  const given = async (input: unknown) => answer((asked) => services[name]!(asked), input);
  const hostlink = over(call.hostlink, area, over(services, name, given));
  Object.assign(session, { call: over(call, 'hostlink', hostlink) });
  return () => Object.assign(session, { call });
}

/** The same for one that does what it is asked, and changes its answer. */
export const lie = (h: Linked, area: string, name: string, change: (answer: never) => object) =>
  replaced(h, area, name, async (honest, input) => change((await honest(input)) as never));
