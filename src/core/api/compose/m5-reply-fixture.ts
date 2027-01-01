import { onTestFinished, vi } from 'vitest';
import * as engine from '../../engine';
import * as guards from '../../guardrails';
import * as composition from './guardrails';
import { desktopFixture } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { buildExternalDelivery } from './m5-external';

export async function delivered(start: Parameters<typeof desktopFixture>[0]) {
  const desktop = desktopFixture(start);
  const setup = vi.spyOn(composition, 'buildGuardrails');
  const engineSetup = vi.spyOn(engine, 'createEngineRuns');
  const policySetup = vi.spyOn(guards, 'createGuardrailsPolicy');
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const t = await desktop();
  const { agent } = await t.chat();
  await t.client.agents.update({
    id: agent.id,
    rev: agent.rev,
    patch: { permissions: { audience: 'anyone', canSendMessages: true } },
  });
  const accountId = 'acc_01J0000000000000000000000A';
  t.db
    .prepare(
      `insert into integration_accounts
    (id,integration_id,external_id,name,handle,auth_method,connected_at)
    values (?,'telegram','bot','Bot','bot','token',0)`,
    )
    .run(accountId);
  t.db.prepare('insert into integration_account_agents values (?,?)').run(accountId, agent.id);
  const call = setup.mock.calls.at(-1);
  const built = setup.mock.results.at(-1);
  const service = engineSetup.mock.results.at(-1);
  const deps = policySetup.mock.calls.at(-1)?.[0];
  if (!call || !deps || service?.type !== 'return' || built?.type !== 'return')
    throw new Error('Core composition missing');
  const [k, { signing }] = call;
  const bridge = buildExternalDelivery(service.value, signing, {
    resolve: () => ({ agentId: agent.id, owner: false, allowed: true }),
  });
  await t.load([done]);
  const receipt = bridge.deliver({
    kind: 'bridge',
    accountId,
    chatId: 'team',
    group: false,
    senderId: 'guest',
    senderName: 'Guest',
    deliveryId: 'm1',
    text: 'See https://example.org/map?q=1#port',
  });
  if (receipt.status !== 'queued') throw new Error('Bridge delivery rejected');
  await t.waitForRun(receipt.runId);
  const run = deps.runs.forRun(receipt.runId);
  if (!run) throw new Error('Run facts missing');
  return { t, k, accountId, receipt, run, deps, built: built.value };
}
