import type { AutomationServices } from '@koda/contracts/rpc/connection-service';
import type { EventPayload } from '@koda/contracts/events';
import type { WorkEvents, WriteTx } from '../../db';
import { asKodaError } from '../../kernel';
import { createIntake } from '../listener';
import type { Principal } from '@koda/contracts/principal';
import { copyRoutines } from './copy';
import { adoptImported, type ImportedRoutines } from './adopt';
import { createAgentRoutines } from './agent-routines';
import { createContext } from './context';
import { createDefinitions } from './definitions';
import { createDispatcher } from './dispatch';
import { createExternal } from './external';
import { createHandOver } from './hand-over';
import { createHooks } from './hooks';
import { createInstalled } from './installed';
import { runView } from './view';
import { createHookSecrets } from './hook-secrets';
import { createLifecycle } from './lifecycle';
import type { AutomationsDeps } from './ports';
import { createQueries } from './queries';
import { readAutomation, type RunRow } from './rows';
import { createRunCommands } from './run-commands';
import { createScheduler } from './scheduler';
import { createWatcher } from './watch';

/** Automations and routines (L18): definitions, their schedule, their runs and their webhooks. */

export function createAutomations(
  deps: AutomationsDeps & { workEvents: WorkEvents; imports: ImportedRoutines },
) {
  const ctx = createContext(deps, {
    dispatch: (id) => dispatcher.dispatch(id),
    reschedule: () => {
      scheduler.arm();
      syncListener();
    },
  });
  let open = false;
  const watcher = createWatcher(ctx);
  const dispatcher = createDispatcher(ctx, watcher.changed);
  const scheduler = createScheduler(ctx);
  const definitions = createDefinitions(ctx, dispatcher);
  const hookSecrets = createHookSecrets(ctx);
  const runs = createRunCommands(ctx, dispatcher);
  const queries = createQueries(ctx);
  const hooks = createHooks(ctx, createIntake(ctx.clock));
  const lifecycle = createLifecycle(ctx, { definitions, watcher });
  ctx.listener.add('/hooks/', hooks.route, hooks.needed, { tokens: hooks.tokens });
  lifecycle.watch(deps.workEvents);

  function syncListener(): void {
    if (!open) return;
    ctx.listener
      .sync()
      .catch((error: unknown) =>
        ctx.logger.warn('webhook listener failed', { code: asKodaError(error).code }),
      );
  }

  const done = <T>(value: T) => ({ value, changeSeq: ctx.feed.head() });
  const row = (id: string) => done(queries.automation(id));

  const service = {
    automations: {
      list: queries.list,
      get: queries.get,
      runs: queries.runs,
      overview: () => ({
        ...queries.overview(),
        ...(scheduler.wakeFailed() ? { wakeFailed: true as const } : {}),
      }),
      upcoming: queries.upcoming,
      previewSchedule: queries.previewSchedule,
      async create(input, { principal }) {
        return row(await definitions.create('workspace', input, principal));
      },
      async update({ id, patch }, { principal }) {
        await definitions.update(id, patch, principal);
        return row(id);
      },
      setEnabled({ id, enabled }, { principal }) {
        definitions.setEnabled(id, enabled, principal);
        const automation = queries.automation(id);
        return done({ ...automation, controlOwed: automation.hostInstall?.controlOwed ?? false });
      },
      async duplicate({ id, name }, { principal }) {
        return row(await definitions.duplicate(id, name, principal));
      },
      delete({ id }, { principal }) {
        ctx.db.write((tx) => definitions.remove(tx, id, principal));
        return done({ ok: true as const });
      },
      async runNow({ id, payload }, { principal }) {
        const runId = await runs.runNow(id, payload, principal);
        return done({ runId: runId as `arn_${string}` });
      },
      async test({ id }, { principal }) {
        return done({ runId: (await runs.test(id, principal)) as `arn_${string}` });
      },
      cancelRun({ runId }, { principal }) {
        runs.cancel(runId, principal);
        return done({ ok: true as const });
      },
      setPrecheck({ id, argv, cwd }, { principal }) {
        definitions.setPrecheck(id, argv && { argv, cwd }, principal);
        return row(id);
      },
      async revealWebhookSecret({ id }, { principal }) {
        return done({ secret: await hookSecrets.reveal(id, principal) });
      },
      async rotateWebhookSecret({ id }, { principal }) {
        return done({ secret: await hookSecrets.rotate(id, principal) });
      },
      setWebhookSecret({ id, secretFormId, scheme }, { principal }) {
        hookSecrets.take(id, { formId: secretFormId, scheme }, principal);
        return row(id);
      },
      async sendTestDelivery({ id }) {
        const { value } = await runs.lastPayload(id);
        return done(await hooks.sample(id, value));
      },
    },
    routines: {
      list: queries.routines,
      async create(input, { principal }) {
        return done(queries.routine(await definitions.create('agent', input, principal)));
      },
      async update({ id, patch }, { principal }) {
        await definitions.update(id, patch, principal);
        return done(queries.routine(id));
      },
      delete({ id }, { principal }) {
        ctx.db.write((tx) => definitions.remove(tx, id, principal));
        return done({ ok: true as const });
      },
    },
  } satisfies Pick<AutomationServices, 'automations' | 'routines'>;

  return {
    service,
    /** How an event of a connected app starts a run (§5.7.3). */
    external: createExternal(ctx),
    /** What the routine tools of an agent write (§5.15). */
    agentRoutines: createAgentRoutines(ctx, definitions),
    /** For a place that fires automations instead of this computer (§5.13). */
    handOver: createHandOver(ctx),
    /** For a host: what a desktop put here (§5.13.2). */
    installed: createInstalled(ctx, definitions),
    runHere: runs.here,
    runView: (row: RunRow) => runView(ctx, row),
    /** What `automations.setEnabled` is allowed by (`accessFor`, §3.2). */
    accessRow(id: string) {
      const stored = readAutomation(ctx.db.conn, id);
      return stored && { id: stored.id, pausedReason: stored.paused_reason };
    },
    start() {
      open = true;
      ctx.db.write((tx) => adoptImported(ctx, deps.imports, tx));
      lifecycle.reconcile();
      ctx.engine.sweep();
      watcher.start();
      dispatcher.start();
      scheduler.start();
      syncListener();
    },
    /** An agent was imported while the Core runs. */
    adopt: (tx: WriteTx) => adoptImported(ctx, deps.imports, tx),
    /** For the duplicate of an agent, in its transaction (L10 §5.4). */
    copyRoutines: (tx: WriteTx, from: string, to: string, principal: Principal) => {
      copyRoutines(ctx, tx, from, to, principal);
    },
    accountRemoving: lifecycle.accountRemoving,
    listenerFailed(tx: WriteTx, payload: EventPayload<'automation.listener_failed'>) {
      ctx.emit(tx, 'automation.listener_failed', 'system', payload);
      // The address on every webhook automation may have changed.
      ctx.feed.append(tx, [{ topic: 'automations', entityId: null, op: 'invalidate' }]);
    },
    settingsChanged() {
      scheduler.wakeSettingChanged();
      syncListener();
    },
    suspended: scheduler.suspended,
    resumed: scheduler.resumed,
    /** The vault was unlocked or a provider answered. */
    modelsChanged: dispatcher.dispatchAll,
    idle: dispatcher.idle,
    runChanged: watcher.changed,
    async stop() {
      open = false;
      scheduler.stop();
      watcher.stop();
      await Promise.all([dispatcher.stop(), ctx.listener.close()]);
    },
  };
}

export type Automations = ReturnType<typeof createAutomations>;
