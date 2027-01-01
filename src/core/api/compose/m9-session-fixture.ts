import { setTimeout as sleep } from 'node:timers/promises';
import { onTestFinished, vi } from 'vitest';
import type { ComputerSessionView } from '@koda/contracts/entities/computer';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { Principal } from '@koda/contracts/principal';
import { DEVICE_SCOPES } from '@koda/contracts/procedure-meta';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { assertLedger, programsOf } from '../../../../test/invariants';
import { createDesktopHost, type ComputerActor } from '../../computer';
// eslint-disable-next-line boundaries/dependencies -- the screen and the driver of the module's own tests
import { fakeDesktop } from '../../computer/session/testing';
import { FakeClock } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';
import { computerOf } from '../compose';

export const POLL = { timeout: 15_000 };

interface ModelServer {
  url: string;
  close(): Promise<void>;
}

/** The Cores of a test file, which share one model server. `close` is for `afterAll`. */
export function sessionCores(start: () => Promise<ModelServer>) {
  let server: Promise<ModelServer> | undefined;
  return {
    sessionCore: async (options?: Parameters<typeof sessionCoreAt>[1]) =>
      sessionCoreAt((await (server ??= start())).url, options),
    close: async () => (await server)?.close(),
  };
}

/** The half of main that `buildDesktop` gets, with the driver of the tests. */
function mainOf(desk: ReturnType<typeof fakeDesktop>) {
  desk.facts.answer = (method) =>
    method === 'computer.permissions'
      ? { screen: 'unsupported', accessibility: 'unsupported' }
      : undefined;
  const { inbox } = createDesktopHost({ clock: new FakeClock(0) });
  return { inbox, host: () => desk.platform.host, close: () => undefined };
}

