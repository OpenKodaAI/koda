import type { AutomationDraft, AutomationPatch } from '@koda/contracts/entities/automations';
import type { InputOf, OutputOf } from '../../procedures';
import { KodaError } from '@koda/contracts/errors';
import { catalogOf } from '../automations/catalog';
import * as commands from '../automations/commands';
import { assertSchedule, nextTimes, occurrences } from '../automations/cron';
import { acceptsSample } from '../automations/filter';
import { claimAutomationForm } from '../automations/forms';
import { copiesOf } from '../automations/host-copies';
import { cancel, start } from '../automations/runs';
import type { StoredAutomation } from '../automations/state';
import { automationView, detailView, runView } from '../automations/view';
import { fail, optionalKey, result, str } from '../kernel';
import { paginate } from './lists';
import type { MockContext, MockHandler, MockHandlers } from './types';

/** `automations.*` of the mock Core (L18 §3.1, §3.2). */

const WEEK = 7 * 24 * 3_600_000;
const ok = { ok: true } as const;
const find = (input: Record<string, unknown>, ctx: MockContext) =>
  ctx.state.automations.get(str(input, 'id'));

const TABS: Record<string, (row: StoredAutomation) => boolean> = {
  all: () => true,
  scheduled: (row) => row.trigger.kind === 'schedule',
  event: (row) => row.trigger.kind !== 'schedule',
  paused: (row) => !row.enabled,
};

function overview(ctx: MockContext): OutputOf<'automations.overview'> {
  const rows = ctx.state.automations.workspace();
  const since = ctx.kernel.now() - WEEK;
  const runs = rows
    .flatMap((row) => row.runs)
    .filter((run) => run.status !== 'skipped' && Date.parse(run.startedAt) >= since);
  const success = runs.filter((run) => run.status === 'success').length;
  const finished = success + runs.filter((run) => run.status === 'failed').length;
  return {
    active: rows.filter((row) => row.enabled).length,
    runsThisWeek: runs.length,
    missedWhileOff: rows.some((row) =>
      row.runs.some((run) => run.skipReason === 'missed' && Date.parse(run.startedAt) >= since),
    ),
    ...(finished > 0 ? { successRate: success / finished } : {}),
  };
}

function upcoming(ctx: MockContext, count = 5): OutputOf<'automations.upcoming'> {
  return ctx.state.automations
    .workspace()
    .flatMap(({ id, enabled, trigger }) => {
      if (!enabled || trigger.kind !== 'schedule') return [];
      const found: OutputOf<'automations.upcoming'> = [];
      for (const at of occurrences(trigger.cron, trigger.tz, ctx.kernel.now())) {
        found.push({ automationId: id, at: new Date(at).toISOString() });
        if (found.length === count) break;
      }
      return found;
    })
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, count);
}

function previewSchedule(input: InputOf<'automations.previewSchedule'>, ctx: MockContext) {
  const { cron, tz, count = 5 } = input;
  try {
    assertSchedule(cron, tz, ctx.kernel.now());
  } catch (error) {
    if (error instanceof KodaError) return { valid: false, next: [] };
    throw error;
  }
  return { valid: true, next: nextTimes(cron, tz, ctx.kernel.now(), count) };
}

/** A command that answers the row it changed. */
const change =
  (path: string, run: (input: Record<string, unknown>, ctx: MockContext) => StoredAutomation) =>
  (input: Record<string, unknown>, ctx: MockContext) =>
    ctx.kernel.once(optionalKey(input), path, () =>
      result(automationView(ctx, run(input, ctx)), ctx.kernel.head),
    );

/** A command about the copy that a host keeps. It answers that copy. */
const moved =
  (
    path: string,
    run: (row: StoredAutomation, input: Record<string, unknown>, ctx: MockContext) => void,
  ): MockHandler =>
  (input, ctx) =>
    ctx.kernel.once(optionalKey(input), path, () => {
      const row = find(input, ctx);
      run(row, input, ctx);
      return result(structuredClone(row.install), ctx.kernel.head);
    });

const started =
  (cause: 'manual' | 'test'): MockHandler =>
  (input, ctx) =>
    ctx.kernel.once(optionalKey(input), `automations.${cause}`, () => {
      const row = find(input, ctx);
      if (input.payload !== undefined && row.trigger.kind === 'schedule')
        fail('rpc.invalid_input', 'payload');
      const runId = start(ctx, row, cause);
      return result({ runId }, ctx.kernel.head);
    });

