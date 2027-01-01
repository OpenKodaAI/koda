import { spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/websocket';
import WebSocket from 'ws';
import { z } from 'zod';
import type { CreationForm } from '@koda/contracts/entities/agent';
import type { KodaClient } from '@koda/contracts/rpc';
import type { FakeProviderServer, FakeReply } from '../fake-provider-http';
import type { HeadlessCanaries } from './headless-canaries';
import { validatingClient, type ObservedCall } from './validating-client';

/**
 * A real `koda-core` test build over dev attach, for the headless scenarios of L28 §5.5 (S1, S2,
 * S2a, S3, S14): `startCore` spawns `out/main/core-cli.js serve` on a data dir with
 * `KODA_TEST_PROVIDER_BASE` pointed at the fake provider server.
 */

export const ROOT = resolve(import.meta.dirname, '../..');
export const CORE_CLI = resolve(ROOT, 'out/main/core-cli.js');
const DEV_ORIGIN = 'http://localhost:5173';

const Ready = z.object({
  pid: z.number().int().positive(),
  kind: z.literal('headless'),
  startedAt: z.iso.datetime(),
  devAttach: z.literal(true),
  listen: z.object({ host: z.literal('127.0.0.1'), port: z.number().int().min(1).max(65535) }),
});

async function readIfPresent(file: string) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

async function listener(dataDir: string, child: ChildProcess, since: number) {
  const lock = await readIfPresent(join(dataDir, 'koda.lock.json'));
  // The lock file can be mid-write, belong to another owner or survive a crash and PID reuse.
  try {
    const info = Ready.safeParse(JSON.parse(lock));
    if (info.success && info.data.pid === child.pid && Date.parse(info.data.startedAt) >= since)
      return info.data.listen.port;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return undefined;
}

function ensureRunning(child: ChildProcess) {
  if (child.pid === undefined) throw new Error('headless Core could not start');
  if (child.exitCode !== null)
    throw new Error(`headless Core exited with code ${child.exitCode} before dev attach`);
  if (child.signalCode !== null)
    throw new Error(`headless Core exited on ${child.signalCode} before dev attach`);
}

async function waitForAttach(
  dataDir: string,
  child: ChildProcess,
  since: number,
  previous: string | undefined,
  deadline: number,
) {
  while (Date.now() < deadline) {
    ensureRunning(child);
    const port = await listener(dataDir, child, since);
    if (port !== undefined) {
      const token = await readIfPresent(join(dataDir, 'dev-attach.token'));
      if (/^[a-f0-9]{64}$/.test(token) && token !== previous) return { port, token };
    }
    await delay(100);
  }
  ensureRunning(child);
  throw new Error('timed out waiting for the headless Core dev-attach listener');
}

async function attach(port: number, token: string, deadline: number, guard: HeadlessCanaries) {
  const remaining = () => Math.max(1, deadline - Date.now());
  const socket = new WebSocket(`ws://127.0.0.1:${port}/rpc`, {
    headers: { Origin: DEV_ORIGIN },
    handshakeTimeout: remaining(),
  });
  try {
    await new Promise<void>((done, fail) => {
      socket.once('open', done);
      socket.once('error', fail);
    });
    socket.on('message', (data) => guard.captureReply(data));
    socket.send(token);
    const link = new RPCLink({ websocket: socket as unknown as globalThis.WebSocket });
    const raw = createORPCClient(link) as KodaClient;
    // Confirm authentication before recording the suite's calls.
    await raw.system.ping({}, { signal: AbortSignal.timeout(remaining()) });
    const connection = validatingClient(raw, 'real');
    guard.captureCalls(connection.calls);
    return {
      ...{ ...connection, raw, close: () => socket.close() },
      open: () => socket.readyState === WebSocket.OPEN,
    };
  } catch (error) {
    socket.terminate();
    throw error;
  }
}

export interface RealCore {
  client: KodaClient;
  calls: ObservedCall[];
  child: ChildProcess;
  exited: Promise<number | null>;
  /** Closes the first client's socket (a window reload drops its connection). */
  drop(): void;
  /** A new client on its own socket (dev attach serves one connection at a time). */
  connect(): Promise<{ client: KodaClient; close(): void }>;
  /** Asks something after the test, over the last connection or a new one, and counts for no suite. */
  ask<T>(question: (client: KodaClient) => Promise<T>): Promise<T>;
  running(): boolean;
  stop(): Promise<void>;
}

/** `koda-core serve` on `dataDir` with dev attach; `faults` is `KODA_FAULTS`. */
export async function startCore(
  dirs: { dataDir: string; home: string; temp: string },
  provider: FakeProviderServer,
  guard: HeadlessCanaries,
  faults?: string,
  codePicker = false,
): Promise<RealCore> {
  const since = Date.now();
  const child = spawn(
    process.execPath,
    [CORE_CLI, 'serve', '--data-dir', dirs.dataDir, '--listen', '127.0.0.1:0', '--dev-attach'],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: dirs.home,
        USERPROFILE: dirs.home,
        TMPDIR: dirs.temp,
        TEMP: dirs.temp,
        TMP: dirs.temp,
        KODA_PARENT_CANARY: guard.nextParent(),
        KODA_TEST_PROVIDER_BASE: provider.url,
        KODA_TEST_HOOKS: '1',
        ...(codePicker ? { KODA_TEST_CODE_PICKER: '1' } : {}),
        ...(faults ? { KODA_FAULTS: faults } : {}),
      },
    },
  );
  guard.captureProcess(child);
  // The close event follows exit and drains both pipes even after a fault killed the Core.
  const exited = new Promise<number | null>((done) => {
    child.once('error', () => done(null));
    child.once('close', (code) => done(code));
  });
  let previous: string | undefined;
  let current: Awaited<ReturnType<typeof attach>> | undefined;
  const connect = async () => {
    // A reconnect must wait for the server to close the old socket and rotate its token.
    const deadline = previous === undefined ? since + 20_000 : Date.now() + 5_000;
    const { port, token } = await waitForAttach(dirs.dataDir, child, since, previous, deadline);
    ensureRunning(child);
    const connection = await attach(port, token, deadline, guard);
    previous = token;
    current = connection;
    return connection;
  };
  const running = () => child.exitCode === null && child.signalCode === null;
  const ask: RealCore['ask'] = async (question) =>
    question((current?.open() ? current : await connect()).raw);
  const stop = async () => {
    current?.close();
    if (child.pid !== undefined && running()) child.kill('SIGTERM');
    await exited;
  };
  try {
    const { client, calls, close } = await connect();
    return { client, calls, child, exited, connect, ask, running, drop: close, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

export const line = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
export const SSE = { 'content-type': 'text/event-stream' };
/** A streamed text reply in `parts` deltas, with usage (OpenAI-compatible chat completions). */
export function textReply(
  parts: readonly string[],
  pause?: { chunks: number; until: Promise<unknown> },
): FakeReply {
  const base = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fake' };
  return {
    status: 200,
    headers: SSE,
    chunks: [
      ...parts.map((content, i) =>
        line({
          ...base,
          choices: [{ index: 0, delta: i === 0 ? { role: 'assistant', content } : { content } }],
        }),
      ),
      line({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      line({
        ...base,
        choices: [],
        usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
      }),
      'data: [DONE]\n\n',
    ],
    ...(pause ? { pause } : {}),
  };
}

export const toolCall = (
  name: string,
  args: Record<string, unknown>,
  id = 'call_1',
): FakeReply => ({
  status: 200,
  headers: SSE,
  chunks: [
    line({
      id: 'c',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'fake',
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    }),
    line({
      id: 'c',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'fake',
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
    }),
    'data: [DONE]\n\n',
  ],
});

export function agentForm(
  model: { providerId: string; modelId: string },
  mode: 'ask' | 'auto-edit',
): CreationForm {
  return {
    templateId: null,
    name: 'Crash bot',
    role: 'Helper',
    description: '',
    mascot: { seed: 'crash', shape: 'cloud', hue: 'moss', accessory: 'none' },
    providerId: model.providerId,
    modelId: model.modelId,
    effort: 'medium',
    instructions: 'Do exactly what the user asks, using the tools you have, then say done.',
    tools: [],
    skills: [],
    disabledSkills: [],
    knowledge: [],
    permissions: {
      mode,
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: false,
      canPublish: false,
      audience: 'only-me',
    },
  };
}
