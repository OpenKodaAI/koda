import { allowedAcpEnvName } from '@koda/contracts/security/acp-env';
import type { AcpAgent } from '@koda/contracts/entities/runtime-access';
import type { InputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';
import { fail, result, record, str } from '../kernel';
import { privateForm } from '../connections/shared';
import { hashOf } from '../connections/config';
import { LIMITS, limitReached } from '../providers-ops';
import { emptyConnection } from '../providers-seed';
import type { Handlers } from '../code/shared';
import { builtins, googlePeer } from './state';

async function add(input: InputOf<'runtimes.addAcpAgent'>, ctx: MockContext) {
  const { providers, runtimes } = ctx.state;
  const id = ctx.kernel.newId('acp');
  const name = input.name.trim();
  const args = input.args ?? [];
  const env = input.env ?? [];
  const command = input.command;
  if (
    [command, ...args, name, input.registryId ?? ''].some(
      (v) =>
        v.includes('\0') || /^(?:--?)?(?:token|password|api[-_]key)(?:=|$)|:\/\/[^/\s]+@/i.test(v),
    )
  )
    fail('runtime.blocked_by_policy');
  if (!command.trim() || command.split('/').includes('..')) fail('runtime.not_executable');
  if (googlePeer({ ...input, args }) && !env.some((item) => item.key === 'GEMINI_API_KEY'))
    fail('runtime.blocked_by_policy');
  const reviewHash = await hashOf([
    id,
    input.connectionId,
    name,
    input.registryId,
    command,
    args,
    env,
  ]);
  const pairs = env.map((item) => {
    if (!allowedAcpEnvName(item.key)) fail('runtime.blocked_by_policy');
    return privateForm(ctx, item.secretFormId, 'provider-credential', input.connectionId);
  });
  if (
    new Set(pairs).size !== pairs.length ||
    pairs.some((f) => f.fieldNames.length !== 1 || f.secretFields.length !== 1)
  )
    fail('secure_form.not_found');
  if (runtimes.agents.size >= 500 - builtins.length) limitReached('connections');
  const connection = input.connectionId
    ? providers.connection(input.connectionId)
    : emptyConnection('acp', ctx.kernel.newId('prv'));
  if (connection.brand !== 'acp') fail('provider.subscription_unsupported');
  if (!input.connectionId) {
    if (providers.connections.length >= LIMITS.connections) limitReached('connections');
    if (providers.connections.some((c) => c.name.toLowerCase() === name.toLowerCase()))
      fail('provider.label_taken');
    connection.name = name;
    connection.removable = true;
    providers.connections.push(connection);
  }
  for (const pair of pairs) pair.claimed = true;
  const row: AcpAgent = {
    id,
    connectionId: connection.id,
    name,
    command,
    args,
    env: env.map((e) => e.key),
    trusted: false,
    reviewHash,
    ...(input.registryId ? { registryId: input.registryId } : {}),
  };
  runtimes.agents.set(id, row);
  return result(row, providers.touch(connection.id));
}
export async function registerProviderAgent(input: Record<string, unknown>, ctx: MockContext) {
  if (input.baseUrl !== undefined || (input.brand !== undefined && input.brand !== 'acp'))
    fail('rpc.invalid_input');
  const definition = record(input.acp);
  const args = definition.args === undefined ? [] : definition.args;
  if (!Array.isArray(args) || !args.every((v): v is string => typeof v === 'string'))
    fail('rpc.invalid_input');
  const { value, changeSeq } = await add(
    { name: str(input, 'name'), command: str(definition, 'command'), args },
    ctx,
  );
  const { providers } = ctx.state;
  return result(providers.providerView(providers.connection(value.connectionId)), changeSeq);
}

export const acpHandlers = {
  'runtimes.addAcpAgent': add,
  'runtimes.trustAcpAgent': ({ id, reviewHash }, ctx) => {
    const { runtimes, providers, vault } = ctx.state;
    if (vault.state !== 'unlocked') fail('vault.locked');
    const agent = runtimes.agents.get(id) ?? fail('provider.not_found');
    providers.connection(agent.connectionId);
    if (agent.reviewHash !== reviewHash) fail('runtime.ack_stale');
    agent.trusted = true;
    return result(agent, providers.touch(agent.connectionId));
  },
} satisfies Handlers;
