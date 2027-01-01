import type { WriteTx } from '../../db';
import { isKodaError } from '../../kernel';
import {
  parseBody,
  signHook,
  verifyHook,
  type HookRequest,
  type HookResponse,
  type HookRoute,
  type Intake,
} from '../listener';
import { accept } from './accept';
import type { AutomationsCtx } from './context';
import { matches, parseFilter } from './filter';
import type { Payload } from './identity';
import { readAutomation, requireAutomation, type AutomationRow } from './rows';

/** `/hooks/<token>`: the checks of L18 §4.3 for a webhook trigger, in their order. */

const RATE = 60;
const BODY_LIMIT = 256 * 1024;
const DAY = 24 * 3_600_000;
/** Without a signed time only the id can tell a repeat, so it is kept for longer. */
export const DELIVERIES_KEPT = { koda: 7 * DAY, standard: 7 * DAY, github: 90 * DAY } as const;
const RETRY_AFTER = { 'retry-after': '60' };
/** A host whose desktop has another version. The update needs a while (L24b §5.22). */
const LATER: HookResponse = { status: 503, headers: { 'retry-after': '300' } };

interface Verdict {
  step?: number;
  matched: boolean;
}
/** One delivery under both of its names: the one its sender gave it and the one its signature proves. */
interface Signed {
  deliveryId: string;
  content?: string;
}

const json = (status: number, body: object): HookResponse => ({
  status,
  body: JSON.stringify(body),
});
const duplicate = () => json(200, { duplicate: true });

