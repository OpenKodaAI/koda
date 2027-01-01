import { safeParse } from 'zod/v4/core';
import { expect, it } from 'vitest';
import { contract, meta, type KodaClient } from '@koda/contracts/rpc';
import type { AnyContractProcedure } from '@orpc/contract';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { sampleInput, someId } from '../../../../test/fixtures/sample-input';
import { desktopFixture } from './m4-fixture';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { remoteOf } from './m10-remote-fixture';
import { EVERY, answer, asked, trusted, waiting } from './m10-trust-fixture';

/** Calls of a phone that wait for the person at the desktop (L24 §3.4), over its real channel. */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
async function open() {
  const t = await desktop();
  return { t, remote: await remoteOf(t) };
}
const settled = (work: Promise<unknown>) =>
  work.then(
    () => 'served' as const,
    (error: unknown) => (error as { code: string }).code,
  );
const at = (root: unknown, path: string) =>
  path.split('.').reduce<unknown>((part, name) => Reflect.get(part as object, name), root);

async function label(client: KodaClient, name = 'later') {
  await client.workflow.addLabel({ name, hue: 10 });
  const { labels } = await client.workflow.get({});
  const found = labels.find((one) => one.name === name);
  if (!found) throw new Error('no label');
  return found.id;
}
const labels = async (client: KodaClient) => (await client.workflow.get({})).labels.length;

it('L24 AC 13: a call of a device waits, and does nothing until the desktop answers', async () => {
  const { t, remote } = await open();
  const id = await label(t.client);
  const before = await labels(t.client);
  const phone = await remote.device(EVERY);
  let result: string | undefined;
  const call = settled(phone.client.workflow.removeLabel({ id })).then((end) => (result = end));

  const one = await asked(t, 'workflow.removeLabel');
  expect(one).toMatchObject({
    kind: 'remote_call',
    answerableBy: 'local-desktop',
    options: ['allow-once', 'deny'],
    details: {
      rows: [
        { labelKey: 'approval.remote.device', value: 'Phone' },
        { labelKey: 'approval.remote.action', value: 'workflow.removeLabel' },
        { labelKey: 'approval.remote.input', value: `id: ${id}` },
      ],
    },
  });
  // The phone did not choose to confirm by itself, and another device never may.
  const mine = phone.client.approvals.answer({ approvalId: one.id, answer: 'allow-once' });
  await expect(mine).rejects.toMatchObject({ code: 'approval.forbidden_principal' });
  const seen = await phone.client.approvals.get({ approvalId: one.id });
  expect(seen).not.toHaveProperty('deviceChallenge');
  expect(await labels(t.client)).toBe(before);
  expect(result).toBeUndefined();

  await answer(t, one);
  await call;
  expect(result).toBe('served');
  expect(await labels(t.client)).toBe(before - 1);
  expect(await waiting(t)).toEqual([]);
});

it('L24 AC 13: a no, a phone that left and a phone that was removed run nothing', async () => {
  const { t, remote } = await open();
  const id = await label(t.client);
  const before = await labels(t.client);
  const phone = await remote.device(EVERY);
  const ask = async (client = phone.client) => {
    const call = settled(client.workflow.removeLabel({ id }));
    return { call, one: await asked(t, 'workflow.removeLabel') };
  };
  const no = await ask();
  await answer(t, no.one, 'deny');
  expect(await no.call).toBe('remote.call_denied');

  const left = await ask();
  phone.phone.ws.terminate();
  await expect.poll(() => waiting(t)).toEqual([]);
  await expect(answer(t, left.one)).rejects.toMatchObject({ code: 'approval.already_resolved' });

  const again = await remote.open(phone.key);
  const removed = await ask(again.client);
  await t.client.remote.devices.revoke({ id: phone.id });
  await expect.poll(() => waiting(t)).toEqual([]);
  await expect(answer(t, removed.one)).rejects.toMatchObject({ code: 'approval.already_resolved' });
  expect(await labels(t.client)).toBe(before);
});

