import type { Id } from '@koda/contracts/ids';
import type { RunBundleV1, RunTemplateV1 } from '@koda/contracts/link/run-bundle';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { RunRequest, RunStarted } from '../../work/automations';
import type { Gate } from './gate';
import type { AutonomyDeps, HeldInstall, HostFiring } from './ports';
import type { AutonomyState } from './state';
import type { Prepared, Templates } from './templates';

/**
 * A run that this host starts by itself (L24b §5.33.2). The installed template is a bundle without
 * a run, so the run gets its name, its words and the newest policy here and then takes the same way
 * as one that the desktop sent.
 */

const OPEN = `select 1 from runs where conversation_id = ?
  and status not in ('completed', 'failed', 'cancelled') limit 1`;
/** What was prepared this long ago may no longer be what the policy says. */
const FRESH_MS = 60_000;

interface Ready extends Prepared {
  install: HeldInstall;
  template: RunTemplateV1;
  conversationId: string;
  opened: boolean;
  /** The policy that the writes below follow. */
  policyAt: number;
  at: number;
}

export function createFiring(
  deps: AutonomyDeps,
  {
    state,
    gate,
    templates,
    lend,
  }: { state: AutonomyState; gate: Gate; templates: Templates; lend(runId: string): void },
): HostFiring {
  const { db, clock, ids, engine } = deps;
  const ready = new Map<string, Ready>();
  const conversationOf = db.conn
    .prepare('select run_conversation_id from automations where id = ?')
    .pluck();

  const templateOf = async ({ templateSha256 }: HeldInstall) =>
    templateSha256 === null ? undefined : (await deps.installs.contentOf(templateSha256))?.template;

  const bundleOf = (one: Pick<Ready, 'template' | 'conversationId'>, run: RunBundleV1['run']) =>
    templates.bundleOf(one.template, one.conversationId, run);

  const runOf = (
    { trigger, principal, instructionSource, text }: RunRequest,
    { runId, messageId }: { runId: Id<'run'>; messageId: Id<'msg'> },
  ): RunBundleV1['run'] => ({
    ...{ id: runId, trigger, principal, instructionSource, unattended: true },
    input: {
      ...{ messageId, author: 'system', attachments: [] },
      blocks: [{ type: 'text', markdown: text }],
    },
  });

  /** What was prepared, once. Undefined when the desktop said something else in the meantime. */
  function take(automationId: string): Ready | undefined {
    const one = ready.get(automationId);
    ready.delete(automationId);
    const now = state.install(automationId);
    if (!one || now?.generation !== one.install.generation || !gate.starts(automationId))
      return undefined;
    const fresh = state.get('policy')?.at === one.policyAt && clock.now() - one.at <= FRESH_MS;
    return fresh ? one : undefined;
  }
  /** It is prepared again and starts then. */
  const waits = { status: 'refused', code: 'conversation.busy' } as const;

  return {
    async prepare(automationId) {
      ready.delete(automationId);
      const install = state.install(automationId);
      if (!install || !gate.starts(automationId)) return false;
      const template = await templateOf(install);
      if (!template) throw new KodaError('host.home_unreachable');
      const known = conversationOf.get(automationId) as string | null | undefined;
      const conversationId = known ?? ids.next('cnv');
      const policyAt = state.get('policy')?.at ?? -1;
      const prepared = await templates.prepare(template, conversationId);
      if (!prepared) return false;
      ready.set(automationId, {
        ...prepared,
        ...{ install, template, conversationId, policyAt, at: clock.now() },
        opened: known !== undefined && known !== null,
      });
      return true;
    },

    open(tx, automationId) {
      const one = ready.get(automationId);
      if (!one) throw new KodaError('host.home_unreachable');
      one.write(tx);
      hide(tx, automationId, one);
      return one.conversationId;
    },

    start(tx, request): RunStarted {
      const { automationId, automationRunId, conversationId } = request;
      const one = take(automationId);
      if (!one || tx.conn.prepare(OPEN).get(conversationId)) return waits;
      const runId = ids.next('run');
      const run = runOf(request, { runId, messageId: ids.next('msg') });
      const bundle = bundleOf(one, run);
      if (!bundle) return { status: 'refused', code: 'agent.not_found' };
      one.write(tx);
      const { sessionId } = engine.given.start(tx, {
        ...{ runId, trigger: request.trigger, principal: request.principal, unattended: true },
        ...{ purpose: 'automation', instructionSource: request.instructionSource },
        modeCap: request.modeCap === null ? null : { mode: request.modeCap, from: 'origin' },
        ...{ chainDepth: request.chainDepth, depth: 0, parentRunId: null, rootRunId: null },
        ...{ retryOfRunId: null, taskId: null, automationRunId, lenderRunId: null },
        ...{ conversationId, agentId: one.template.agent.id, sessionId: null, nextOrd: 1 },
        ...{ input: run.input },
        ...{ unreachable: one.unreachable },
        taint: request.taint.map((source) => ({ source, state: 'tainted' as const })),
      });
      templates.keep(tx, runId, bundle, one.chain);
      mark(tx, runId, one, automationRunId);
      tx.afterCommit(() => lend(runId));
      return { status: 'started', runId, sessionId, conversationId };
    },

    startExternal(tx, request, deliver): RunStarted {
      const one = take(request.automationId);
      if (!one) return waits;
      // The rows of the policy first: they say whether outsiders may give this agent work.
      one.write(tx);
      // The rows name a conversation, which is the same one the next time.
      if (!one.opened) {
        hide(tx, request.automationId, one);
        tx.conn
          .prepare('update automations set run_conversation_id = ? where id = ?')
          .run(one.conversationId, request.automationId);
      }
      const started = deliver();
      if (started.status !== 'started') return started;
      const { runId, conversationId } = started;
      const messageId = tx.conn
        .prepare('select input_message_id from runs where id = ?')
        .pluck()
        .get(runId) as Id<'msg'>;
      const run = runOf(request, { runId: runId as Id<'run'>, messageId });
      const bundle = bundleOf({ template: one.template, conversationId }, run);
      if (!bundle) throw new KodaError('agent.not_found', { params: { id: request.agentId } });
      templates.keep(tx, runId, bundle, one.chain);
      mark(tx, runId, one, request.automationRunId);
      tx.afterCommit(() => lend(runId));
      return started;
    },
  };
}

/** Nobody sees the conversations of an automation in a list (L18 §5.8). */
function hide(
  tx: WriteTx,
  automationId: string,
  { conversationId }: Pick<Ready, 'conversationId'>,
) {
  const origin = automationId.startsWith('rtn_') ? 'routine' : 'automation';
  tx.conn
    .prepare('update conversations set hidden = 1, origin = ?, automation_id = ? where id = ?')
    .run(origin, automationId, conversationId);
}

/** The header of the run says which install it belongs to and what fired it (L24b §5.16). */
function mark(
  tx: WriteTx,
  runId: string,
  { install }: Pick<Ready, 'install'>,
  automationRunId: string,
): void {
  tx.conn
    .prepare(
      `update link_runs set kind = 'autonomous', install_id = ?,
         occurrence_key = (select occurrence_key from automation_runs where id = ?)
        where run_id = ?`,
    )
    .run(install.installId, automationRunId, runId);
}
