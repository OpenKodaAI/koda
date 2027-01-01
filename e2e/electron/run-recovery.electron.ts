import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { test } from './desktop';
import {
  defaultRoutes,
  type FakeProviderServer,
  type FakeReply,
  type FakeRoute,
} from '../../test/fake-provider-http';
import { mainWindow, rpc, supervisor } from './launch';

/**
 * M3 exit gate "Core killed mid-run → restart → resubscribe" (L06 §6.1, L01 §5.4, L28 §5.6) in
 * the packaged test build, against the fake provider server: an agent's reply is streaming when
 * the Core process is killed; the supervisor restarts it, boot recovery leaves the run
 * `interrupted` (resumable, not terminal) with its partial reply kept, the window's renderer
 * reaches the new Core, and resuming the run completes it. Main's test-build RPC port follows
 * the restarted Core, so the test can check its transcript independently of renderer state.
 */

const replies: FakeReply[] = [];
const scripted: FakeRoute = (r) =>
  r.method === 'POST' && r.path.endsWith('/chat/completions') ? replies.shift() : undefined;

let app: ElectronApplication;
let page: Page;
let server: FakeProviderServer;

interface Run {
  state: string;
}
interface Message {
  author: { kind: string };
  blocks: unknown[];
}

test.beforeEach(async ({ desktop }) => {
  server = await desktop.provider([scripted, ...defaultRoutes]);
  app = await desktop.launch({ provider: server });
  page = await mainWindow(app);
});

/** A fake Ollama connection on the fake server, through public procedures (L04 §5.4). */
async function connectModel(): Promise<{ providerId: string; modelId: string }> {
  const connection = await rpc<{ value: { id: string } }>(app, 'providers.addConnection', {
    kind: 'local',
    brand: 'ollama',
    name: 'Fake Ollama',
    baseUrl: server.url,
  });
  const credential = await rpc<{ value: { id: string } }>(app, 'providers.addCredential', {
    connectionId: connection.value.id,
    kind: 'local',
    label: 'Local',
  });
  await rpc(app, 'providers.test', { credentialId: credential.value.id });
  await rpc(app, 'providers.syncModels', { connectionId: connection.value.id });
  const models = await rpc<{ id: string; enabled: boolean }[]>(app, 'providers.models', {
    connectionId: connection.value.id,
  });
  const model = models.find((m) => m.enabled);
  if (!model) throw new Error('the fake server listed no enabled model');
  return { providerId: connection.value.id, modelId: model.id };
}

/** What main's quit gate knows of the Core's runs (L01 §5.5 `Activity`, pushed by the Core). */
function runningRuns(): Promise<number | undefined> {
  return app.evaluate(
    () =>
      (globalThis as { kodaSupervisor?: { activity?: { runningRuns: number } } }).kodaSupervisor
        ?.activity?.runningRuns,
  );
}

async function openAbout(): Promise<void> {
  await page.evaluate(() => {
    window.location.hash = '#/settings/general';
  });
  await expect(page.getByTestId('core-info')).toHaveCount(0);
  await page.evaluate(() => {
    window.location.hash = '#/settings/about';
  });
}

test('a Core killed during a run restarts with the run interrupted; the window reconnects; resume completes it', async ({
  desktop,
}) => {
  test.setTimeout(120_000);
  const vault = await rpc<{ state: string }>(app, 'vault.status');
  if (vault.state !== 'unlocked') {
    await rpc(app, 'vault.setup', { method: 'passphrase', passphrase: desktop.passphrase });
  }
  const model = await connectModel();
  const agent = await rpc<{ value: { id: string } }>(app, 'agents.create', {
    form: {
      templateId: null,
      name: 'Rhea',
      role: 'Helper',
      description: '',
      mascot: { seed: 'rhea', shape: 'circle', hue: 'moss', accessory: 'none' },
      ...model,
      effort: 'medium',
      instructions: 'Answer every question briefly and plainly, in one or two sentences.',
      tools: [],
      skills: [],
      disabledSkills: [],
      knowledge: [],
    },
  });
  const dm = await rpc<{ value: { id: string } }>(app, 'conversations.create', {
    kind: 'dm',
    agentIds: [agent.value.id],
  });

  // The reply starts streaming and never ends: the run is mid-stream when the Core dies.
  replies.push({
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
    chunks: [
      `data: ${JSON.stringify({
        id: 'c',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'fake',
        choices: [
          { index: 0, delta: { role: 'assistant', content: 'Half a rep' }, finish_reason: null },
        ],
      })}\n\n`,
    ],
    stall: true,
  });
  const sent = await rpc<{ value: { runId: string } }>(app, 'sessions.send', {
    conversationId: dm.value.id,
    text: 'hello',
    uploadIds: [],
    delivery: 'queue',
  });
  const runId = sent.value.runId;
  await expect.poll(() => replies.length, { timeout: 20_000 }).toBe(0);
  // Let the first snapshot of the open block reach the log (L06 §5.1: every 500 ms).
  await page.waitForTimeout(1_000);
  expect((await rpc<Run>(app, 'runs.get', { id: runId })).state).toBe('running');
  // The quit gate sees the active run (the Core pushes `activity` on every change).
  await expect.poll(runningRuns, { timeout: 10_000 }).toBe(1);

  const before = await supervisor(app);
  process.kill(before.pid ?? -1, 'SIGKILL');
  await expect.poll(async () => (await supervisor(app)).coreEpoch, { timeout: 30_000 }).toBe(2);
  await expect.poll(async () => (await supervisor(app)).state, { timeout: 30_000 }).toBe('running');

  // Boot recovery ran before the new Core served anything (L06 §6.1, rows 33 and step 5).
  await rpc(app, 'vault.unlock', { passphrase: desktop.passphrase }).catch(() => undefined);
  expect((await rpc<Run>(app, 'runs.get', { id: runId })).state).toBe('interrupted');
  const page1 = await rpc<{ items: Message[] }>(app, 'messages.list', {
    conversationId: dm.value.id,
  });
  // Ollama adjusts the requested effort. That routing notice belongs to the same
  // transcript and must survive the crash with the original message and partial reply.
  expect(page1.items).toMatchObject([
    { author: { kind: 'user' }, blocks: [{ type: 'text', markdown: 'hello' }] },
    {
      author: { kind: 'agent' },
      status: 'stopped',
      blocks: [{ type: 'text', markdown: 'Half a rep' }],
    },
    {
      author: { kind: 'system' },
      notice: { kind: 'run', key: 'run.notice.model_effort_adjusted' },
    },
  ]);

  // The window's renderer reaches the restarted Core through its new port (L01 §5.4).
  await openAbout();
  await expect(page.getByTestId('core-info')).toBeVisible({ timeout: 15_000 });

  // Resume: the run is queued at the head and the model (now answering) completes it.
  await rpc(app, 'runs.resume', { runId });
  await expect
    .poll(async () => (await rpc<Run>(app, 'runs.get', { id: runId })).state, { timeout: 20_000 })
    .toBe('completed');
  await expect.poll(runningRuns, { timeout: 10_000 }).toBe(0);
});
