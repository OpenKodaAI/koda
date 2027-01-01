import { KodaError, type KodaErrorCode } from '@koda/contracts/errors';
import type { HostLinkState } from '@koda/contracts/views/hosts';
import type { MockContext } from '../handlers/types';
import type { MockHost } from './state';
import { checkKey, jumpOf, peerOf, refusalOf } from './way';

/** How long each part of a connection takes, so that a person sees it. */
export const STEP_MS = 250;
/** A one-time code of the demo is asked for this long. */
const PROMPT_MS = 5 * 60_000;

export const wait = (ctx: Pick<MockContext, 'kernel'>, ms = STEP_MS) =>
  new Promise<void>((resolve) => {
    ctx.kernel.timers.setTimeout(resolve, ms);
  });

type Failure = { state: HostLinkState; error: KodaErrorCode };

/**
 * Connects a host. Callers share the attempt that runs. `asked` is the host that a person connects
 * in this window: only then may a server on the way ask something (R4630).
 */
export async function connect(ctx: MockContext, host: MockHost, asked?: MockHost): Promise<void> {
  const { link } = host;
  if (link.state === 'online') return;
  if (link.running) {
    await link.running.catch(() => undefined);
    // What it needed was a person, and here is one.
    return connect(ctx, host, asked);
  }
  const running = attempt(ctx, host, asked);
  link.running = running;
  try {
    await running;
  } finally {
    if (link.running === running) delete link.running;
  }
}

/** Work on a host connects it first (L24b §4.1). A person who has to answer is not there. */
export async function need(ctx: MockContext, host: MockHost): Promise<void> {
  if (host.link.state !== 'online') await connect(ctx, host);
}

/** One attempt, as the table of L24b §4.1 has it. It ends in a state that somebody has to answer. */
async function attempt(ctx: MockContext, host: MockHost, asked?: MockHost): Promise<void> {
  const { hosts } = ctx.state;
  const { link } = host;
  // Only the comparison of both keys leads out of here.
  if (link.state === 'blocked') throw new KodaError('host.key_mismatch');
  link.attempt += 1;
  const mine = link.attempt;
  const go = (state: HostLinkState) => {
    if (link.attempt !== mine) throw new KodaError('rpc.cancelled');
    link.state = state;
    delete link.error;
    delete link.via;
    hosts.changed(host.id);
  };
  const end = ({ state, error }: Failure): never => {
    go(state);
    link.error = error;
    hosts.changed(host.id);
    throw new KodaError(error);
  };
  const peer = peerOf(host);

  go('connecting');
  await wait(ctx);
  if (host.proxyCommand && !host.proxyCommand.confirmed)
    end({ state: 'needs_user', error: 'host.proxy_command_unconfirmed' });
  if (peer.failure?.at === 'tcp') end({ state: 'backoff', error: peer.failure.code });
  const jump = jumpOf(hosts, host, true);
  if (jump) {
    await connect(ctx, jump, asked).catch(() => undefined);
    const { state, error, via = jump.id } = jump.link;
    if (state !== 'online') {
      go(error ? state : 'backoff');
      Object.assign(link, { error: error ?? 'host.unreachable', via });
      hosts.changed(host.id);
      throw new KodaError(link.error ?? 'host.unreachable');
    }
  }
  go('verifying');
  await wait(ctx);
  if (link.attempt !== mine) throw new KodaError('rpc.cancelled');
  link.shownKey = peer.key;
  const refusal = refusalOf(checkKey(host).verdict);
  if (refusal) end(refusal);
  host.hostKey = { ...peer.key, confirmedAt: ctx.kernel.iso() };
  go('authenticating');
  await wait(ctx);
  if (host.auth === 'password' && !host.secretStored)
    end({ state: 'needs_user', error: 'host.secret_missing' });
  if (peer.failure) end({ state: 'failed', error: peer.failure.code });
  if (peer.asksCode && !(asked && (await askCode(ctx, asked, host.id))))
    end({ state: 'needs_user', error: 'host.auth_interactive_required' });
  // Another machine than the one that has the Koda of this desktop (L24b §5.23.1).
  const kept = host.autonomyOn || ctx.state.installs.status(host.id).length > 0;
  const elsewhere = host.corePlace !== undefined && host.corePlace !== peer.key.sha256;
  if (elsewhere && (kept || host.cleanupPending)) {
    if (host.cleanupPending) host.cleanupError = { code: 'host.place_changed' };
    end({ state: 'needs_user', error: 'host.place_changed' });
  }
  if (host.cleanupError?.code === 'host.place_changed') delete host.cleanupError;
  go('online');
  // Koda leaves a host that works over SSH only.
  if (host.mode === 'agentless') host.core = { state: 'none' };
  host.capabilities = { ...peer.capabilities, probedAt: ctx.kernel.iso() };
  host.lastSeenAt = ctx.kernel.iso();
  hosts.changed(host.id);
}

/** True when the window that connects `host` gave an answer to the server at `hostId`. */
function askCode(ctx: MockContext, host: MockHost, hostId: string): Promise<boolean> {
  const { kernel, clientId, state } = ctx;
  const formId = kernel.newId('sfm');
  const fields = [{ name: 'answer1', label: 'Verification code:', echo: false }];
  return new Promise((resolve) => {
    const close = (ok: boolean) => {
      if (host.link.prompt?.formId !== formId) return;
      delete host.link.prompt;
      state.providers.forms.delete(formId);
      state.hosts.changed(host.id);
      resolve(ok);
    };
    state.providers.forms.set(formId, {
      id: formId,
      clientId,
      kind: 'host',
      targetId: host.id,
      purpose: 'secure_form.purpose.host_question',
      secretFields: ['answer1'],
      fieldNames: ['answer1'],
      state: 'pending',
      expiresAt: kernel.now() + PROMPT_MS,
      hint: null,
      outcome: null,
      claimed: false,
      onSubmit: () => close(true),
    });
    host.link.prompt = {
      formId,
      hostId: hostId as MockHost['id'],
      instructions: 'This host asks for a second factor.',
      fields,
      expiresAt: new Date(kernel.now() + PROMPT_MS).toISOString(),
      clientId,
      withdraw: () => close(false),
    };
    kernel.timers.setTimeout(() => close(false), PROMPT_MS);
    ctx.signal?.addEventListener('abort', () => close(false), { once: true });
    state.hosts.changed(host.id);
  });
}

/** States that a disconnection or an edit does not end (L24b §4.1). */
const STAYS = {
  disconnect: ['blocked', 'failed', 'needs_user'],
  edited: ['blocked'],
  removed: [],
} as const satisfies Record<string, readonly HostLinkState[]>;

/** Ends the link and whatever is on its way. */
export function drop(ctx: Pick<MockContext, 'state'>, host: MockHost, why: keyof typeof STAYS) {
  const { link } = host;
  link.attempt += 1;
  link.prompt?.withdraw();
  if (why === 'edited') delete link.shownKey;
  const looksAgain = why === 'disconnect' && link.error === 'host.place_changed';
  if (!looksAgain && (STAYS[why] as readonly HostLinkState[]).includes(link.state)) return;
  link.state = 'idle';
  delete link.error;
  delete link.via;
  for (const forward of ctx.state.hosts.forwards.values())
    if (forward.hostId === host.id) forward.state = 'closed';
}
