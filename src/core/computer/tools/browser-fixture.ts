import { buffer } from 'node:stream/consumers';
import { localSites } from '../../../../test/fixtures/local-sites';
import type { Db } from '../../db';
import { KodaError, realClock, type IdGenerator, type Logger } from '../../kernel';
import { createRedactor } from '../../secrets';
import { htmlToMarkdown, type ToolCtx, type ToolResult, type ToolSpec } from '../../tools';
import { actor, chromiumWorld, profile } from '../browser/chromium-fixture';
import type { ActionFacts, ActionPicture, ComputerSessions, VaultFill } from '../ports';
import { createVaultFill, type VaultEntry } from '../vault';
import { createComputerTools } from './index';
import { createPageMemories } from './page-memory';

type Operation = Awaited<ReturnType<NonNullable<ToolSpec['operation']>>>;
/** The tools on a real Chromium and local sites, with a session that only counts. */
export async function toolWorld(
  t: { db: Db; ids: IdGenerator; logger: Logger; dir: string; close(): void },
  executablePath: string,
) {
  const world = chromiumWorld(t, executablePath);
  const local = await localSites();
  world.publicPort.value = local.port;

  const redactor = createRedactor();
  const secrets = new Map<string, VaultEntry & { value: string }>();
  const given: string[] = [];
  const vault: VaultFill = createVaultFill({
    clock: realClock,
    redactor,
    entry: (ref) => secrets.get(ref),
    store: {
      resolve(ref, { targetOrigin = '' } = {}) {
        const { value = '', allowedOrigins = [] } = secrets.get(ref) ?? {};
        // Like the store: it refuses before it decrypts.
        if (!allowedOrigins?.includes(targetOrigin)) throw new KodaError('secret.origin_mismatch');
        given.push(ref);
        return value;
      },
    },
  });
  const memories = createPageMemories((scope) => redactor.release(scope));

  const pictures: ActionPicture[] = [];
  const actions: { class: string; name: string; params: unknown; code?: string }[] = [];
  const denied: unknown[] = [];
  const files: { name: string; bytes: Buffer; maxBytes: number }[] = [];
  const grants: unknown[] = [];
  const state = {
    ask: { askEveryAction: false, granted: false, grantOffered: true },
    sessionAnswer: false,
    /** L09 changed its mind. */
    refuse: null as Error | null,
    /** What L09 says to an address that came up after the question. */
    judge: (_url: string): void => undefined,
    headless: true,
    maxFileBytes: 1_000_000,
    upload: { name: 'plan.txt', mime: 'text/plain', bytes: Buffer.from('the plan') },
    takeOver: (() => Promise.resolve({ takenOverMs: 5_000 })) as ComputerSessions['takeOver'],
  };
  const lived = new Set<string>();
  const live = ({ runId }: { runId?: string } = {}) =>
    [...lived]
      .filter((id) => runId === undefined || id === runId)
      .map((id) => ({ id, kind: 'browser' }));
  const stop = new AbortController();
  const sessions = {
    async open({ actor: who, signal }: Parameters<ComputerSessions['open']>[0]) {
      const at = Number(who.runId.slice(-1));
      await world.engine.acquire({ actor: who, profileId: profile(at), signal });
      lived.add(who.runId);
      return { id: who.runId } as never;
    },
    async act(id, { run, ...log }) {
      const entry: (typeof actions)[number] = { ...log };
      actions.push(entry);
      const picture = async () => {
        const front = world.engine.pages.active(id);
        if (!front) throw new Error('no page');
        const mask = [...(await memories.maskOf(id, front.page))];
        const bytes = await front.page.screenshot({ mask });
        const { width = 0, height = 0 } = front.page.viewportSize() ?? {};
        return { bytes, mime: 'image/png' as const, widthPx: width, heightPx: height };
      };
      try {
        return await run({
          signal: stop.signal,
          checkpoint: () => Promise.resolve(),
          picture,
        } as never);
      } catch (error) {
        entry.code = (error as { code?: string }).code ?? 'unknown';
        throw error;
      }
    },
    takeOver: (...args) => state.takeOver(...args),
    live: live as never,
    denied: (_id, call) => denied.push(call),
  } as Partial<ComputerSessions> as ComputerSessions;
  const facts: ActionFacts = {
    facts: () => ({ computerOwnObservationOnly: true, ...state.ask }),
    grant: (_id, grant) => grants.push(grant),
  };

  const tools = createComputerTools(
    {
      clock: realClock,
      logger: t.logger,
      platform: 'linux',
      sessions,
      facts,
      queue: { run: (_run, _kind, _signal, work) => work() },
      pages: world.engine.pages,
      vault,
      redactor,
      downloads: {
        async save({ suggestedName, content, maxBytes }) {
          files.push({ name: suggestedName, bytes: await buffer(content), maxBytes });
          return { artifactId: 'art_1', path: `downloads/${suggestedName}` };
        },
      },
      uploads: {
        artifact: () => Promise.resolve(state.upload),
        attachment: () => Promise.resolve(state.upload),
      },
      actorOf: (runId) => actor(Number(runId.slice(-1))),
      showPicture(_ctx, picture) {
        pictures.push(picture);
        return Promise.resolve();
      },
      markdown: htmlToMarkdown,
      sessionAnswer: () => state.sessionAnswer,
      enabled: () => true,
      headless: () => state.headless,
      settleMs: 0,
      get maxFileBytes() {
        return state.maxFileBytes;
      },
    },
    memories,
  );

  let steps = 0;
  function context(run: number, signal = new AbortController().signal) {
    steps += 1;
    const { runId, sessionId, agentId } = actor(run);
    const stepId = `stp_${String(steps)}`;
    return { runId, sessionId, agentId, stepId, signal, clock: realClock } as ToolCtx;
  }
  const spec = (name: string) => {
    const found = tools.specs.find((one) => one.name === name);
    if (!found) throw new Error(name);
    return found;
  };

  /** The call as L09 sees it. `go` is the part after the decision. */
  async function prepare(name: string, args: object, run = 1, signal?: AbortSignal) {
    const tool = spec(name);
    const input = tool.input.parse(args);
    const ctx = context(run, signal);
    const operation = (await tool.operation?.(input, ctx)) as Operation;
    return {
      operation,
      ctx,
      computer: () => operation.facts.computer?.(),
      go: (): Promise<ToolResult> =>
        operation.perform(
          ctx,
          (urls = []) => {
            if (state.refuse) throw state.refuse;
            for (const url of urls) state.judge(url);
          },
          false,
        ),
    };
  }
  /** A call that nobody is asked about. */
  const call = async (name: string, args: object = {}, run = 1) => {
    const { text = '' } = await (await prepare(name, args, run)).go();
    return text;
  };

  return {
    ...world,
    tools,
    sites: local.sites,
    secrets,
    vault,
    given,
    redactor,
    memories,
    pictures,
    actions,
    denied,
    files,
    grants,
    state,
    stop,
    spec,
    prepare,
    call,
    page(run = 1) {
      const front = world.engine.pages.active(actor(run).runId);
      if (!front) throw new Error('no page');
      return front.page;
    },
    async close() {
      await world.close();
      local.close();
    },
  };
}
export type ToolWorld = Awaited<ReturnType<typeof toolWorld>>;

/** The reference of the element with this name in a snapshot. */
export function refOf(snapshot: string, name: string): string {
  const line = snapshot.split('\n').find((one) => one.includes(name) && one.includes('[ref='));
  const ref = /\[ref=(s[^\]]+)\]/.exec(line ?? '')?.[1];
  if (!ref) throw new Error(`no ${name}`);
  return ref;
}
