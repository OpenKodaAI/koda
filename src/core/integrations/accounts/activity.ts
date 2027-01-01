import * as z from 'zod';
import { IntegrationActivityViewSchema } from '@koda/contracts/entities/integrations';
import type { KodaInputs } from '@koda/contracts/rpc';
import type { Db, WriteTx, ChangeFeed } from '../../db';
import { KodaError, toIso, type Clock, type IdGenerator } from '../../kernel';

interface Routing {
  integrationId: string;
  accountId: string;
  agentId?: string | undefined;
  runId?: string | undefined;
}
export interface ActivityInput extends Routing {
  tool: string;
}
type SystemAction = 'connected' | 'refresh_failed' | 'revoked';
type Outcome = 'success' | 'failure';
type ToolAction = 'tool_call' | 'pr_opened' | 'pushed' | 'review_submitted' | 'job_rerun';
const actions = new Map<string, ToolAction>([
  ['github.create_pull_request', 'pr_opened'],
  ['gitlab.create_merge_request', 'pr_opened'],
  ['gitlab.push_branch', 'pushed'],
  ['github.review_pull_request', 'review_submitted'],
  ['gitlab.review_merge_request', 'review_submitted'],
  ['github.rerun_workflow', 'job_rerun'],
  ['gitlab.rerun_pipeline', 'job_rerun'],
]);
const maximum = 500;
const cursorSchema = z.tuple([
  z.coerce.number().int().nonnegative(),
  IntegrationActivityViewSchema.shape.id,
]);
const rowSchema = z.object({
  id: z.string(),
  account_id: z.string(),
  integration_id: z.string(),
  agent_id: z.string().nullable(),
  run_id: z.string().nullable(),
  tool: z.string().nullable(),
  at: z.number(),
  result: z.string(),
  action_key: z.string(),
});
function view(row: z.infer<typeof rowSchema>) {
  return IntegrationActivityViewSchema.parse({
    id: row.id,
    accountId: row.account_id,
    integrationId: row.integration_id,
    agentId: row.agent_id ?? undefined,
    runId: row.run_id ?? undefined,
    tool: row.tool ?? undefined,
    result: row.result,
    at: toIso(row.at),
    action: { key: row.action_key, params: row.tool ? { title: row.tool } : {} },
  });
}
export function changed(feed: ChangeFeed, tx: WriteTx, id: string) {
  feed.append(tx, [
    { topic: 'integrations', entityId: id, op: 'invalidate' },
    { topic: 'integration', entityId: id, op: 'invalidate' },
  ]);
}
export function activity({
  db,
  clock,
  ids,
  feed,
}: {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  feed: ChangeFeed;
}) {
  function record(
    tx: WriteTx,
    input: Routing,
    key: SystemAction | ToolAction,
    result: Outcome | 'pending',
    tool?: string,
  ) {
    const id = ids.next('iac');
    const { integrationId, accountId, agentId, runId } = input;
    tx.conn
      .prepare(
        'INSERT INTO integration_activity(id,account_id,integration_id,agent_id,run_id,tool,action_key,action_params_json,result,at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        id,
        accountId,
        integrationId,
        agentId ?? null,
        runId ?? null,
        tool ?? null,
        'integration.activity.' + key,
        JSON.stringify(tool ? { title: tool } : {}),
        result,
        clock.now(),
      );
    tx.conn
      .prepare(
        'DELETE FROM integration_activity WHERE id IN (SELECT id FROM integration_activity WHERE account_id=? ORDER BY at DESC,id DESC LIMIT -1 OFFSET ?)',
      )
      .run(accountId, maximum);
    changed(feed, tx, integrationId);
    return id;
  }
  function list({
    integrationId,
    accountId,
    cursor,
    limit = 5,
  }: KodaInputs['integrations']['listActivity']) {
    const pair = cursorSchema.safeParse(cursor?.split(':')).data;
    if (cursor && !pair) throw new KodaError('rpc.invalid_input');
    const rows = rowSchema.array().parse(
      db.conn
        .prepare(
          `SELECT * FROM integration_activity WHERE integration_id=?
 AND (? IS NULL OR account_id=?) AND (at,id)<(?,?) ORDER BY at DESC,id DESC LIMIT ?`,
        )
        .all(
          integrationId,
          accountId ?? null,
          accountId ?? null,
          pair?.[0] ?? Number.MAX_SAFE_INTEGER,
          pair?.[1] ?? '',
          limit + 1,
        ),
    );
    const last = rows[limit - 1];
    return {
      items: rows.slice(0, limit).map(view),
      nextCursor: rows.length > limit && last ? last.at + ':' + last.id : null,
    };
  }
  async function withActivity<T>(
    input: ActivityInput,
    run: () => Promise<T>,
    succeeded?: (value: T) => boolean,
  ) {
    const action = actions.get(input.integrationId + '.' + input.tool) ?? 'tool_call';
    const id = db.write((tx) => record(tx, input, action, 'pending', input.tool));
    let result: Outcome = 'failure';
    try {
      const value = await run();
      result = succeeded && !succeeded(value) ? 'failure' : 'success';
      return value;
    } finally {
      db.write((tx) => {
        if (
          tx.conn.prepare('UPDATE integration_activity SET result=? WHERE id=?').run(result, id)
            .changes
        )
          changed(feed, tx, input.integrationId);
      });
    }
  }
  return {
    list,
    withActivity,
    prune() {
      const cutoff = clock.now() - 90 * 86400000;
      db.write((tx) => {
        const rows = tx.conn
          .prepare('DELETE FROM integration_activity WHERE at<? RETURNING integration_id')
          .pluck()
          .all(cutoff);
        for (const id of new Set(rows)) changed(feed, tx, z.string().parse(id));
      });
    },
    system: (tx: WriteTx, input: Routing, key: SystemAction, result: Outcome) =>
      record(tx, input, key, result),
  };
}
