import { agentNameKey } from '@koda/contracts/entities/agent';
import { ServiceBlockSchema } from '@koda/contracts/entities/service-card';
import * as z from 'zod';
import type { ContextResources, ContextRun } from '../../context';
import { namedThings } from '../../engine';
import type { IntegrationCataloguePort } from '../../integrations';
import { toIso } from '../../kernel';
import type { ToolsModule } from '../../tools';
import type { Kernel } from './types';

/** No name of an integration or a server is longer. */
const NAME_MAX = 200;
/** So many actions of the person are told at once, the newest. */
const DONE_MAX = 20;

export interface ReferenceDeps {
  catalogue: Pick<IntegrationCataloguePort, 'entries'>;
  tools: Pick<ToolsModule, 'connections'>;
}

/** Something that a message names with `@`: how the agent is told about it. */
interface Thing {
  name: string;
  /** Its tools are the tools of this integration or MCP server. */
  origin?: string;
  tell(tools: readonly string[]): string;
}

const Blocks = z.array(z.looseObject({ type: z.string() }));

/** `gmail__search_threads` belongs to `gmail__`, and `mcp__notes__find` to `mcp__notes__`. */
function prefix(tool: string): string {
  const parts = tool.split('__');
  return parts.slice(0, parts[0] === 'mcp' ? 2 : 1).join('__') + '__';
}

const reach = (tools: readonly string[], none: string) =>
  tools[0] === undefined
    ? none
    : `You can use its ${tools.length} tools: their names start with ${prefix(tools[0])}.`;

/**
 * What the message of a run means besides its words (L19 §5.1.2): the connections, tasks and
 * sources that it names with `@`, and what the person did on the cards since the last run.
 */
export function chatReferences(
  k: Kernel,
  deps: ReferenceDeps,
): Required<Pick<ContextResources, 'references' | 'done'>> {
  const { conn } = k.db;
  const agent = conn.prepare<[string], unknown>(
    "select 1 from agents where name_key = ? and state not in ('archived', 'deleting')",
  );
  const connected = conn
    .prepare<[], string>(
      "select distinct integration_id from integration_accounts where status='connected'",
    )
    .pluck();
  const servers = conn.prepare<[], { id: string; name: string; enabled: number }>(
    "select id,name,enabled from mcp_servers where origin<>'integration'",
  );
  const sources = conn
    .prepare<[string], string>(
      "select id from knowledge_items where agent_id=? and status<>'deleting' order by added_at",
    )
    .pluck();
  const task = conn.prepare<[number], { id: string }>('select id from tasks where key_n=?');

  function integrations(): Thing[] {
    const ready = new Set(connected.all());
    return deps.catalogue.entries().flatMap(({ id, name, mcp, native }) => {
      if (!mcp && !native) return [];
      const none = ready.has(id)
        ? 'You have no access to it. Only the person can give it to you, in Integrations.'
        : 'It is not connected. Only the person can connect it, in Integrations.';
      const tell = (tools: readonly string[]) =>
        `@${name} is the integration ${name}. ${reach(tools, none)}`;
      return [{ name, origin: id, tell }];
    });
  }

  function mcpServers(): Thing[] {
    return servers.all().map(({ id, name, enabled }) => {
      const none = enabled
        ? 'You have no tool of it. Only the person can change that, in Settings.'
        : 'It is off. Only the person can turn it on, in Settings.';
      const tell = (tools: readonly string[]) =>
        `@${name} is the MCP server ${name}. ${reach(tools, none)}`;
      return { name, origin: id, tell };
    });
  }

  /** By its identifier: the title is not the person's, and stays out of the message (R385). */
  function knowledge(agentId: string): Thing[] {
    return sources.all(agentId).map((id) => ({
      name: id,
      tell: () =>
        `@${id} is a source of your knowledge. Search it with knowledge_search and item_ids ["${id}"].`,
    }));
  }

  function taskOf(key: string): Thing | undefined {
    const n = /^koda-(\d{1,9})$/.exec(key)?.[1];
    const found = n === undefined ? undefined : task.get(Number(n));
    const name = key.toUpperCase();
    return (
      found && { name, tell: () => `@${name} is the task ${found.id}. Read it with task_get.` }
    );
  }

  /** The first of the things that have a name keeps it. */
  function directory(agentId: string): (key: string) => Thing | undefined {
    const byName = new Map<string, Thing>();
    for (const thing of [...integrations(), ...mcpServers(), ...knowledge(agentId)]) {
      const key = agentNameKey(thing.name);
      if (!byName.has(key)) byName.set(key, thing);
    }
    const tasks = new Map<string, Thing | undefined>();
    return (key) => {
      const known = byName.get(key);
      if (known) return known;
      if (!tasks.has(key)) tasks.set(key, taskOf(key));
      return tasks.get(key);
    };
  }

  function references(run: ContextRun, text: string): string | null {
    // Someone outside names nothing of the person's.
    if (run.instructionSource === 'external' || !text.includes('@')) return null;
    const isAgent = (key: string) => agent.get(key) !== undefined;
    const things = namedThings(text, isAgent, directory(run.agentId), NAME_MAX);
    if (things.length === 0) return null;
    const origins = things.flatMap(({ origin }) => origin ?? []);
    const tools = origins.length
      ? deps.tools.connections(run, origins)
      : new Map<string, readonly string[]>();
    return things
      .map(({ origin, tell }) => `- ${tell((origin && tools.get(origin)) || [])}`)
      .join('\n');
  }

  const before = conn
    .prepare<[string, string], number | null>(
      `select max(coalesce(started_at, queued_at)) from runs
        where session_id = ? and id <> ? and started_at is not null`,
    )
    .pluck();
  const cards = conn
    .prepare<[string, number], string>(
      `select blocks from messages
        where session_id = ? and author_kind = 'agent' and branch = 'current' and updated_at >= ?
          and instr(blocks, '"done":{') > 0
        order by first_seq`,
    )
    .pluck();

  function done(run: ContextRun): string | null {
    const since = before.get(run.sessionId, run.runId) ?? null;
    if (run.instructionSource === 'external' || since === null) return null;
    const from = toIso(since);
    const lines = cards
      .all(run.sessionId, since)
      .flatMap((raw) => Blocks.safeParse(JSON.parse(raw)).data ?? [])
      .flatMap((block) => ServiceBlockSchema.safeParse(block).data ?? [])
      .flatMap((card) =>
        card.items.flatMap(({ done: act, ref, title }) =>
          act && act.at > from
            ? [{ at: act.at, text: `- ${card.integrationId}: ${act.action} ${ref} "${title}"` }]
            : [],
        ),
      )
      .toSorted((a, b) => a.at.localeCompare(b.at))
      .slice(-DONE_MAX);
    // The titles come from the services.
    return lines.length ? lines.map(({ text }) => text).join('\n') : null;
  }

  return { references, done };
}