it('L24 AC 13: a scope that went while the call waited stops it', async () => {
  const { t, remote } = await open();
  const id = await label(t.client);
  const before = await labels(t.client);
  const phone = await remote.device(EVERY);
  const call = settled(phone.client.workflow.removeLabel({ id }));
  const one = await asked(t, 'workflow.removeLabel');
  // As somebody would who writes to the row, so that no connection ends.
  t.db.prepare(`update remote_devices set scopes = '["read"]'`).run();
  await answer(t, one);
  expect(await call).toBe('rpc.forbidden');
  expect(await labels(t.client)).toBe(before);
});

it('L24 AC 13: one key asks once, and the kill switch ends what waits', async () => {
  const { t, remote } = await open();
  const id = await label(t.client);
  const phone = await remote.device(EVERY);
  const idempotencyKey = '01JF0000000000000000000000';
  const input = { id, idempotencyKey } as Parameters<typeof phone.client.workflow.removeLabel>[0];
  const both = [1, 2].map(() => settled(phone.client.workflow.removeLabel(input)));
  const one = await asked(t, 'workflow.removeLabel');
  expect(await waiting(t)).toHaveLength(1);
  await answer(t, one);
  expect(await Promise.all(both)).toEqual(['served', 'served']);

  const other = settled(phone.client.workflow.removeLabel({ id: await label(t.client, 'other') }));
  await asked(t, 'workflow.removeLabel');
  await t.client.guardrails.engageKillSwitch({});
  expect(await other).toBe('remote.call_denied');
});

it('a phone keeps at most eight questions open', async () => {
  const { t, remote } = await open();
  const { client } = await remote.device(EVERY);
  const calls = Array.from({ length: 9 }, () =>
    settled(client.workflow.removeLabel({ id: someId('lbl') as `lbl_${string}` })),
  );
  expect(await Promise.race(calls)).toBe('rpc.rate_limited');
  expect(await waiting(t)).toHaveLength(8);
  for (const one of await waiting(t)) await answer(t, one, 'deny');
  await Promise.all(calls);
});

/** Of a connection that is not there: another boundary than the one of today. */
const MODEL = `${someId('prv')}:model`;
/** What makes an `accessFor` say that the person has to be asked. */
const ASKING: Record<string, object> = {
  'agents.create': {},
  'code.updateProject': { gitProfileId: null },
  'code.updatePull': { title: 'x' },
  'code.fixChecks': { number: 1 },
  'agents.update': { patch: { storage: { limitBytes: 500_000_000 } } },
  'conversations.switchModel': { modelId: MODEL },
  'conversations.update': { modelId: MODEL },
  'hosts.forwards.open': {},
  'providers.setDefault': { role: 'chat', modelId: MODEL },
  'sessions.rewind': { files: 'restore' },
};
/** Their rule over the input says `local-only` or `remote-allowed`, and never asks. */
const NEVER = [
  'settings.set',
  'settings.reset',
  'guardrails.setAllowUnsandboxed',
  'approvals.answer',
  'approvals.retry',
  'approvals.continueWithout',
  'remote.devices.update',
  'remote.devices.revoke',
  'mcp.setEnabled',
  'mcp.setToolEnabled',
  'integrations.setAccountAgents',
  'integrations.setAgentAccess',
  'integrations.setScopeEnabled',
  'code.getRepo',
  'skills.get',
  'skills.file',
  'knowledge.addFiles',
  'knowledge.setUntrusted',
  'knowledge.setMediaReading',
  'automations.create',
  'automations.update',
  'automations.setEnabled',
  'routines.create',
  'routines.update',
];
/** A running terminal and a held text: `m10-device-terminals.test.ts`, `m7-task-held.test.ts`. */
const ELSEWHERE = ['code.closeTerminal', 'tasks.resolveConflict'];
/** They need a live terminal too. */
const TERMINALS = ['createTerminal', 'restartTerminal', 'writeTerminal', 'killTerminal'].map(
  (name) => `code.${name}`,
);

