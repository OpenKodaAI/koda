import { parseEventPayload } from '@koda/contracts/events';
import { idSchema } from '@koda/contracts/schemas/ids';
import { publishEvent } from '../../db';
import { KodaError } from '../../kernel';
import type { ExternalStart, RuntimeHandle } from '../../runtimes';
import type { EngineCtx } from '../runs/context';
import { letters } from './authority';
import { cappedAccess } from './notice';
import type { CliRequest, CliTarget, CliDeps } from './ports';

interface Saved {
  runtime: string;
  credential_id: string | null;
  external_id: string | null;
  host_id: string | null;
  state: string;
  cwd: string;
  resumable: number;
  permission_mode: string;
  full_access_ack_id: string | null;
  last_seen_seq: number;
}
export interface Binding {
  input: CliRequest;
  target: CliTarget;
  start: ExternalStart;
}
export const identity = (start: ExternalStart) => ({
  sessionId: idSchema('ses').parse(start.sessionId),
  agentId: idSchema('agt').parse(start.agentId),
});
export function saved(ctx: EngineCtx, input: Pick<CliRequest, 'sessionId' | 'agentId'>) {
  return ctx.db.conn
    .prepare('select * from runtime_sessions where session_id=? and agent_id=?')
    .get(input.sessionId, input.agentId) as Saved | undefined;
}
export function needsHandoff(pin: Saved, replacingModel = false) {
  // A different model retires the live process before acquiring its successor.
  return (
    pin.state === 'lost' ||
    (!pin.resumable &&
      ((pin.state === 'idle' && !!pin.external_id) || (pin.state === 'live' && replacingModel)))
  );
}
export function checkPin(ctx: EngineCtx, input: CliRequest, target: CliTarget, cwd: string) {
  const prior = saved(ctx, input);
  if (
    prior &&
    (needsHandoff(prior) ||
      prior.runtime !== target.runtime ||
      prior.host_id !== target.hostId ||
      prior.credential_id !== target.credentialId ||
      prior.cwd !== cwd)
  )
    throw new KodaError('runtime.blocked_by_policy');
  return prior;
}
export function pin(ctx: EngineCtx, b: Binding, runId: string, resume: boolean) {
  const { input, target, start } = b;
  ctx.db.write((tx) => {
    checkPin(ctx, input, target, start.cwd);
    const now = ctx.clock.now();
    tx.conn
      .prepare(
        `
    insert into runtime_sessions(session_id,agent_id,runtime,credential_id,cwd,permission_mode,
      mediation,guarantee_level,host_id,drive,unenforced_json,full_access_ack_id,resumable,created_at,updated_at)
    values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    on conflict (session_id,agent_id) do update set
      permission_mode=excluded.permission_mode,mediation=excluded.mediation,guarantee_level=excluded.guarantee_level,
      unenforced_json=excluded.unenforced_json,full_access_ack_id=excluded.full_access_ack_id,
      resumable=excluded.resumable,updated_at=excluded.updated_at`,
      )
      .run(
        input.sessionId,
        input.agentId,
        target.runtime,
        target.credentialId,
        start.cwd,
        target.mode,
        target.mediation,
        target.view.guarantee,
        target.hostId,
        start.drive,
        letters(target),
        target.ackId,
        Number(resume),
        now,
        now,
      );
    tx.conn
      .prepare('update runs set permission_mode=? where id=?')
      .run(target.decides ?? target.mode, runId);
    cappedAccess(ctx, tx, { ...input, runId }, target);
    ctx.touch(tx, input.conversationId, input.agentId);
  });
}
// Keep the file journal's binding through afterTurn, but revoke the right to resume
// before the first await. A restart during cleanup must take the handoff path.
export function retire(ctx: EngineCtx, b: Binding & { handle?: RuntimeHandle }) {
  const retiring = b.start.resumeExternalId ?? b.handle?.externalId ?? null;
  if (updateState(ctx, b, 'idle', { retiring }))
    return () => updateState(ctx, b, 'lost', { retiring });
}
function ownsRetirement(ctx: EngineCtx, b: Binding, thread: string | null, final: boolean) {
  const pin = saved(ctx, b.input);
  return (
    pin?.external_id === thread &&
    pin.cwd === b.start.cwd &&
    pin.host_id === b.target.hostId &&
    (!final ||
      (pin.state === 'idle' &&
        !pin.resumable &&
        pin.permission_mode === 'plan' &&
        pin.full_access_ack_id === null))
  );
}
export function state(
  ctx: EngineCtx,
  b: Binding,
  to: 'idle' | 'live' | 'lost',
  externalId?: string,
) {
  updateState(ctx, b, to, { externalId });
}
function updateState(
  ctx: EngineCtx,
  b: Binding,
  to: 'idle' | 'live' | 'lost',
  { externalId, retiring }: { externalId?: string | undefined; retiring?: string | null },
) {
  if (!ctx.db.conn.open) return;
  const { input, target } = b;
  const revoke = Number(to === 'lost' || retiring !== undefined);
  return ctx.db.write((tx) => {
    if (retiring !== undefined && !ownsRetirement(ctx, b, retiring, to === 'lost')) return false;
    const changed = tx.conn
      .prepare(
        `update runtime_sessions set state=?,updated_at=?,
       external_id=case when ?='lost' then null else coalesce(?,external_id) end,
       permission_mode=case when ? then 'plan' else permission_mode end,
       full_access_ack_id=case when ? then null else full_access_ack_id end,
       resumable=case when ? then 0 else resumable end
       where session_id=? and agent_id=? and credential_id=? and runtime=? and (state<>'lost' or ?='live')`,
      )
      .run(
        to,
        ctx.clock.now(),
        to,
        externalId ?? null,
        revoke,
        revoke,
        revoke,
        input.sessionId,
        input.agentId,
        target.credentialId,
        target.runtime,
        to,
      );
    if (changed.changes) ctx.touch(tx, input.conversationId, input.agentId);
    else if (to === 'live') throw new KodaError('runtime.ack_stale');
    return !!changed.changes;
  });
}
export function processEvent(
  ctx: EngineCtx,
  deps: CliDeps,
  b: Binding,
  type: 'started' | 'exited',
) {
  if (!ctx.db.conn.open) return;
  const { start, target } = b;
  const info = { ...identity(start), cwd: deps.context.redactor.redact(start.cwd).text };
  const events = { events: ctx.events, domainBus: deps.domainBus };
  ctx.db.write((tx) => {
    if (type === 'started')
      publishEvent(events, tx, 'runtime.process_started', 'system', {
        ...info,
        runtime: target.runtime,
      });
    else {
      const result = { ...info, code: null, signal: null };
      publishEvent(
        events,
        tx,
        'runtime.process_exited',
        'system',
        parseEventPayload('runtime.process_exited', result).success
          ? result
          : { ...identity(start), code: null, signal: null },
      );
    }
  });
}
export function resetStale(ctx: EngineCtx) {
  const old = ctx.db.conn
    .prepare(
      `select distinct s.conversation_id from runtime_sessions r join sessions s on s.id=r.session_id
    where r.state='live' or (r.state='lost' and r.permission_mode<>'plan')`,
    )
    .pluck()
    .all() as string[];
  if (!old.length) return;
  ctx.db.write((tx) => {
    tx.conn
      .prepare(`update runtime_sessions set state='idle',updated_at=? where state='live'`)
      .run(ctx.clock.now());
    tx.conn
      .prepare(
        "update runtime_sessions set permission_mode='plan',full_access_ack_id=null where state='lost'",
      )
      .run();
    for (const id of old) ctx.touch(tx, id);
  });
}
