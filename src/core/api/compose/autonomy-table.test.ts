import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PermissionMode } from '@koda/contracts/entities/common';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn, type Desktop } from './m4-fixture';
import { call } from './m4-proposal-fixture';

/**
 * The promise of each label in the permission menu, through a composed Core (L09 §5.1, §5.3;
 * ADR 0208): mode × what the tool does × where the person chose the mode. The model of the test
 * really calls the tool; what the table says is what happened to the call.
 */

const MODES = ['plan', 'ask', 'auto-edit', 'full-access'] as const;
type Outcome = 'allow' | 'ask' | 'deny';

/** One row per thing an agent does, as the hints of the menu name them. */
const TABLE = {
  'edits a file': ['deny', 'ask', 'allow', 'allow'],
  'runs a command': ['deny', 'ask', 'ask', 'allow'],
  'runs a line that no rule can describe': ['deny', 'ask', 'ask', 'allow'],
  'deletes a file': ['deny', 'ask', 'ask', 'allow'],
} as const satisfies Record<string, readonly [Outcome, Outcome, Outcome, Outcome]>;
type Act = keyof typeof TABLE;

const CALLS: Record<Act, [tool: string, args: object]> = {
  'edits a file': ['write_file', { path: 'notes.md', content: 'x' }],
  'runs a command': ['shell', { command: 'node --version' }],
  'runs a line that no rule can describe': ['shell', { command: 'echo "$(date)" > when.txt' }],
  'deletes a file': ['delete_path', { path: 'old.md', recursive: false }],
};

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

async function opened() {
  const t = await desktop();
  // Without a sandbox on the machine of the test the table still decides (L09 §5.10).
  await t.client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  return t;
}

const given = { canDeleteFiles: true, canSendMessages: false, canSpendMoney: false };
async function agentWith(t: Desktop, name: string, mode: PermissionMode | null) {
  const form = tableForm(t.model.providerId, {
    name,
    modelId: t.model.modelId,
    permissions: { ...given, mode: mode ?? 'ask', canPublish: false, audience: 'only-me' },
  });
  const { value } = await t.client.agents.create({ form });
  return value;
}

async function chatWith(t: Desktop, agentId: string, mode: PermissionMode | null) {
  const { value } = await t.client.conversations.create({ kind: 'dm', agentIds: [agentId] });
  if (mode) await t.client.conversations.update({ id: value.id, permissionMode: mode });
  return value.id;
}

/** What Koda did with one call of the agent, and the reason it gave. */
async function decided(t: Desktop, conversationId: string, outputDir: string, act: Act) {
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, 'old.md'), 'old');
  const [tool, args] = CALLS[act];
  await t.load([turn([call(tool, args)]), turn([{ text: 'Done.' }])]);
  const { runId } = (
    await t.client.sessions.send({ conversationId, text: act, uploadIds: [], delivery: 'queue' })
  ).value;
  const row = t.db.prepare(
    'select decision, decision_reason as reason from tool_calls where run_id = ? order by rowid limit 1',
  );
  const status = t.db.prepare('select status from runs where id = ?').pluck();
  await expect
    .poll(() => status.get(runId), { timeout: 30_000 })
    .toMatch(/^(waiting_approval|completed|failed|cancelled)$/);
  const found = row.get(runId) as { decision: Outcome; reason: string } | undefined;
  if (status.get(runId) === 'waiting_approval') {
    await t.client.runs.stop({ runId });
    await t.waitForRun(runId, 'cancelled');
  }
  return found ?? { decision: null, reason: String(status.get(runId)) };
}

/** Where the person said it. `others` is what every other place says meanwhile. */
const SOURCES: Record<string, (t: Desktop, mode: PermissionMode) => Promise<[string, string]>> = {
  'on the page of the agent': async (t, mode) => {
    const agent = await agentWith(t, `Page ${mode}`, mode);
    return [await chatWith(t, agent.id, null), agent.storage.outputDir];
  },
  'in the chat, of an agent that asks': async (t, mode) => {
    const agent = await agentWith(t, `Asks ${mode}`, 'ask');
    return [await chatWith(t, agent.id, mode), agent.storage.outputDir];
  },
  'in the chat, of an agent that may do everything': async (t, mode) => {
    const agent = await agentWith(t, `Free ${mode}`, 'full-access');
    return [await chatWith(t, agent.id, mode), agent.storage.outputDir];
  },
  'as the default in Settings, before the agent was made': async (t, mode) => {
    await t.client.settings.set({ key: 'permissionMode', value: mode });
    const form = tableForm(t.model.providerId, { name: `New ${mode}`, modelId: t.model.modelId });
    const { permissions: _none, ...rest } = form;
    const { value } = await t.client.agents.create({ form: rest as typeof form });
    const { value: agent } = await t.client.agents.update({
      id: value.id,
      rev: value.rev,
      patch: { permissions: { canDeleteFiles: true } },
    });
    return [await chatWith(t, agent.id, null), agent.storage.outputDir];
  },
};

describe.each(Object.keys(SOURCES))('the mode chosen %s', { timeout: 240_000 }, (source) => {
  it('L09 AC 82: does what its label says', async () => {
    const t = await opened();
    const open = SOURCES[source];
    if (!open) throw new Error(source);
    const seen: Record<string, Record<string, string>> = {};
    const promised: typeof seen = {};
    for (const [index, mode] of MODES.entries()) {
      const [conversationId, outputDir] = await open(t, mode);
      for (const act of Object.keys(TABLE) as Act[]) {
        const { decision, reason } = await decided(t, conversationId, outputDir, act);
        const want = TABLE[act][index];
        (promised[mode] ??= {})[act] = want ?? '';
        (seen[mode] ??= {})[act] = decision === want ? decision : `${String(decision)}: ${reason}`;
      }
    }
    expect(seen).toEqual(promised);
  });
});
