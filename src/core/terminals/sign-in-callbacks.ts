import * as z from 'zod';
import { MAX_SIGN_IN_PORTS } from '@koda/contracts/entities/terminals';
import type { CancelTimer } from '../kernel';
import type { ProcessHandle, Workspace } from '../workspace';
import type { SignInCallbacks, SignInForward, SignInForwardRequest, TerminalDeps } from './ports';
import { checkTarget } from './launch';
import { checkLink, type HostLink } from './tmux';

const POLL_MS = 1000;
const pid = z.int().positive();
const port = pid.max(65535);
const root = z.object({ pid, pgid: pid });
const owner = z.object({
  pid,
  binding: z.object({
    hostId: z.string(),
    rootPid: pid,
    pgid: pid,
    address: z.enum(['127.0.0.1', '::1']),
  }),
});
const contention = z.object({ code: z.enum(['runtime.sign_in_port_busy', 'EADDRINUSE']) });
const bound = z.object({
  bound: z.literal(true),
  localAddress: z.literal('127.0.0.1'),
  localPort: port,
  close: z.custom<() => void>((fn) => typeof fn === 'function'),
});
type Group = Pick<SignInForwardRequest, 'hostId' | 'rootPid' | 'pgid'>;
type Endpoint = Pick<SignInForwardRequest, 'pid' | 'port' | 'address'>;
interface Slot {
  endpoint: Endpoint;
  attempt?: AbortController;
  lease?: SignInForward;
}

function same(a: Endpoint, b: Endpoint) {
  return a.pid === b.pid && a.address === b.address;
}
function owned(value: unknown, group: Group, number: number): Endpoint | null {
  const result = owner.safeParse(value);
  if (!result.success) return null;
  const { pid, binding } = result.data;
  if (
    binding.hostId !== group.hostId ||
    binding.rootPid !== group.rootPid ||
    binding.pgid !== group.pgid
  )
    return null;
  return { pid, port: number, address: binding.address };
}
async function sample(ws: Workspace, group: Group) {
  const observed = new Map<number, Endpoint | null>();
  const ports = await ws.listListeningPorts([group.rootPid], (listener) => {
    const number = port.parse(listener.port);
    const next = owned(listener, group, number);
    const prior = observed.get(number);
    // An ambiguous owner cannot be made unique by a later row in the same sample.
    if (prior === undefined) observed.set(number, next);
    else if (!next || !prior || !same(prior, next)) observed.set(number, null);
  });
  const eligible = new Map<number, Endpoint>();
  for (const number of z.array(port).parse(ports)) {
    const item = observed.get(number);
    if (item) eligible.set(number, item);
    if (eligible.size === MAX_SIGN_IN_PORTS) break;
  }
  return eligible;
}

function close(lease?: SignInForward) {
  try {
    lease?.close();
  } catch {
    // A failed release must not prevent cancellation of the other ports.
  }
}

function onAuthorityChange(d: TerminalDeps, check: () => void) {
  let last = d.feed.head();
  return d.bus.on('feed.appended', ({ head }) => {
    if (head === last) return;
    const result = d.feed.read(last);
    last = head;
    if (
      result.type === 'resync' ||
      result.cursor < head ||
      result.items.some(({ topic }) => topic === 'settings' || topic === 'providers')
    )
      check();
  });
}

export function watchSignIn(
  d: TerminalDeps,
  ws: Workspace,
  link: HostLink,
  terminalId: string,
  proc: ProcessHandle,
  input: AbortSignal,
  callbacks: SignInCallbacks,
) {
  const identity = root.safeParse(proc);
  if (!identity.success || !ws.capabilities.listeningPorts) return;
  const group = { hostId: link.hostId, rootPid: identity.data.pid, pgid: identity.data.pgid };
  const lifetime = AbortSignal.any([input, link.signal, callbacks.signal]);
  if (lifetime.aborted) return;
  const slots = new Map<number, Slot>();
  const notified = new Set<number>();
  let cancel: CancelTimer,
    stopped = false,
    pending = false,
    generation = 0;

  function notify(port: number, busy: boolean) {
    if (busy === notified.has(port) || (busy && notified.size >= MAX_SIGN_IN_PORTS)) return;
    if (busy) notified.add(port);
    else notified.delete(port);
    try {
      if (busy) callbacks.busy(terminalId, port);
      else callbacks.clear(terminalId, port);
    } catch {
      // A failed clear can outlive its listener or a successful bind.
      if (busy) notified.delete(port);
      else notified.add(port);
    }
  }
  function retryClears() {
    for (const port of [...notified]) {
      const slot = slots.get(port);
      if (!slot || slot.lease) notify(port, false);
    }
  }
  function retire(slot: Slot) {
    slots.delete(slot.endpoint.port);
    slot.attempt?.abort();
    close(slot.lease);
    notify(slot.endpoint.port, false);
  }
  function retireAll() {
    for (const slot of slots.values()) retire(slot);
  }
  function stop() {
    stopped = true;
    lifetime.removeEventListener('abort', stop);
    cancel();
    unsubscribe();
    retireAll();
  }
  function current() {
    if (stopped) return false;
    try {
      checkLink(d, link);
      callbacks.check();
      checkTarget(ws, group.hostId);
      if (ws.capabilities.listeningPorts) return true;
    } catch {
      // A replacement connection or revoked credential ends this watch permanently.
    }
    stop();
    return false;
  }
  async function acquire(slot: Slot) {
    const attempt = new AbortController();
    slot.attempt = attempt;
    const request: SignInForwardRequest = Object.freeze({
      owner: 'sign-in',
      terminalId,
      ...group,
      ...slot.endpoint,
      signal: attempt.signal,
      connection: link.signal,
    });
    const live = () => !request.signal.aborted && current();
    let lease: SignInForward | undefined;
    try {
      lease = await callbacks.forward(request);
      if (!live()) return;
      if (!bound.safeParse(lease).success || lease.request !== request) return;
      if (lease.localPort !== request.port) {
        notify(slot.endpoint.port, true);
        return;
      }
      slot.lease = lease;
      notify(slot.endpoint.port, false);
    } catch (error) {
      if (live() && contention.safeParse(error).success) notify(slot.endpoint.port, true);
    } finally {
      if (!slot.lease) {
        attempt.abort();
        delete slot.attempt;
        close(lease);
      }
    }
  }
  function reconcile(next: Map<number, Endpoint>) {
    for (const slot of slots.values()) {
      const item = next.get(slot.endpoint.port);
      if (!item || !same(slot.endpoint, item)) retire(slot);
    }
    for (const [number, endpoint] of next) {
      if (stopped) return;
      const slot: Slot = slots.get(number) ?? { endpoint };
      slots.set(number, slot);
      if (!slot.attempt) void acquire(slot);
    }
  }
  async function poll() {
    if (!current()) return;
    cancel = d.clock.setTimer(POLL_MS, () => void poll());
    const revision = ++generation;
    retryClears();
    // Never overlap a stalled sampler or renew authority with a stale result.
    if (pending) return retireAll();
    pending = true;
    try {
      const next = await sample(ws, group);
      if (revision === generation && current()) reconcile(next);
    } catch {
      retireAll();
    } finally {
      pending = false;
    }
  }
  const unsubscribe = onAuthorityChange(d, current);
  lifetime.addEventListener('abort', stop, { once: true });
  cancel = d.clock.setTimer(POLL_MS, () => void poll());
}