it('L01 AC 25: every remote-with-approval call of the contract asks once', async () => {
  const { t, remote } = await open();
  const { client } = await remote.device(EVERY);
  const { agent } = await t.chat();
  const paths = Object.entries(meta)
    .filter(([, one]) => one.access === 'remote-with-approval')
    .map(([path]) => path)
    .filter((path) => !TERMINALS.includes(path));
  expect(paths.length).toBeGreaterThan(38);
  const walked = [...paths, ...TERMINALS, ...Object.keys(ASKING), ...ELSEWHERE];
  // A new rule over the input has to be put into one of the lists.
  const rules = Object.entries(meta).filter(([, one]) => 'accessFor' in one);
  expect(rules.map(([path]) => path).filter((path) => !walked.includes(path))).toEqual(NEVER);
  for (const path of new Set([...paths, ...Object.keys(ASKING)])) {
    const { inputSchema } = (at(contract, path) as AnyContractProcedure)['~orpc'];
    const input = { ...(sampleInput(inputSchema as never) as object), ...ASKING[path] };
    if (path === 'agents.update') Object.assign(input, { id: agent.id });
    expect(safeParse(inputSchema as never, input).error?.issues, path).toBeUndefined();
    t.clock.advance(100);
    const call = settled((at(client, path) as (input: unknown) => Promise<unknown>)(input));
    const early = call.then((code) => Promise.reject(new Error(`${path} answered ${code}`)));
    const one = await Promise.race([asked(t, path), early]);
    expect(await waiting(t), path).toEqual([one]);
    expect(one).toMatchObject({ answerableBy: 'local-desktop', target: path });
    await answer(t, one, 'deny');
    early.catch(() => undefined);
    expect(await call, path).toBe('remote.call_denied');
  }
}, 120_000);

it('L24 AC 13: a restart of the Core ends the question', async () => {
  const { t, remote } = await open();
  const id = await label(t.client);
  const phone = await trusted(t, remote, { optIn: false });
  const call = settled(phone.client.workflow.removeLabel({ id }));
  const one = await asked(t, 'workflow.removeLabel');
  await t.restart(true);
  void call;
  expect(await waiting(t)).toEqual([]);
  await expect(answer(t, one)).rejects.toMatchObject({ code: 'approval.already_resolved' });
  expect((await t.client.workflow.get({})).labels.some((one) => one.id === id)).toBe(true);
});

it('R5311: “Run now” of a phone starts nothing before the yes, and says of a payload that it is there', async () => {
  const { t, remote } = await open();
  const { providerId, modelId } = t.model;
  const form = tableForm(providerId, { name: 'Rune', modelId });
  const { value: made } = await t.client.agents.create({ form });
  const { value: hook } = await t.client.automations.create({
    name: 'Triage',
    agentId: made.id,
    prompt: 'Read it',
    trigger: { kind: 'webhook' },
    destination: { kind: 'none', label: '' },
  });
  const runs = async () => (await t.client.automations.runs({ id: hook.id })).items.length;
  const phone = await remote.device(['read', 'chat']);
  const input = { id: hook.id, payload: { note: 'open the door' } };
  const call = settled(phone.client.automations.runNow(input));
  const one = await asked(t, 'automations.runNow');
  const rows = one.details && 'rows' in one.details ? one.details.rows : [];
  expect(rows).toContainEqual({
    labelKey: 'approval.remote.input',
    value: `id: Triage (${hook.id})`,
  });
  expect(rows).toContainEqual({ labelKey: 'approval.remote.hidden', value: 'payload' });
  expect(JSON.stringify(rows)).not.toContain('open the door');
  expect(await runs()).toBe(0);
  await answer(t, one, 'deny');
  expect(await call).toBe('remote.call_denied');
  const tried = settled(phone.client.automations.test({ id: hook.id }));
  await answer(t, await asked(t, 'automations.test'), 'deny');
  expect(await tried).toBe('remote.call_denied');
  expect(await runs()).toBe(0);
});