export const automationHandlers: MockHandlers = {
  'automations.list': (input, ctx) => {
    const { items, nextCursor } = paginate(
      ctx.state.automations.workspace().filter(TABS[String(input.tab ?? 'all')] ?? (() => false)),
      input,
      50,
      200,
    );
    return { items: items.map((row) => automationView(ctx, row)), nextCursor };
  },
  'automations.get': (input, ctx) => detailView(ctx, find(input, ctx)),
  'automations.runs': (input, ctx) => {
    const { items, nextCursor } = paginate(find(input, ctx).runs, input, 50, 100);
    return { items: items.map((run) => runView(ctx, run)), nextCursor };
  },
  'automations.overview': (_input, ctx) => overview(ctx),
  'automations.upcoming': (input, ctx) =>
    upcoming(ctx, (input as InputOf<'automations.upcoming'>).count),
  'automations.eventCatalog': (_input, ctx) => catalogOf(ctx.state),
  'automations.previewSchedule': (input, ctx) =>
    previewSchedule(input as InputOf<'automations.previewSchedule'>, ctx),
  'automations.create': change('automations.create', (input, ctx) =>
    commands.create(ctx, 'workspace', input as unknown as AutomationDraft),
  ),
  'automations.update': change('automations.update', (input, ctx) => {
    const row = find(input, ctx);
    commands.update(ctx, row, input.patch as AutomationPatch);
    return row;
  }),
  'automations.setEnabled': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'automations.setEnabled', () => {
      const row = find(input, ctx);
      commands.setEnabled(ctx, row, input.enabled === true);
      return result(
        { ...automationView(ctx, row), controlOwed: row.install?.controlOwed ?? false },
        ctx.kernel.head,
      );
    }),
  'automations.duplicate': change('automations.duplicate', (input, ctx) =>
    commands.duplicate(ctx, find(input, ctx), str(input, 'name')),
  ),
  'automations.delete': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'automations.delete', () => {
      commands.remove(ctx, find(input, ctx));
      return result(ok, ctx.kernel.head);
    }),
  'automations.runNow': started('manual'),
  'automations.test': started('test'),
  'automations.cancelRun': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'automations.cancelRun', () => {
      cancel(ctx, str(input, 'runId'));
      return result(ok, ctx.kernel.head);
    }),
  'automations.setPrecheck': change('automations.setPrecheck', (input, ctx) => {
    const { argv, cwd } = input as unknown as InputOf<'automations.setPrecheck'>;
    const row = find(input, ctx);
    commands.setPrecheck(
      ctx,
      row,
      argv ? { argv, ...(cwd === undefined ? {} : { cwd }) } : undefined,
    );
    return row;
  }),
  'automations.revealWebhookSecret': (input, ctx) => {
    const { secret } = find(input, ctx);
    if (secret === null) fail('secret.not_found');
    return result({ secret }, ctx.kernel.head);
  },
  'automations.rotateWebhookSecret': (input, ctx) => {
    const row = find(input, ctx);
    if (row.token === null) fail('secret.not_found');
    const secret = commands.newSecret(ctx);
    return result({ secret }, ctx.state.automations.edit(row, { secret }));
  },
  'automations.setWebhookSecret': change('automations.setWebhookSecret', (input, ctx) => {
    const { scheme, secretFormId } = input as unknown as InputOf<'automations.setWebhookSecret'>;
    const row = find(input, ctx);
    if (row.token === null || row.trigger.kind !== 'webhook') fail('secret.not_found');
    claimAutomationForm(ctx, secretFormId);
    ctx.state.automations.edit(row, {
      secret: commands.newSecret(ctx),
      trigger: { ...row.trigger, scheme },
    });
    return row;
  }),
  'automations.sendTestDelivery': (input, ctx) => {
    const { enabled, token, secret, trigger } = find(input, ctx);
    const answer =
      !enabled || token === null || secret === null || trigger.kind !== 'webhook'
        ? { status: 404, step: 1, matched: false }
        : ctx.sim.runs.killSwitch
          ? { status: 503, step: 8, matched: false }
          : acceptsSample(trigger.filter)
            ? { status: 202, matched: true }
            : { status: 202, step: 10, matched: false };
    return result(answer, ctx.kernel.head);
  },
  'automations.hostCopies': (input, ctx) => copiesOf(ctx, find(input, ctx), str(input, 'hostId')),
  'automations.installOnHost': moved('automations.installOnHost', (row, input, ctx) => {
    const hostId = str(input, 'hostId');
    const { refusal: reason } = copiesOf(ctx, row, hostId);
    if (reason) throw new KodaError('automation.not_installable', { params: { reason } });
    if (!row.install) ctx.state.installs.install(row, hostId);
  }),
  'automations.uninstallFromHost': moved('automations.uninstallFromHost', (row, _input, ctx) => {
    ctx.state.installs.remove(row);
  }),
};
