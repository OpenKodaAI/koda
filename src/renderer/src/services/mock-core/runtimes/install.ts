import { isId } from '@koda/contracts/ids';
import type { InstallKind, RuntimeFlag } from '@koda/contracts/entities/runtime-access';
import { AGENT_CLIS, agentCli, isAgentCli } from '@koda/contracts/providers/brands';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import type { Handlers } from '../code/shared';
import { withRuntimeDetails, entry, builtins, HERE, program, reached } from './state';

function detect(ctx: MockContext, kind: InstallKind, name?: string) {
  const state = ctx.state.runtimes;
  const agent = state.custom(kind);
  if (agent && !agent.trusted) fail('runtime.blocked_by_policy');
  const { binary, version } = program(kind);
  if (name) {
    const expected = agent?.command.split('/').at(-1) ?? binary;
    if (!expected || name.replace(/\.exe$/i, '') !== expected) fail('runtime.not_executable');
    state.present.add(kind);
  }
  if (isAgentCli(kind) && !state.present.has(kind)) return;
  state.detected.set(kind, { version, supported: true });
  ctx.kernel.change('providers', null, 'invalidate');
}
function chosen(ctx: MockContext, target: RuntimeFlag, enabled: boolean) {
  if (target !== 'acp') return target;
  const state = ctx.state.runtimes;
  return (
    state
      .kinds()
      .find((kind) => !isAgentCli(kind) && (!enabled || state.detected.get(kind)?.supported)) ??
    fail('runtime.not_installed')
  );
}
export const installHandlers = {
  'runtimes.list': ({ hostId }, ctx) => {
    if (hostId !== undefined && !isId('hst', hostId)) fail('rpc.invalid_input');
    return ctx.state.runtimes
      .kinds()
      .map((kind) => withRuntimeDetails(ctx.state, entry(ctx, kind, hostId)));
  },
  'runtimes.detect': ({ kind, hostId }, ctx) => {
    const computer = reached(ctx, hostId);
    const kinds = kind ? [kind] : ctx.state.runtimes.kinds();
    for (const item of kinds) {
      if (!kind && ctx.state.runtimes.custom(item)?.trusted === false) continue;
      // What is on a host was put there by the demo or by its installer.
      if (computer === HERE) detect(ctx, item);
    }
    return result(
      kinds.map((k) => entry(ctx, k, computer)),
      ctx.kernel.head,
    );
  },
  'runtimes.setPath': ({ kind, hostId, path }, ctx) => {
    const file = ctx.state.files.take(path, ctx.clientId);
    if ((hostId && hostId !== HERE) || 'files' in file) fail('runtime.not_executable');
    detect(ctx, kind, file.name);
    return result(entry(ctx, kind), ctx.kernel.head);
  },
  'runtimes.setFlag': (input, ctx) => {
    const state = ctx.state.runtimes;
    const kind = chosen(ctx, input.kind, input.enabled);
    const { flag } = agentCli(kind);
    const { disclosureVersion } = program(kind);
    if (input.enabled && input.disclosureVersion !== disclosureVersion)
      fail('runtime.disclosure_required');
    if (input.enabled && !state.detected.get(kind)?.supported) fail('runtime.version_unsupported');
    if (ctx.state.vault.state !== 'unlocked') fail('vault.locked');
    if (input.enabled) state.accepted.add(flag);
    else state.accepted.delete(flag);
    ctx.state.settings.set(flag, input.enabled);
    ctx.kernel.change('settings', flag);
    return result(entry(ctx, kind), ctx.kernel.change('providers', null, 'invalidate'));
  },
  'providers.subscriptionOptions': (_, ctx) =>
    builtins.map((kind) => {
      const { installed, supported, flagEnabled, disclosureAccepted, credentials } = entry(
        ctx,
        kind,
      );
      return {
        brand: AGENT_CLIS[kind].brand,
        runtime: AGENT_CLIS[kind].runtime,
        installed,
        supported,
        flagEnabled,
        disclosureAccepted,
        signedIn: credentials.some((row) => row.status === 'ok'),
      };
    }),
} satisfies Handlers;
