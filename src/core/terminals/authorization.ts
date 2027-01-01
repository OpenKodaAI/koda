import { codeMeta } from '@koda/contracts/code-meta';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { TerminalView } from '@koda/contracts/entities/terminals';
import { KodaError, isKodaError, type Clock } from '../kernel';
import { terminalInput } from './remote-input';
import type { TerminalAction, TerminalDeps, TerminalRemote, TerminalRequest } from './ports';

type Live = { input: AbortSignal; generation?: number };
type Pending = { action: TerminalAction; deviceId: string; stop: AbortController };
const deviceIdSchema = idSchema('dev');
const APPROVAL_MS = 10 * 60 * 1000;
/** The call waited, and the answer was not a yes. */
const refusal = (code: 'remote.call_denied' | 'remote.call_expired') => new KodaError(code);
const denied = () => new KodaError('rpc.forbidden', { params: { reason: 'approval' } });

function deviceIdentity(principal: ConnectionCaller['principal']) {
  if (!principal.startsWith('device:')) throw denied();
  const parsed = deviceIdSchema.safeParse(principal.slice('device:'.length));
  if (!parsed.success) throw denied();
  return parsed.data;
}

function permittedAnswer(
  principal: ConnectionCaller['principal'],
  desktopOnly: boolean,
  { answeredBy, verified }: Parameters<TerminalRequest['answer']>[0],
) {
  if (answeredBy === 'local-desktop') return;
  if (desktopOnly && answeredBy?.startsWith('device:')) return 'remote.desktop_confirm_only';
  if (answeredBy !== principal || verified !== true) return 'approval.forbidden_principal';
}

function ask(
  remote: TerminalRemote,
  call: TerminalAction & Omit<TerminalRequest, 'answer'>,
  clock: Clock,
  expiresAt: number,
) {
  return new Promise<number>((resolve, reject) => {
    const { signal, principal, desktopApprovalOnly } = call;
    let pending = true;
    const late = () => refuse('remote.call_expired');
    const gone = () => refuse('remote.call_denied');
    const cancel = clock.setTimer(expiresAt - clock.now(), late);
    function finish() {
      pending = false;
      cancel();
      signal.removeEventListener('abort', gone);
    }
    function refuse(code: Parameters<typeof refusal>[0]) {
      finish();
      reject(refusal(code));
    }
    const answer: TerminalRequest['answer'] = (decision) => {
      if (!pending) return 'closed';
      if (decision.expired || clock.now() >= expiresAt) {
        late();
        return 'closed';
      }
      const refused = permittedAnswer(principal, desktopApprovalOnly, decision);
      if (refused) return refused;
      if (decision.answer === 'allow-once') {
        finish();
        resolve(clock.now());
      } else gone();
      return 'accepted';
    };
    signal.addEventListener('abort', gone, { once: true });
    try {
      remote.request({ ...call, answer });
    } catch (error) {
      finish();
      reject(isKodaError(error) ? error : refusal('remote.call_denied'));
    }
  });
}

export function terminalAuthorization(d: TerminalDeps) {
  const input = terminalInput(d);
  const pending = new Set<Pending>();
  let closed = false;

  function invalidate(id: string) {
    for (const { action, stop } of pending) {
      if ('id' in action && action.id === id) stop.abort();
    }
  }
  const unbind = d.remote?.bind({
    grantFor: input.grantFor,
    listForTerminal: input.listForTerminal,
    endInputGrant(caller, id, deviceId) {
      if (caller.principal !== 'local-desktop')
        throw new KodaError('rpc.forbidden', { params: { reason: 'local_only' } });
      for (const call of pending) {
        if (call.action.path !== 'code.writeTerminal' || call.action.id !== id) continue;
        if (deviceId === undefined || call.deviceId === deviceId) call.stop.abort();
      }
      return input.end(id, deviceId);
    },
  });
  function prepare(caller: ConnectionCaller, action: TerminalAction, live?: Live) {
    const { principal, clientId } = caller;
    if (!d.remote || closed) throw denied();
    const deviceId = deviceIdentity(principal);
    const current = input.device(deviceId);
    if (!current) throw denied();
    const stop = new AbortController();
    const signals = [current.signal, stop.signal];
    if (caller.signal) signals.push(caller.signal);
    if (live) signals.push(live.input);
    const signal = AbortSignal.any(signals);
    const valid = () =>
      !closed && !signal.aborted && input.device(deviceId)?.signal === current.signal;
    const check = () => {
      if (!valid()) throw denied();
    };
    const meta = codeMeta[action.path];
    const request = {
      ...action,
      principal,
      clientId,
      signal,
      ...(live?.generation !== undefined ? { generation: live.generation } : {}),
      desktopApprovalOnly: 'desktopApprovalOnly' in meta && meta.desktopApprovalOnly,
    };
    return {
      current,
      deviceId,
      check,
      valid,
      request,
      remote: d.remote,
      call: { deviceId, action, stop },
    };
  }
  function needsApproval(
    action: TerminalAction,
    prepared: ReturnType<typeof prepare>,
    live?: Live,
    row?: TerminalView,
  ) {
    const { request, deviceId, current } = prepared;
    if (action.path === 'code.closeTerminal')
      return (
        codeMeta[action.path].accessFor({ id: action.id }, row, request.principal) !==
        'remote-allowed'
      );
    if (action.path === 'code.writeTerminal') {
      if (!live || live.input.aborted) throw new KodaError('terminal.exited');
      return !input.has(action.id, deviceId, current, live.input);
    }
    return true;
  }
  async function run<T>(
    caller: ConnectionCaller,
    action: TerminalAction,
    execute: (check: () => void) => T,
    live?: Live,
    row?: TerminalView,
  ): Promise<T> {
    if (caller.principal === 'local-desktop') return execute(() => {});
    const prepared = prepare(caller, action, live);
    const { call, current, deviceId, check, valid, remote, request } = prepared;
    const approval = needsApproval(action, prepared, live, row);
    check();
    if (!approval) return execute(check);
    pending.add(call);
    let at: number;
    try {
      at = await ask(
        remote,
        request,
        d.clock,
        Math.min(current.expiresAt, d.clock.now() + (remote.approvalMs?.() ?? APPROVAL_MS)),
      );
      if (!valid()) throw refusal('remote.call_denied');
    } catch (error) {
      call.stop.abort();
      throw error;
    } finally {
      pending.delete(call);
    }
    if (action.path === 'code.writeTerminal' && live)
      return input.write(action.id, deviceId, current, live.input, at, () => execute(check));
    return execute(check);
  }
  return {
    run,
    invalidate,
    list: input.listForTerminal,
    close() {
      closed = true;
      for (const call of pending) call.stop.abort();
      input.close();
      unbind?.();
    },
  };
}
