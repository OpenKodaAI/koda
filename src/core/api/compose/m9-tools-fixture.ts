import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';
import type { PermissionMode } from '@koda/contracts/entities/common';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { CHROMIUM } from '../../../../test/fixtures/chromium';
import { pinnedRevision } from '../../computer';
import { connectFakeOllama } from '../testing';
import { POLL, type SessionCore } from './m9-session-fixture';

/** Runs whose model calls the tools of computer use, in a composed Core. */

/** Puts a program where Koda installs its browser. The Core of a test says that it runs on Linux. */
export function placeBrowser(t: Pick<SessionCore, 'dataDir'>, program = '') {
  const engine = join(t.dataDir, 'ms-playwright', `chromium-${pinnedRevision()}`);
  // The processor is the one of this machine, and a Mac of a runner has an ARM one.
  const folder = join(engine, process.arch === 'arm64' ? 'chrome-linux-arm64' : 'chrome-linux64');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(engine, 'INSTALLATION_COMPLETE'), pinnedRevision());
  writeFileSync(join(folder, 'chrome'), program, { mode: 0o755 });
}

/** The browser of this machine in the place of the one that Koda installs. */
export async function useChromium(t: SessionCore) {
  // It writes into its profile until it has ended, and the folder of the test goes after that.
  t.drainAtEnd();
  await installChromium(t);
}

/** The same for a fixture that ends its Core itself. */
export async function installChromium(t: Pick<SessionCore, 'dataDir' | 'client'>) {
  // The container runs as root, where Chromium has no sandbox.
  placeBrowser(t, `#!/bin/sh\nexec '${CHROMIUM}' --no-sandbox "$@"\n`);
  await t.client.settings.set({ key: 'computer.browser.headless', value: true });
}

export type Call = { name: string; args: object };

/** An agent with a conversation, and one run for each script. */
export async function agentOf(
  t: SessionCore,
  mode: PermissionMode = 'ask',
  browserProfile?: 'own' | 'shared' | `bpr_${string}`,
) {
  const vault = await t.client.vault.status({});
  if (vault.state !== 'unlocked')
    await t.client.vault.setup({ method: 'passphrase', passphrase: t.passphrase });
  // Each agent has a model of its own, because a script belongs to a connection.
  const model = await connectFakeOllama(t.client, t.modelUrl, `Fake ${t.ids.next('run')}`);
  const form = tableForm(model.providerId, { modelId: model.modelId });
  const { value: agent } = await t.client.agents.create({
    form: {
      ...form,
      name: `Ada ${model.providerId.slice(-6)}`,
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
  if (browserProfile)
    await t.client.agents.update({
      id: agent.id,
      rev: agent.rev,
      patch: { permissions: { browserProfile } },
    });
  const { value: dm } = await t.client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
  return {
    agent,
    conversationId: dm.id,
    connectionId: model.providerId,
    /** Each call is one turn of the model. The last turn is text. */
    async run(calls: readonly Call[], text = 'go on') {
      const usage = { input: 1, output: 1 };
      const turns = calls.map((toolCall) => ({ stream: [{ toolCall }], usage }));
      await t.client.test.fakeModel.load({
        connectionId: model.providerId,
        script: { turns: [...turns, { stream: [{ text: 'Done.' }], usage }] },
      });
      const { value } = await t.client.sessions.send({
        conversationId: dm.id,
        text,
        uploadIds: [],
        delivery: 'queue',
      });
      return value.runId;
    },
    /** What the model got, as text. */
    async sent() {
      const { calls } = await t.client.test.fakeModel.calls({ connectionId: model.providerId });
      return JSON.stringify(calls);
    },
  };
}

export const ended = (t: SessionCore, runId: string, patience: { timeout: number } = POLL) =>
  t.drive(
    vi.waitFor(() => {
      const status = t.status(runId)?.status;
      if (status !== 'completed' && status !== 'failed' && status !== 'cancelled')
        throw new Error(`${status ?? 'no run'} ${JSON.stringify(calls(t, runId))}`);
      return status;
    }, patience),
  );

/** The end of a run whose every question the person answers with "Allow once". */
export async function allowed(t: SessionCore, runId: string) {
  const answered = new Set<string>();
  await t.drive(
    vi.waitFor(async () => {
      const { items } = await t.client.approvals.list({ state: 'pending' });
      for (const { id } of items) {
        if (answered.has(id)) continue;
        answered.add(id);
        await t.client.approvals.answer({
          approvalId: id,
          answer: 'allow-once',
          clickAt: t.clock.now(),
        });
      }
      const status = t.status(runId)?.status;
      if (status !== 'completed') throw new Error(status);
    }, POLL),
  );
  return answered.size;
}

export const calls = (t: SessionCore, runId: string) =>
  t.core.db.conn
    .prepare<[string], { tool_name: string; status: string; error_code: string | null }>(
      'SELECT tool_name, status, error_code FROM tool_calls WHERE run_id = ? ORDER BY rowid',
    )
    .all(runId);
