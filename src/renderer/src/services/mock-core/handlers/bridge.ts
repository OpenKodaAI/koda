import type { InputOf } from '../../procedures';
import type {
  BridgePairing,
  BridgeSettings,
  BridgeState,
} from '@koda/contracts/entities/chat-bridge';
import { addressOf } from '../automations/view';
import { BRIDGE_LIMITS } from '../../limits';
import { fail, optionalKey, result, str } from '../kernel';
import type { MockContext, MockHandlers } from './types';

/**
 * `bridge.*` of the mock Core (L18 §3.1, §3.2, §5.14). No vendor sends a message here, so a code
 * is never used and nobody is paired who was not paired before.
 */

export interface MockBridge {
  settings: BridgeSettings;
  pairings: BridgePairing[];
}

const BRIDGES = ['telegram', 'discord', 'whatsapp'];
const CODE_MS = 10 * 60_000;
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const vendorOf = (ctx: MockContext, accountId: string) =>
  BRIDGES.find((id) =>
    ctx.state.connections.catalogue.get(id)?.view.accounts.some((row) => row.id === accountId),
  );

/** No vendor answers here, so a bridge that could run stays at "connecting". */
function stateOf(ctx: MockContext, accountId: string): BridgeState {
  const account = accountOf(ctx, accountId);
  if (account?.status !== 'connected' || account.agentIds.length === 0) return 'off';
  const unreachable = addressOf(ctx).reachability === 'local';
  return vendorOf(ctx, accountId) === 'whatsapp' && unreachable ? 'no-address' : 'connecting';
}

const accountOf = (ctx: MockContext, accountId: string) =>
  BRIDGES.flatMap((id) => ctx.state.connections.catalogue.get(id)?.view.accounts ?? []).find(
    (account) => account.id === accountId,
  );

function find(ctx: MockContext, input: Record<string, unknown>): MockBridge {
  const accountId = str(input, 'accountId');
  if (!accountOf(ctx, accountId)) fail('bridge.not_a_bridge');
  const stored = ctx.state.bridges.get(accountId);
  if (stored) return stored;
  const bridge: MockBridge = {
    settings: {
      accountId: accountId as BridgeSettings['accountId'],
      transcribeVoice: false,
      senderHourlyLimit: BRIDGE_LIMITS.hourly.default,
      senderQueueLimit: BRIDGE_LIMITS.queue.default,
      whatsappTemplate: null,
    },
    pairings: [],
  };
  ctx.state.bridges.set(accountId, bridge);
  return bridge;
}

const touch = (ctx: MockContext, { settings }: MockBridge) =>
  ctx.kernel.change('integrations', settings.accountId);

function pairingCode(ctx: MockContext): string {
  let n = Number.parseInt(ctx.kernel.newId('sec').slice(-4), 32) + ctx.kernel.now();
  return Array.from({ length: 8 }, () => {
    n = (n * 48_271) % 2_147_483_647;
    return ALPHABET.charAt(n % ALPHABET.length);
  }).join('');
}

export const bridgeHandlers: MockHandlers = {
  'bridge.pairings': (input, ctx) => {
    const { pairings, settings } = find(ctx, input);
    return {
      pairings,
      settings,
      dropped: {},
      state: stateOf(ctx, settings.accountId),
      readsGroupMessages: null,
    };
  },
  'bridge.startPairing': (input, ctx) => {
    const { settings } = find(ctx, input);
    const bound = accountOf(ctx, settings.accountId)?.agentIds[0];
    const agent = ctx.state.agents.find(({ id }) => id === bound);
    const expiresAt = new Date(ctx.kernel.now() + CODE_MS).toISOString();
    // The agent of this account would not answer this person yet (§5.14 rule 2).
    const unheard =
      input.isOwner === false && bound !== undefined && agent?.permissions.audience !== 'anyone';
    return result(
      { code: pairingCode(ctx), expiresAt, ...(unheard ? { hint: 'audience' } : {}) },
      ctx.kernel.head,
    );
  },
  'bridge.unpair': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'bridge.unpair', () => {
      const bridge = ctx.state.bridges.get(str(input, 'accountId'));
      if (!bridge) fail('bridge.not_paired');
      const { externalUserId } = input as unknown as InputOf<'bridge.unpair'>;
      const rest = bridge.pairings.filter((row) => row.externalUserId !== externalUserId);
      if (rest.length === bridge.pairings.length) fail('bridge.not_paired');
      bridge.pairings = rest;
      return result({ ok: true }, touch(ctx, bridge));
    }),
  'bridge.setSettings': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'bridge.setSettings', () => {
      const bridge = find(ctx, input);
      const {
        accountId: _account,
        idempotencyKey: _key,
        acknowledge,
        ...next
      } = input as unknown as InputOf<'bridge.setSettings'>;
      if (next.whatsappTemplate && vendorOf(ctx, bridge.settings.accountId) !== 'whatsapp')
        fail('rpc.invalid_input', 'whatsappTemplate');
      // Voice notes would leave this computer, and the mock has no provider that could hear them.
      if (next.transcribeVoice && !bridge.settings.transcribeVoice) {
        if (!acknowledge) fail('rpc.invalid_input', 'acknowledge');
        fail('bridge.transcription_unavailable');
      }
      Object.assign(
        bridge.settings,
        Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)),
      );
      return result(bridge.settings, touch(ctx, bridge));
    }),
};
