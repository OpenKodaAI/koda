import { sha256 } from '../binary';
import type { KodaClient } from '@koda/contracts/rpc';
import type { KodaTarget } from '../target';
import { createMockCore, mockUlid, type MockCore } from '../mock-core';
import { createLoopbackTransport, type LoopbackTransport } from '../transport/loopback';
import { PROCEDURE_PATHS, type CommandPath, type ProcedurePath } from '../procedures';
import type { CommandState } from './commands';
import { DataLayer } from './data-layer';
import { setCommandFeedback } from './feedback';

/** Feature tests reach the mock Core through this test-only module (mock-core is `services`-only). */
export { createMockCore, fixtureId, mockUlid } from '../mock-core';
export { MOCK_PASSPHRASE, MOCK_RECOVERY } from '../mock-core/handlers/vault';
export { fingerprint } from '../mock-core/hosts/peer';
export { MockScripts } from '../mock-core/simulator/scripted-model';

/** Shared set-up of the data-layer tests: a mock Core behind a loopback "port". Not shipped. */
export interface Harness {
  core: MockCore;
  transport: LoopbackTransport;
  layer: DataLayer;
  /** Every call that reached the mock Core, in order, with the (fake) time it arrived. */
  calls: Call[];
  /** The client the loopback "port" serves (the mock's, possibly wrapped). */
  client: KodaClient;
  toasts: unknown[];
  notices: unknown[];
  reloads: number;
  states: [CommandPath, CommandState][];
  callsTo(path: string): Call[];
}

export interface Call {
  path: string;
  input: unknown;
  at: number;
}

type Fn = (input: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>;

/** A client whose procedures go through `wrap` (delays, overrides, counters). */
export function wrapClient(
  client: KodaClient,
  wrap: (path: ProcedurePath, call: Fn) => Fn,
): KodaClient {
  const root: Record<string, unknown> = {};
  for (const path of PROCEDURE_PATHS) {
    const segments = path.split('.');
    const name = segments.pop() ?? path;
    let node = root;
    let source: unknown = client;
    for (const segment of segments) {
      node = (node[segment] ??= {}) as Record<string, unknown>;
      source = (source as Record<string, unknown>)[segment];
    }
    const original = (source as Record<string, Fn>)[name];
    if (original) node[name] = wrap(path, original);
  }
  return root as unknown as KodaClient;
}

/** Runs the procedure, then holds its reply for `ms` (a reply lost when the port closes). */
export function delayReplies(client: KodaClient, paths: readonly string[], ms: number): KodaClient {
  return wrapClient(client, (path, call) =>
    paths.includes(path)
      ? async (input, options) => {
          const output = await call(input, options);
          await new Promise((resolve) => setTimeout(resolve, ms));
          return output;
        }
      : call,
  );
}

export interface HarnessOptions {
  target?: KodaTarget;
  params?: string;
  /** Leave the link closed (no port yet). */
  closed?: boolean;
  core?: MockCore;
  /** Wraps the mock's client before the "port" serves it. */
  client?: (core: MockCore) => KodaClient;
}

let ids = 0;

/** Idempotency keys and stream ids: valid ULID bodies, distinct per call. */
export function testId(): string {
  ids += 1;
  return mockUlid(9_000_000 + ids);
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const calls: Call[] = [];
  const core =
    options.core ??
    createMockCore({
      params: new URLSearchParams(options.params ?? 'live=off'),
      onCall: (path, input) => calls.push({ path, input, at: Date.now() }),
    });
  const transport = createLoopbackTransport();
  const harness: Harness = {
    core,
    client: options.client ? options.client(core) : core.client,
    transport,
    layer: undefined as unknown as DataLayer,
    calls,
    toasts: [],
    notices: [],
    reloads: 0,
    states: [],
    callsTo: (path) => calls.filter((call) => call.path === path),
  };
  setCommandFeedback({
    toast: (message) => harness.toasts.push(message),
    notice: (message) => harness.notices.push(message),
  });
  harness.layer = new DataLayer({
    transport,
    target: options.target ?? 'desktop',
    newId: testId,
    reload: () => {
      harness.reloads += 1;
    },
    onCommandState: (path, state) => harness.states.push([path, state]),
  });
  harness.layer.start();
  if (!options.closed) transport.open(harness.client, 1);
  return harness;
}

export { installCrypto } from '../mock-core/context/test-files';
/** A selection for the next native file dialog, consumed by the normal grant path. */
export function offerFile(harness: Harness, file: { name: string; bytes: Uint8Array }) {
  harness.core.state.files.offer(file);
}

/** Synthetic media are still admitted and claimed by the normal transfer and voice handlers. */
export async function addVoiceFixture(
  harness: Harness,
  fixture: { bytes: Uint8Array; durationMs: number; transcript: string; spoken: string },
) {
  const state = harness.core.state;
  const template = state.providers.models.find(
    (m) => m.enabled && m.available && m.profile.runtime === 'native',
  );
  if (!template) throw new Error('No active connection');
  for (const kind of ['transcription', 'speech'] as const) {
    const slug = 'fixture-' + kind;
    state.providers.models.push({
      ...template,
      id: `${template.connectionId}:${slug}`,
      profile: { ...template.profile, kind, slug },
    });
  }
  const blobId = 'blb_' + (await sha256(fixture.bytes));
  state.files.recordingDurations.set(blobId, fixture.durationMs);
  state.voice.transcripts.set(blobId, fixture.transcript);
  state.voice.readings.set(fixture.spoken, {
    bytes: fixture.bytes,
    durationMs: fixture.durationMs,
    waveform: Array<number>(64).fill(0.5),
  });
}

/** A synthetic file under the requested agent's output root, indexed by the public command. */
export async function trackExample(
  h: Harness,
  agentId: `agt_${string}`,
  name: string,
  body: string,
) {
  const path = h.core.state.agent(agentId).storage.outputDir + '/' + name;
  h.core.state.files.output(agentId, path, new TextEncoder().encode(body));
  return (await h.client.artifacts.track({ agentId, path })).value;
}

export function withoutCapabilities(...paths: string[]) {
  return ({ client }: MockCore) => {
    const { system } = client;
    const omit = (capabilities: string[]) =>
      capabilities.filter((name) => !paths.some((path) => name.startsWith(path + '@')));
    return {
      ...client,
      system: {
        ...system,
        hello: async (...args: Parameters<typeof system.hello>) => {
          const hello = await system.hello(...args);
          return { ...hello, capabilities: omit(hello.capabilities) };
        },
        boot: async (...args: Parameters<typeof system.boot>) => {
          const boot = await system.boot(...args);
          const hello = { ...boot.hello, capabilities: omit(boot.hello.capabilities) };
          return { ...boot, hello };
        },
      },
    };
  };
}

/** A live session of the mock Core. A desktop one has its driver, so answers need a click. */
export function startComputer(h: Harness, kind: 'browser' | 'desktop', runId?: `run_${string}`) {
  const { state } = h.core;
  const agent = state.agents[0];
  if (!agent) throw new Error('No agent');
  const { computer } = state;
  const run = {
    id: runId ?? 'run_01JM0CK0000000000000000009',
    agentId: agent.id,
    conversationId: 'cnv_01JM0CK0000000000000000009',
    sessionTaint: 'clean',
  } as const;
  const session = computer.start(run, kind);
  session.controlled = kind === 'desktop';
  computer.set(session, 'active');
  computer.act(session, { class: 'observe', action: 'screenshot', result: 'ok' });
  return { session, computer, agent };
}
