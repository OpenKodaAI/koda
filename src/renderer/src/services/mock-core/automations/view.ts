import type { Automation, AutomationDetail, Routine } from '@koda/contracts/entities/automations';
import type { AutomationRun } from '@koda/contracts/entities/automation-runs';
import type { MockContext } from '../handlers/types';
import { deliveryOf } from './delivery';
import type { StoredAutomation, StoredRun } from './state';

/** Rows as clients read them (L18 §3.1, §9). */

const RUNS_IN_LIST = 10;

/** Drops what is undefined: a strict client refuses a key without a value. */
const clean = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, part]) => part !== undefined)) as T;

export function runView(ctx: MockContext, run: StoredRun): AutomationRun {
  const { live, ...row } = run;
  const seconds =
    live && row.status === 'running'
      ? Math.max(0, Math.floor((ctx.kernel.now() - Date.parse(row.startedAt)) / 1000))
      : row.durationSeconds;
  return structuredClone(clean({ ...row, durationSeconds: seconds }));
}

/** An installed copy runs on its host, which fires it instead of this computer. */
const onHost = ({ install }: StoredAutomation) =>
  install !== undefined && !install.desktopFires && install.state !== 'desktop';

function definition(ctx: MockContext, row: StoredAutomation) {
  const {
    owner: _owner,
    token: _token,
    secret: _secret,
    conversationId: _conversation,
    runs: _runs,
    id: _id,
    agentId: _agent,
    prompt: _prompt,
    installId: _installId,
    install,
    ...rest
  } = row;
  const [next] = row.enabled ? ctx.state.automations.next(row, 1) : [];
  return clean({
    ...rest,
    destination:
      row.owner === 'agent'
        ? { ...row.destination, kind: 'conversation' as const }
        : row.destination,
    runsOnHost: onHost(row),
    ...(install ? { hostInstall: install } : {}),
    ...deliveryOf(ctx, row),
    ...(next ? { nextRunAt: next } : {}),
  });
}

export function automationView(ctx: MockContext, row: StoredAutomation): Automation {
  const { id, agentId, prompt } = row;
  return structuredClone({
    id,
    agentId,
    prompt,
    runs: row.runs.slice(0, RUNS_IN_LIST).map((run) => runView(ctx, run)),
    ...definition(ctx, row),
  });
}

export function addressOf(ctx: MockContext) {
  const base = ctx.state.setting('automations.webhookBaseUrl');
  return typeof base === 'string' && base !== ''
    ? { base: base.replace(/\/+$/, ''), reachability: 'tunnel' as const }
    : {
        base: `http://127.0.0.1:${String(ctx.state.setting('automations.webhookPort'))}`,
        reachability: 'local' as const,
      };
}

export function detailView(ctx: MockContext, row: StoredAutomation): AutomationDetail {
  const { base, reachability } = addressOf(ctx);
  const { trigger, token } = row;
  return {
    ...automationView(ctx, row),
    ...(trigger.kind === 'webhook' && token !== null
      ? { webhook: { url: `${base}/hooks/${token}`, reachability, scheme: trigger.scheme } }
      : {}),
    ...(trigger.kind === 'schedule'
      ? { schedule: { next: ctx.state.automations.next(row, 5) } }
      : {}),
  };
}

export function routineView(ctx: MockContext, row: StoredAutomation): Routine {
  const last = row.runs.find((run) => run.status !== 'skipped' && run.status !== 'queued');
  return structuredClone({
    id: row.id as Routine['id'],
    agentId: row.agentId as Routine['agentId'],
    instruction: row.prompt,
    ...(last ? { lastRunAt: last.startedAt } : {}),
    ...definition(ctx, row),
  });
}
