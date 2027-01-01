import type { Id } from '@koda/contracts/ids';
import type { WorkEvents, WriteTx } from '../../db';
import { mentionItem, type InboxService, type InboxSources, type NewInboxItem } from '../../inbox';
import { mentionFacts } from './m11-mentions';
import type { Kernel } from './types';

/** The inbox items of automations (L25 §5.2, L18 §5.8), written once per stored event. */

interface Row {
  name: string;
  agent: string | null;
  owner_kind: string;
  agent_id: Id<'agt'> | null;
  destination_kind: string;
}

interface RunRow {
  cause: string;
  status: string;
  summary: string | null;
  run_id: Id<'run'> | null;
  output_message_id: string | null;
  error: string | null;
}

/** Pauses that a person has to look at. The others are their own doing (R4114). */
const TOLD: ReadonlySet<string> = new Set(['failures', 'integration', 'secret', 'agent-missing']);

export const troubleKey = (automationId: string) => `automation:${automationId}`;

export function automationInbox(
  k: Pick<Kernel, 'db'>,
  inbox: InboxService,
  events: WorkEvents,
  viewing: NonNullable<InboxSources['viewing']>,
) {
  const mentions = mentionFacts(k.db);
  const text = (sql: string) => {
    const read = k.db.conn.prepare<[string], string>(sql).pluck();
    return (id: string) => read.get(id);
  };
  const names = {
    agentName: text('select name from agents where id = ?'),
    conversationTitle: text('select title from conversations where id = ?'),
    viewing,
  };
  const readRow = (id: string) =>
    k.db.conn
      .prepare<[string], Row>(
        `select t.name, t.owner_kind, t.agent_id, t.destination_kind, a.name as agent
           from automations t left join agents a on a.id = t.agent_id where t.id = ?`,
      )
      .get(id);
  const readRun = (id: string) =>
    k.db.conn
      .prepare<[string], RunRow>(
        `select cause, status, summary, run_id, output_message_id, error
           from automation_runs where id = ?`,
      )
      .get(id);

  function lastError(automationId: string): Pick<NewInboxItem, 'bodyKey'> {
    const code = k.db.conn
      .prepare(
        `select error ->> '$.code' from automation_runs
          where automation_id = ? and status = 'failed' order by ended_at desc, rowid desc limit 1`,
      )
      .pluck()
      .get(automationId) as string | undefined;
    return code === undefined ? {} : { bodyKey: code };
  }

  /** A routine has no page of its own: its item opens the agent. */
  function about(id: string, row: Row): Pick<NewInboxItem, 'href' | 'agentId' | 'automationId'> {
    return {
      href:
        row.owner_kind === 'agent' && row.agent_id !== null
          ? `/agents/${row.agent_id}`
          : `/automations/${id}`,
      ...(row.agent_id === null ? {} : { agentId: row.agent_id }),
      ...(row.owner_kind === 'agent' ? {} : { automationId: id as Id<'aut'> }),
    };
  }

  function link(tx: WriteTx, runId: string, itemId: string): void {
    tx.conn.prepare('update automation_runs set inbox_item_id = ? where id = ?').run(itemId, runId);
  }

  events.consume({
    name: 'automation-inbox',
    events: [
      'automation.created',
      'automation.updated',
      'automation.run_failed',
      'automation.run_finished',
      'automation.paused',
      'automation.listener_failed',
    ],
    handle(event, tx) {
      const at = { eventSeq: event.seq, at: event.at };
      if (event.name === 'automation.listener_failed') {
        inbox.add(
          {
            ...at,
            kind: 'failed',
            titleKey: 'inbox.listener_failed',
            ...(event.payload.port === undefined
              ? {}
              : { titleParams: { port: event.payload.port } }),
            href: '/automations',
            coalesceKey: 'automation-listener',
          },
          tx,
        );
        return;
      }
      const { automationId } = event.payload;
      const row = readRow(automationId);
      if (!row) return;
      if (event.name === 'automation.created' || event.name === 'automation.updated') {
        if (event.payload.author !== 'agent' || row.agent === null) return;
        inbox.add(
          {
            ...at,
            ...about(automationId, row),
            kind: 'notice',
            titleKey: 'inbox.routine_written',
            titleParams: { agent: row.agent, routine: row.name },
            coalesceKey: `routine-written:${automationId}`,
          },
          tx,
        );
        return;
      }
      const titleParams = { automation: row.name };
      if (event.name === 'automation.paused') {
        if (!TOLD.has(event.payload.reason)) return;
        inbox.add(
          {
            ...at,
            ...about(automationId, row),
            kind: 'failed',
            titleKey: 'inbox.automation_paused',
            titleParams,
            // It joins the item of the last failure, and must not take its reason away.
            ...(event.payload.reason === 'failures' ? lastError(automationId) : {}),
            coalesceKey: troubleKey(automationId),
          },
          tx,
        );
        return;
      }
      const { automationRunId } = event.payload;
      const run = readRun(automationRunId);
      if (!run) return;
      const ofRun = run.run_id === null ? {} : { runId: run.run_id };
      if (event.name === 'automation.run_failed') {
        const { id } = inbox.add(
          {
            ...at,
            ...about(automationId, row),
            ...ofRun,
            kind: 'failed',
            titleKey: 'inbox.automation_failed',
            titleParams,
            bodyKey: event.payload.code,
            coalesceKey: troubleKey(automationId),
          },
          tx,
        );
        link(tx, automationRunId, id);
        return;
      }
      // What it posted can call the person, as every message of an agent (R5678).
      const said =
        run.output_message_id === null ? undefined : mentions.inMessage(run.output_message_id);
      const item = said && mentionItem(names, said, run.run_id ?? undefined);
      if (item) inbox.add({ ...item, ...at }, tx);
      // Posted already, or nobody asked for it.
      const quiet =
        run.status !== 'success' ||
        run.cause === 'test' ||
        run.output_message_id !== null ||
        row.destination_kind === 'none';
      if (quiet) return;
      const place = about(automationId, row);
      const { id } = inbox.add(
        {
          ...at,
          ...place,
          ...ofRun,
          kind: 'automation',
          titleKey: 'inbox.automation_result',
          titleParams,
          ...(run.summary ? { bodyText: run.summary } : {}),
          href: row.owner_kind === 'agent' ? place.href : `${place.href}?run=${automationRunId}`,
          coalesceKey: `automation-result:${automationId}`,
        },
        tx,
      );
      link(tx, automationRunId, id);
    },
  });

  return {
    /** The automation works again: what the inbox said about it is over. */
    resolved(automationId: string): void {
      const ids = k.db.conn
        .prepare('select id from inbox_items where coalesce_key = ? and read_at is null')
        .pluck()
        .all(troubleKey(automationId)) as string[];
      if (ids.length > 0) inbox.markRead(ids, true);
    },
  };
}
