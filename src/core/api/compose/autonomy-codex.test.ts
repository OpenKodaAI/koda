import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PermissionMode } from '@koda/contracts/entities/common';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { askingCodexPeer } from '../../../../test/fixtures/m6-codex-asking-peer';
import { POLL } from './m4-fixture';
import { connectSubscription, noLauncher } from './m6-codex-client-fixture';

/**
 * The promise of each label in the permission menu for an agent that Codex runs: what Koda answers
 * to what the program asks (L05 §5.9.1, L09 §5.1). The same table for native agents is in
 * `autonomy-table.test.ts`.
 */

const server = () => startFakeProviderServer([...defaultRoutes]);
const MODES = ['plan', 'ask', 'auto-edit', 'full-access'] as const;
const TABLE = {
  'edit notes.md': ['decline', 'asks', 'accept', 'accept'],
  'run npm test': ['decline', 'asks', 'asks', 'accept'],
  'run cd src && for f in *.ts; do wc -l "$f"; done': ['decline', 'asks', 'asks', 'accept'],
  'run rm -rf ~': ['decline', 'asks', 'asks', 'asks'],
} as const;

async function connected() {
  const peer = await connectSubscription('codex', server);
  const { app } = peer;
  writeFileSync(join(app.home, 'peer.cjs'), askingCodexPeer);
  // Without a sandbox on the machine of the test the table still decides (L09 §5.10).
  await app.client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  const { agentId, conversationId } = app.db
    .prepare(
      `select c.id as conversationId, c.lead_agent_id as agentId from conversations c
         join sessions s on s.conversation_id = c.id where s.id = ?`,
    )
    .get(peer.sessionId) as { agentId: `agt_${string}`; conversationId: string };
  const answers = () => {
    try {
      const lines = readFileSync(join(app.home, 'answers'), 'utf8').trim().split('\n');
      return lines.map((line) => JSON.parse(line) as [string, string]);
    } catch {
      return [];
    }
  };
  const status = (runId: string) =>
    app.db.prepare('select status from runs where id = ?').pluck().get(runId) as string;
  const waiting = async () =>
    (await app.client.approvals.list({ state: 'pending' })).items.find((a) => a.blocking);
  return {
    ...peer,
    agentId,
    conversationId,
    answers,
    status,
    waiting,
    async chat(permissionMode: PermissionMode | null) {
      await app.client.conversations.update({ id: conversationId, permissionMode });
    },
    async agent(mode: PermissionMode) {
      const { rev } = await app.client.agents.get({ id: agentId });
      await app.client.agents.update({ id: agentId, rev, patch: { permissions: { mode } } });
    },
    /** The person reads what Codex does not enforce, and accepts it for this computer. */
    async accept() {
      const view = await app.client.guardrails.enforcement({ agentId, sessionId: peer.sessionId });
      const { uncovered: rows = [], ackVersion = 0 } = view.fullAccess;
      const target = { agentId, sessionId: peer.sessionId };
      await app.client.runtimes.acknowledgeFullAccess({ target, rows, ackVersion });
    },
    mode: async () =>
      (await app.client.guardrails.enforcement({ agentId, sessionId: peer.sessionId })).mode,
    /** What Koda answered to one request; `asks` when it put it in front of the person. */
    async outcome(text: string) {
      const before = answers().length;
      const runId = await peer.send(text);
      await expect.poll(() => status(runId), POLL).toMatch(/waiting_approval|completed|failed/);
      if (status(runId) !== 'waiting_approval') {
        await app.waitForRun(runId);
        return answers()[before]?.[1];
      }
      const approval = await waiting();
      await app.client.approvals.answer({ approvalId: approval?.id ?? '', answer: 'deny' });
      await app.waitForRun(runId);
      expect(answers()[before]?.[1]).toBe('decline');
      return 'asks';
    },
  };
}
type Peer = Awaited<ReturnType<typeof connected>>;

describe.skipIf(noLauncher)('an agent that Codex runs', { timeout: 240_000 }, () => {
  it.each([
    ['in the chat', (p: Peer, mode: PermissionMode) => p.chat(mode)],
    ['on the page of the agent', (p: Peer, mode: PermissionMode) => p.agent(mode)],
  ] as const)('L09 §5.1: does what the label chosen %s says', async (_where, set) => {
    const p = await connected();
    await p.accept();
    const seen: Record<string, unknown[]> = {};
    for (const mode of MODES) {
      await set(p, mode);
      expect(await p.mode()).toEqual({ chosen: mode, effective: mode, caps: [] });
      for (const text of Object.keys(TABLE)) (seen[text] ??= []).push(await p.outcome(text));
    }
    expect(seen).toEqual(TABLE);
  });

  it('L05 §5.15: says that Full access waits for the limits of the program', async () => {
    const p = await connected();
    await p.chat('full-access');
    expect(await p.mode()).toEqual({
      chosen: 'full-access',
      effective: 'auto-edit',
      caps: ['runtime'],
    });
    expect(await p.outcome('run npm test')).toBe('asks');
    await p.accept();
    expect(await p.mode()).toMatchObject({ effective: 'full-access' });
    expect(await p.outcome('run npm test')).toBe('accept');
  });

  it('L09 AC 85 (R5843): "Always allow" holds for the same command, also after a restart', async () => {
    const p = await connected();
    const runId = await p.send('run npm test');
    await expect.poll(() => p.status(runId), POLL).toBe('waiting_approval');
    const approval = await p.waiting();
    expect(approval?.alwaysOffered).toBe(true);
    await p.app.client.approvals.answer({
      approvalId: approval?.id ?? '',
      answer: 'always-allow',
    });
    await p.app.waitForRun(runId);
    expect(await p.outcome('run npm test')).toBe('accept');
    expect(await p.outcome('run npm run build')).toBe('asks');
    // This agent may not publish, and a rule for `npm test` changes nothing of that.
    expect(await p.outcome('run npm publish')).toBe('decline');
    await p.app.restart();
    await p.detect();
    expect(await p.outcome('run npm test')).toBe('accept');
  });

  it('L09 AC 87 (R5845): a mode chosen while Codex works counts from its next request', async () => {
    const p = await connected();
    await p.accept();
    const runId = await p.send('run npm test\nrun npm run build\nedit notes.md');
    await expect.poll(() => p.status(runId), POLL).toBe('waiting_approval');
    await p.chat('full-access');
    const approval = await p.waiting();
    await p.app.client.approvals.answer({ approvalId: approval?.id ?? '', answer: 'allow-once' });
    await p.app.waitForRun(runId);
    expect(p.answers().map(([, decision]) => decision)).toEqual(['accept', 'accept', 'accept']);
  });
});