/** A Core with a screen, whose runs think for two hours of the clock, so that a test holds them in `running`. */
async function sessionCoreAt(
  url: string,
  {
    screen = true,
    dataDir,
    clockStart,
    ports = {},
  }: {
    /** `main`: through the ports, so the setting and the stop hotkey are the real ones. */
    screen?: boolean | 'main';
    dataDir?: string;
    /** Of a Core that starts again: later than the first one, or its ids are the same. */
    clockStart?: number;
    /** Instead of the ones here, for a Core with another main. */
    ports?: NonNullable<NonNullable<Parameters<typeof openTestCore>[2]>['ports']>;
  } = {},
) {
  const home = tempDir('koda-session-home-');
  let clock = new FakeClock(0);
  // The Core makes its clock itself, so the driver reads it late.
  const late = new Proxy(clock, { get: (_, key) => Reflect.get(clock, key, clock) as unknown });
  const desk = fakeDesktop(late);
  const t = openTestCore({}, dataDir, {
    ...(screen === true ? { desktop: desk.platform } : {}),
    ...(clockStart === undefined ? {} : { clockStart }),
    // A paired device with everything a person can give it.
    guards: { scopes: { scopesOf: () => [...DEVICE_SCOPES] } },
    ports: {
      hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home.path }),
      network: { testProviderBase: url },
      ...(screen === 'main' ? { desktop: mainOf(desk) } : {}),
      ...ports,
    },
  });
  clock = t.clock;
  desk.state.lastInput = clock.monotonic() - 3_600_000;
  let open = true;
  const end = (how: () => void) => {
    if (open) how();
    open = false;
  };
  const client = createInProcessClient(t.core);
  let drains = false;
  const gone = programsOf([home.path, t.dataDir]);
  onTestFinished(async () => {
    // I1 and I8 of L28 §5.7. The Core of the test scans for canaries when it closes.
    try {
      if (open) await assertLedger(client, t.core.db.conn);
      if (open && drains) await t.core.drain('quit', 15_000);
    } finally {
      end(t.close);
      await gone();
      home.cleanup();
    }
  });
  const computer = computerOf(t.core);
  if (!computer) throw new Error('no sessions');
  await client.settings.set({ key: 'computer.desktop.enabled', value: true });

  const row = <T>(sql: string, ...args: string[]) =>
    t.core.db.conn.prepare<string[], T>(sql).get(...args);
  const status = (runId: string) =>
    row<{ status: string; hold_reason: string | null }>(
      'SELECT status, hold_reason FROM runs WHERE id = ?',
      runId,
    );

  return {
    ...t,
    modelUrl: url,
    home,
    client,
    desk,
    computer,
    row,
    status,
    /** Another client of the same Core. */
    as: (principal: Principal, clientId?: string) =>
      createInProcessClient(t.core, principal, clientId),
    crash: () => end(t.crash),
    /** The Core ends at the end of the test as when a person quits, and waits for its programs. */
    drainAtEnd: () => (drains = true),
    /** One real run for each call, each with an agent of its own. */
    async runs(count: number, mode: PermissionMode = 'ask') {
      await client.vault.setup({ method: 'passphrase', passphrase: t.passphrase });
      const model = await connectFakeOllama(client, url);
      const thinks = {
        stream: Array.from({ length: 12 }, () => ({ text: 'late', delayMs: 600_000 })),
        usage: { input: 1, output: 1 },
      };
      await client.test.fakeModel.load({
        connectionId: model.providerId,
        script: { turns: Array.from({ length: count * 4 }, () => thinks) },
      });
      const actors: ComputerActor[] = [];
      for (let n = 0; n < count; n += 1) {
        const form = tableForm(model.providerId, { modelId: model.modelId });
        const { value: agent } = await client.agents.create({
          form: {
            ...form,
            name: `Ada ${String(n)}`,
            permissions: {
              mode,
              canSendMessages: true,
              canSpendMoney: false,
              canDeleteFiles: true,
              canPublish: false,
              audience: 'only-me',
            },
          },
        });
        const { value: dm } = await client.conversations.create({
          kind: 'dm',
          agentIds: [agent.id],
        });
        const { value: sent } = await client.sessions.send({
          conversationId: dm.id,
          text: 'hello',
          uploadIds: [],
          delivery: 'queue',
        });
        const runId = sent.runId;
        await vi.waitFor(() => {
          if (status(runId)?.status !== 'running') throw new Error(status(runId)?.status);
        }, POLL);
        const sessionId = row<{ session_id: string }>(
          'SELECT session_id FROM runs WHERE id = ?',
          runId,
        )?.session_id;
        if (!sessionId) throw new Error('no session');
        actors.push({
          runId,
          sessionId,
          conversationId: dm.id,
          agentId: agent.id,
          hostId: null,
          unattended: false,
        });
      }
      return actors;
    },
    desktop: (actor: ComputerActor, signal = new AbortController().signal) =>
      computer.queue.run(actor.runId, 'desktop', signal, () =>
        computer.sessions.open({ actor, kind: 'desktop', driver: 'generic', signal }),
      ),
    /** Lets the clock run slowly: a picture is made by a real worker, which has a limit. */
    async drive<T>(work: Promise<T>): Promise<T> {
      let done = false;
      const end = () => (done = true);
      work.then(end, end);
      while (!done) {
        t.clock.advance(20);
        await sleep(5);
      }
      return work;
    },
    /** The question of a call, as L09 stores it. Its columns come from the one of the start. */
    ask(runId: string) {
      const approvalId = t.ids.next('apr');
      t.core.db.write((tx) => {
        tx.conn.exec(`CREATE TEMP TABLE again AS SELECT * FROM approvals LIMIT 1;
          UPDATE again SET id = '${approvalId}', state = 'pending', subject_ref = NULL,
            answer = NULL, answered_by = NULL, answered_at = NULL, resolution_reason = NULL;
          INSERT INTO approvals SELECT * FROM again; DROP TABLE again;
          UPDATE runs SET status = 'waiting_approval' WHERE id = '${runId}'`);
        t.core.feed.append(tx, [{ topic: 'guardrails', entityId: approvalId, op: 'upsert' }]);
      });
      return approvalId;
    },
    /** The one question that waits. */
    async question() {
      return vi.waitFor(async () => {
        // The scheduler looks at a run that was woken on its next turn.
        t.clock.advance(20);
        const { items } = await client.approvals.list({ state: 'pending' });
        const [first] = items;
        if (!first) throw new Error('no question');
        return first;
      }, POLL);
    },
  };
}
export type SessionCore = Awaited<ReturnType<typeof sessionCoreAt>>;

/** A session whose start the person allowed. */
export async function started(t: SessionCore, actor: ComputerActor): Promise<ComputerSessionView> {
  const opening = t.desktop(actor);
  const { id } = await t.question();
  await t.client.approvals.answer({ approvalId: id, answer: 'allow-once', clickAt: t.clock.now() });
  return t.drive(opening);
}
