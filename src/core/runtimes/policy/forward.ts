import type { Duplex } from 'node:stream';
import * as z from 'zod';
import { KodaError, isKodaError } from '../../kernel';
import { openRuntimeBridgeOn } from './bridge';
import { blocked, claimForward, type ForwardOwner } from './forward-owner';
import type {
  BridgeDeps,
  BridgeReason,
  ForwardReservation,
  ForwardTarget,
  PolicyFacts,
} from './ports';
import { kindOf } from './requests';

type ForwardDeps = ForwardOwner &
  Pick<
    BridgeDeps,
    'clock' | 'random' | 'mediation' | 'active' | 'startup' | 'rejected' | 'crossSession'
  >;
type Receiver = Parameters<ForwardOwner['channel']['reserve']>[1];
const failed = () => new KodaError('runtime.hook_unreachable');
const target = z.union([
  z.strictObject({ socketPath: z.string().min(1).max(4096) }),
  z.strictObject({ host: z.literal('127.0.0.1'), port: z.int().min(1).max(65535) }),
]);

function matches(value: unknown, expected: ForwardTarget) {
  const actual = target.safeParse(value).data;
  if (!actual) return false;
  if ('socketPath' in expected)
    return 'socketPath' in actual && actual.socketPath === expected.socketPath;
  return 'port' in actual && (expected.port === 0 || expected.port === actual.port);
}

/** Reserve one process-scoped remote listener. The desktop only accepts its streams. */
export async function openForwardedRuntimeBridge(d: ForwardDeps) {
  const { channel, start, processId, namespace } = d;
  const owner = claimForward(d);
  const runtime = kindOf(start);
  function facts(bridge: boolean): Pick<PolicyFacts, 'bridge' | 'mediation' | 'runtime'> {
    const mediation = !bridge && runtime === 'claude-cli' ? 'none' : owner.mediation;
    return { runtime, bridge, mediation };
  }
  let reservation: ForwardReservation | null = null;
  let endpoint: ForwardTarget | undefined;
  let bridge: Awaited<ReturnType<typeof openRuntimeBridgeOn>> | undefined;
  let accept: ((stream: Duplex) => void) | undefined;
  let receiver: Receiver | undefined;
  let closing: Promise<void> | undefined;
  let signal = owner.lifetime;
  function attached() {
    try {
      if (closing || signal.aborted || !owner.current() || channel.reservation !== reservation)
        return false;
      return (
        !reservation ||
        (reservation.channel === channel && !!endpoint && matches(reservation.endpoint, endpoint))
      );
    } catch {
      return false;
    }
  }
  function current() {
    if (attached()) return true;
    if (bridge && !closing) stop();
    return false;
  }
  function requireCurrent() {
    if (!current()) throw blocked();
  }
  const stop = () => {
    void close().catch(() => {});
  };
  async function dispose() {
    signal.removeEventListener('abort', stop);
    receiver = undefined;
    accept = undefined;
    const results = await Promise.allSettled(
      [bridge, reservation].map(async (resource) => resource?.close()),
    );
    if (results.some((result) => result.status === 'rejected')) throw failed();
  }
  function close() {
    return (closing ??= dispose());
  }
  async function check() {
    if (current()) return;
    await close();
    throw blocked();
  }
  function incoming(): Receiver {
    const receive: Receiver = (lease, destination, stream) => {
      if (
        receiver !== receive ||
        !bridge ||
        !accept ||
        lease !== reservation ||
        !endpoint ||
        !matches(destination, endpoint) ||
        !current()
      ) {
        stream.destroy();
        return;
      }
      accept(stream);
    };
    return receive;
  }
  async function reserve(request: ForwardTarget) {
    requireCurrent();
    receiver = incoming();
    const reply = await channel.reserve(Object.freeze(request), receiver, signal);
    if (reply === 'refused') {
      receiver = undefined;
      requireCurrent();
      return false;
    }
    if (reply.channel !== channel) throw blocked();
    reservation = reply;
    const granted = target.safeParse(reply.endpoint).data;
    if (!granted || !matches(granted, request)) throw blocked();
    signal = AbortSignal.any([owner.lifetime, reply.signal]);
    endpoint = granted;
    requireCurrent();
    return true;
  }
  function unavailable(reason: BridgeReason) {
    requireCurrent();
    return { facts: facts(false), reason, args: [], spec: null, check, close };
  }
  try {
    if (!owner.helper) return unavailable('runtime.helper_unavailable');
    if (
      (owner.socketPath === null || !(await reserve({ socketPath: owner.socketPath }))) &&
      !(await reserve({ host: '127.0.0.1', port: 0 }))
    )
      return unavailable('runtime.bridge_forward_refused');
    requireCurrent();
    if (!endpoint) throw blocked();
    signal.addEventListener('abort', stop, { once: true });
    bridge = await openRuntimeBridgeOn(
      {
        clock: d.clock,
        random: d.random,
        sessionId: start.sessionId,
        processId,
        namespace: owner.hostId + ':' + namespace,
        get mediation() {
          requireCurrent();
          return d.mediation;
        },
        active() {
          if (!current()) return null;
          const active = d.active();
          return active?.start === start ? active : null;
        },
        startup() {
          if (!current()) return null;
          const initial = d.startup?.();
          return initial?.start === start ? initial : null;
        },
        rejected: (count) => d.rejected(count),
        crossSession() {
          if (!current()) return;
          stop();
          d.crossSession();
        },
      },
      {
        source: {
          endpoint,
          current,
          signal,
          attach: (receive) => {
            accept = receive;
          },
        },
        prompt: owner.mediation === 'helper',
        tokenFile: owner.tokenFile,
        async stageToken(value) {
          requireCurrent();
          if (!reservation) throw blocked();
          await reservation.stageToken(owner.tokenFile, value, signal);
          requireCurrent();
        },
      },
    );
    requireCurrent();
    return {
      facts: facts(true),
      reason: null,
      args: bridge.args,
      spec: bridge.spec,
      check,
      close,
    };
  } catch (error) {
    const revoked =
      !current() || (isKodaError(error) && error.code === 'runtime.blocked_by_policy');
    await close();
    throw revoked ? blocked() : failed();
  }
}