export function createHooks(ctx: AutomationsCtx, intake: Intake) {
  const { conn } = ctx.db;
  const stored = conn.prepare<[string], AutomationRow>(
    `select * from automations
      where webhook_token = ? and trigger_kind = 'webhook' and enabled = 1`,
  );
  const live = conn.prepare<[], AutomationRow>(
    "select * from automations where trigger_kind = 'webhook' and enabled = 1 order by id",
  );
  const waits = ({ id }: Pick<AutomationRow, 'id'>) => ctx.elsewhere?.waits?.(id) === true;
  const listens = (row: AutomationRow) =>
    row.enabled === 1 && (waits(row) || !ctx.elsewhere?.fires(row.id));
  const byToken = (token: string) => {
    const row = stored.get(token);
    return row && listens(row) ? row : undefined;
  };
  /** Samples Koda sends to itself, by delivery id. Nothing outside can guess one. */
  const samples = new Map<string, Verdict>();

  const sampleOf = ({ headers }: HookRequest) =>
    samples.get(
      headers['koda-delivery'] ?? headers['webhook-id'] ?? headers['x-github-delivery'] ?? '',
    );

  const known = conn.prepare(
    `select 1 from webhook_deliveries
      where automation_id = ? and delivery_id in (?, ?) and expires_at > ?`,
  );
  const seen = (automationId: string, { deliveryId, content = deliveryId }: Signed) =>
    known.get(automationId, deliveryId, content, ctx.clock.now()) !== undefined;

  function reserve(
    tx: WriteTx,
    automation: AutomationRow,
    { deliveryId, content = deliveryId }: Signed,
    size: number,
    outcome: 'accepted' | 'filtered',
  ): void {
    const now = ctx.clock.now();
    tx.conn.prepare('delete from webhook_deliveries where expires_at <= ?').run(now);
    const add = tx.conn.prepare(
      `insert into webhook_deliveries
         (automation_id, delivery_id, received_at, outcome, status_code, size, expires_at)
       values (?, ?, ?, ?, 202, ?, ?) on conflict do nothing`,
    );
    const until = now + DELIVERIES_KEPT[automation.webhook_scheme];
    for (const id of new Set([deliveryId, content]))
      add.run(automation.id, id, now, outcome, size, until);
  }

  function secretOf(automation: AutomationRow): string | HookResponse {
    try {
      if (automation.webhook_secret_ref !== null)
        return ctx.secrets.read(automation.webhook_secret_ref);
    } catch (error) {
      // A locked vault opens again: the sender may come back.
      if (!isKodaError(error) || error.code !== 'secret.not_found')
        return { status: 503, headers: RETRY_AFTER };
    }
    ctx.db.write((tx) => ctx.pause(tx, automation, 'secret'));
    return { status: 404 };
  }

  /** Steps 8 to 11 for a delivery that is signed and new. */
  async function take(
    automation: AutomationRow,
    body: Uint8Array,
    signed: Signed,
    sample: Verdict | undefined,
  ): Promise<HookResponse> {
    const refuse = (step: number, response: HookResponse) => {
      if (sample) sample.step = step;
      return response;
    };
    if (waits(automation)) return refuse(8, LATER);
    if (ctx.killSwitch.isEngaged()) {
      if (!sample) ctx.db.write((tx) => accept(ctx, tx, automation, { cause: 'webhook' }));
      return refuse(8, { status: 503, headers: RETRY_AFTER });
    }
    const parsed = parseBody(body);
    if (!parsed) return refuse(9, { status: 400 });
    const { deliveryId } = signed;
    if (!matches(parseFilter(automation.filter), { payload: parsed.value })) {
      if (!sample) ctx.db.write((tx) => reserve(tx, automation, signed, body.length, 'filtered'));
      return refuse(10, json(202, { accepted: false }));
    }
    if (sample) {
      sample.matched = true;
      return json(202, { accepted: true });
    }
    const runId = ctx.ids.next('arn');
    const payload: Payload = { value: parsed.value };
    let response: HookResponse = { status: 404 };
    await ctx.payloads.put(runId, JSON.stringify(payload), (tx, payloadBlob) => {
      const current = readAutomation(tx.conn, automation.id);
      if (!current || !listens(current) || waits(current)) {
        if (current && waits(current)) response = LATER;
        return ctx.payloads.drop(tx, payloadBlob, runId);
      }
      if (seen(automation.id, signed)) {
        ctx.payloads.drop(tx, payloadBlob, runId);
        response = duplicate();
        return;
      }
      const result = accept(ctx, tx, current, {
        cause: 'webhook',
        id: runId,
        ref: deliveryId,
        key: `w:${deliveryId}`,
        payloadBlob,
      });
      if (result.status !== 'queued') ctx.payloads.drop(tx, payloadBlob, runId);
      // Neither reserves the id: the sender tries again once it can be taken.
      if (result.status === 'refused') return;
      if (result.status === 'skipped' && result.reason === 'kill-switch') {
        response = { status: 503, headers: RETRY_AFTER };
        return;
      }
      reserve(tx, current, signed, body.length, 'accepted');
      ctx.emit(tx, 'webhook.received', `webhook:${automation.id}`, {
        automationId: automation.id as `aut_${string}`,
        deliveryId,
        size: body.length,
      });
      response =
        result.status === 'duplicate'
          ? duplicate()
          : json(202, {
              accepted: true,
              ...(result.status === 'queued' ? { runId: result.runId } : {}),
            });
    });
    return response;
  }

  const route: HookRoute = async (token, request) => {
    const sample = sampleOf(request);
    const refuse = (step: number, response: HookResponse) => {
      if (sample) sample.step = step;
      return { status: response.status, headers: response.headers ?? {} };
    };
    const asked = byToken(token);
    if (!asked) return refuse(1, { status: 404 });
    const read = await intake.body(request, { token, perMinute: RATE, bodyLimit: BODY_LIMIT });
    if ('status' in read) {
      ctx.logger.info('webhook refused', { automationId: asked.id, status: read.status });
      return refuse(read.step, read);
    }
    // It can be deleted, turned off or edited while the body arrives.
    const automation = byToken(token);
    if (!automation) return refuse(1, { status: 404 });
    const secret = secretOf(automation);
    if (typeof secret !== 'string') return refuse(5, secret);
    const { body } = read;
    const verdict = verifyHook(
      automation.webhook_scheme,
      { headers: request.headers, body },
      secret,
      ctx.clock.now(),
    );
    if (!verdict.ok) {
      ctx.logger.info('webhook refused', {
        automationId: automation.id,
        status: verdict.status,
        size: body.length,
      });
      return refuse(verdict.step, { status: verdict.status });
    }
    // A test sends a payload again, also in the second in which it came.
    if (seen(automation.id, sample ? { deliveryId: verdict.deliveryId } : verdict)) {
      if (sample) sample.step = 7;
      return duplicate();
    }
    return take(automation, body, verdict, sample);
  };

  return {
    route,
    /** The listener stays off until the first webhook automation exists (§5.5). */
    needed: () =>
      conn.prepare("select 1 from automations where trigger_kind = 'webhook' limit 1").get() !==
      undefined,
    /** What a relay may bring here (L24 §5.8.1). */
    tokens: () =>
      live.all().flatMap((row) => (row.webhook_token && listens(row) ? [row.webhook_token] : [])),
    /** Sends a signed sample to this computer's own address and says how it fared (R4112). */
    async sample(id: string, value: unknown) {
      const automation = requireAutomation(conn, id);
      if (automation.webhook_token === null || automation.webhook_secret_ref === null)
        return { status: 404, step: 1, matched: false };
      const secret = ctx.secrets.read(automation.webhook_secret_ref);
      const deliveryId = `koda-test-${ctx.token()}`;
      const body = JSON.stringify(value);
      const signed = signHook(
        automation.webhook_scheme,
        { body, deliveryId, now: ctx.clock.now() },
        secret,
      );
      const verdict: Verdict = { matched: false };
      samples.set(deliveryId, verdict);
      try {
        const status = await ctx.listener.post(
          `/hooks/${automation.webhook_token}`,
          { ...signed, 'content-type': 'application/json' },
          body,
        );
        return { status, ...verdict };
      } finally {
        samples.delete(deliveryId);
      }
    },
  };
}

export type Hooks = ReturnType<typeof createHooks>;
