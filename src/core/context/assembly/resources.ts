import type { KnowledgeQuery } from '../../knowledge';

import type { Attachments } from '../../uploads';
import type { ContextRun, MessagesRead, EnvironmentFacts, Envelope } from '../ports';
import type { FrozenSystem } from './frozen';
import { o200kCount } from '../tokens/tokenizer';

interface MemoryLine {
  kind: string;
  title: string;
  content: string;
}
interface SkillLine {
  name: string;
  description: string;
  instructions: string;
}
export interface ContextResources {
  groupContext?(runId: string): string | null;
  memory?: {
    tools(runId: string): readonly string[];
    context(input: { runId: string; query: string; signal?: AbortSignal }): Promise<{
      pins: MemoryLine[];
      recall: MemoryLine[];
      dropped: { count: number; tokens: number };
    }>;
  };
  knowledge?: {
    available(runId: string): boolean;
    retrieve(input: KnowledgeQuery): Promise<{ ref: string; text: string }[]>;
  };
  skills?: {
    discover(
      agentId: string,
      window: number,
      count: (text: string) => number,
      audience: { external: boolean },
    ): { skills: SkillLine[]; deferred: SkillLine[]; search: boolean };
  };
  toolImage?(info: {
    stepId: string;
    runId: string;
    sessionId: string;
    modelId: string;
    signal?: AbortSignal;
  }): Promise<{ image: Uint8Array; mediaType: string; width: number; height: number } | undefined>;
  attachments?: Pick<Attachments, 'list' | 'parts'> & { expose(sessionId: string): void };
  projectInstructions?(run: ContextRun): EnvironmentFacts['projectInstructions'];
  instructions?(run: ContextRun): readonly { source: string; text: string; mcp: boolean }[];
  subagents?(run: ContextRun): string;
  /** What the message names with `@` besides agents (L19 §5.1.2), a line each. */
  references?(run: ContextRun, text: string): string | null;
  /** What the person did on the cards of services since the last run (L16 §5.14), a line each. */
  done?(run: ContextRun): string | null;
}
export async function resourcesFor(
  r: ContextResources | undefined,
  run: ContextRun,
  messages: MessagesRead,
  limit: number,
  envelope: Envelope,
  signal?: AbortSignal,
) {
  const external = run.instructionSource === 'external';
  const { agentId, runId } = run;
  const query = run.inputMessageId ? (messages.text(run.inputMessageId) ?? '') : '';
  const memoryTools = r?.memory?.tools(runId);
  const knowledge = r?.knowledge?.available(runId) ?? false;
  const opts = signal ? { signal } : {};
  const memory = await r?.memory?.context({ runId, query, ...opts });
  const hit =
    knowledge && query
      ? await r?.knowledge?.retrieve({
          agentId,
          runId,
          query,
          limit: 6,
          mode: 'auto',
          external,
          ...opts,
        })
      : [];
  const format = (m: { kind: string; title: string; content: string }) =>
    '- [' + m.kind + '] ' + m.title + ': ' + m.content;
  const extra: FrozenSystem[] = [];
  const integration = r
    ?.instructions?.(run)
    .map((i) => (i.mcp ? envelope.wrap(i.source, i.text) : i.text))
    .join('\n\n');
  if (integration)
    extra.push({ section: 7, category: 'instructions', item: 'integrations', text: integration });
  const skills = r?.skills?.discover(agentId, limit, o200kCount, { external });
  if (skills?.skills.length)
    extra.push({
      section: 8,
      category: 'skills',
      item: 'skills',
      text: skills.skills.map((s) => s.name + ': ' + s.description).join('\n'),
    });
  const agents = external ? undefined : r?.subagents?.(run);
  if (agents) extra.push({ section: 9, category: 'subagents', item: 'agents', text: agents });
  const deferred = [...(skills?.skills ?? []), ...(skills?.deferred ?? [])];
  return {
    knowledge,
    // Before the tools of the run are listed, because a name loads the tools of its connection.
    references: r?.references?.(run, query) ?? undefined,
    done: r?.done?.(run) ?? undefined,
    memoryTools,
    extra,
    skills,
    dropped: memory?.dropped,
    deferred: {
      id: 'skills' as const,
      count: deferred.length,
      tokens: deferred.reduce((n, s) => n + o200kCount(s.instructions), 0),
    },
    pins: memory?.pins.map(format).join('\n') ?? '',
    recall: memory?.recall.map(format).join('\n') ?? '',
    snippets: hit?.map((h) => '[' + h.ref + '] ' + h.text).join('\n\n') ?? '',
  };
}
