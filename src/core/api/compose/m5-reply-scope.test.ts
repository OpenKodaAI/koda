import { realpathSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { createIntegrationCatalogue } from '../../integrations';
import { replyFacts } from './m5-reply';
import { delivered } from './m5-reply-fixture';

it('L09 AC 25: composed policy scopes a bridge run to the delivered conversation', async () => {
  const { run, receipt, built, deps } = await delivered(() =>
    startFakeProviderServer([...defaultRoutes]),
  );
  expect(run.conversationId).toBe(receipt.conversationId);
  expect(deps.runs.forSession(run.sessionId)?.conversationId).toBe(receipt.conversationId);
  const root = join(realpathSync.native(run.outputDir), 'external', receipt.conversationId);
  const scope = built.scope(receipt.runId, run.sessionId, run.agentId);
  expect(scope?.read.map(normalize)).toEqual([root]);
  expect(scope?.write.map(normalize)).toEqual([root]);
  expect(normalize(scope?.cwd ?? '')).toBe(root);
});

it('L09 AC 57: the delivered turn requires approval for all four persistent record tools', async () => {
  const { run, receipt, built, k } = await delivered(() =>
    startFakeProviderServer([...defaultRoutes]),
  );
  for (const toolName of ['remember', 'forget_memory', 'create_skill', 'revise_skill']) {
    const decision = built.policy.guardrails.decide({
      runId: receipt.runId,
      sessionId: run.sessionId,
      agentId: run.agentId,
      toolName,
      classes: ['write'],
      args: {},
      argsDigest: 'a'.repeat(64),
      stepId: k.ids.next('stp'),
    });
    expect(decision).toMatchObject({
      decision: 'ask',
      reasonCodes: expect.arrayContaining(['protected_record']),
      details: { external: true },
      alwaysOffered: false,
    });
  }
});

it('L16 AC 33: only a catalogue reply tool with its declared target and safe preview options qualifies', async () => {
  const { t, receipt, run, k, accountId } = await delivered(() =>
    startFakeProviderServer([...defaultRoutes]),
  );
  const catalogue = createIntegrationCatalogue();
  t.db.prepare("update runs set status='running' where id=?").run(receipt.runId);
  const replies: Record<string, Record<string, unknown>> = {
    telegram: { text: 'Hello' },
    slack: { text: 'Hello' },
    discord: { content: 'Hello' },
    gmail: { body: 'Hello' },
    intercom: { body: 'Hello' },
    whatsapp: { text: 'Hello' },
  };
  for (const [integrationId, payload] of Object.entries(replies)) {
    const rules = catalogue.get(integrationId).toolPolicy?.filter((rule) => rule.replyTool) ?? [];
    expect(rules.length).toBeGreaterThan(0);
    t.db
      .prepare('update integration_accounts set integration_id=? where id=?')
      .run(integrationId, accountId);
    for (const rule of rules) {
      const recipientArgs = rule.recipientArgs ?? [];
      const [field] = recipientArgs;
      if (!field) throw new Error('Recipient declaration missing');
      const args = { ...payload, [field]: 'team' };
      const preview = rule.suppressPreview;
      if (preview)
        for (const flag of [preview, ...(preview.also ?? [])]) args[flag.arg] = flag.value;
      const input = {
        run,
        accountId,
        integrationId,
        args,
        recipientArgs,
        name: rule.match,
        replyTool: true,
      };
      expect(replyFacts(k, input).replyInPlace, rule.match).toBe(true);
      expect(replyFacts(k, { ...input, args: { ...args, [field]: 'another' } }).replyInPlace).toBe(
        false,
      );
    }
  }
});
