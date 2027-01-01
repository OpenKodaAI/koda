import { readFile } from 'node:fs/promises';
import * as z from 'zod';
import { o200kCount } from '../../context';
import type { Carried } from '../../host-side/autonomy';
import type { HostHome } from '../../host-side/home';
import { asKodaError } from '../../kernel';
import { openCopy, type createKnowledge, type KnowledgeCopy } from '../../knowledge';
import { hostMemory, type MemoryModule } from '../../memory';
import type { ContextResources } from '../../context';
import type { Blobs } from '../../storage';
import type { ToolCtx, ToolResult } from '../../tools';
import type { Kernel } from './types';

/**
 * What the agent of a run on a host knows (L11 §3.3, L13 §3.3). The desktop has it. While nobody
 * can be asked, a run of an automation has the notes and passages that came with it, and any other
 * run has none.
 */

/** A run begins without it rather than late. */
const BEGIN_MS = 5_000;
const QUERY_MAX = 8_192;
const Notes = z.object({
  items: z.array(z.object({ kind: z.string(), title: z.string(), content: z.string() })),
});
const Passages = z.object({ items: z.array(z.object({ ref: z.string(), text: z.string() })) });
type Knowledge = ReturnType<typeof createKnowledge>;

export function hostReads(
  k: Kernel,
  deps: {
    home: Pick<HostHome, 'begin'>;
    memory: Pick<MemoryModule, 'context' | 'tools'>;
    knowledge: Pick<Knowledge, 'available' | 'begin' | 'search'>;
    blobs: Pick<Blobs, 'pathOf'>;
    carried: Carried;
    raise(runId: string, level: 'exposed' | 'tainted', source: string): void;
  },
) {
  const { memory, knowledge, raise } = deps;
  const logger = k.logger.child({ module: 'host-home' });
  const notes = hostMemory({ estimateTokens: o200kCount });
  const run = k.db.conn.prepare(
    'select agent_id as agentId, instruction_source as source from runs where id = ?',
  );
  const runOf = (runId: string) => run.get(runId) as { agentId: string; source: string };
  /** The index of a run is made once, and goes with the run. */
  const open = new Map<string, Promise<KnowledgeCopy>>();

  /** Of the agent of the automation. What another agent of it knows did not come. */
  async function specOf(runId: string) {
    const { agentId } = runOf(runId);
    const spec = (await deps.carried(runId))?.spec;
    return spec?.agentId === agentId ? { ...spec, agentId } : undefined;
  }
  async function snapshotOf(runId: string) {
    const spec = await specOf(runId);
    return spec && { agentId: spec.agentId, entries: spec.memorySnapshot };
  }
  async function copyFor(runId: string) {
    const spec = await specOf(runId);
    if (!spec?.knowledge) return undefined;
    const { items, atStart } = spec.knowledge;
    const files = items.map(
      ({ blobId }) =>
        () =>
          readFile(deps.blobs.pathOf(blobId)),
    );
    const copy = open.get(runId) ?? openCopy(spec.agentId, files);
    open.set(runId, copy);
    return { copy: await copy, atStart };
  }
  const asked = (runId: string, query: string, limit: number, signal?: AbortSignal) => {
    const { agentId, source } = runOf(runId);
    const external = source === 'external';
    return { agentId, runId, query, limit, external, ...(signal ? { signal } : {}) };
  };

  /** Undefined when the desktop did not say it in time. */
  async function begin<T>(
    runId: string,
    from: 'memory' | 'knowledge',
    query: string,
    schema: z.ZodType<{ items: T[] }>,
    signal: AbortSignal | undefined,
  ): Promise<T[] | undefined> {
    const late = new AbortController();
    const cancel = k.clock.setTimer(BEGIN_MS, () => late.abort());
    try {
      const found = await deps.home.begin(
        runId,
        from,
        query.slice(0, QUERY_MAX),
        signal ? AbortSignal.any([signal, late.signal]) : late.signal,
      );
      const { items } = schema.parse(found.output);
      if (found.untrusted) raise(runId, found.level ?? 'tainted', from);
      return items;
    } catch (error) {
      signal?.throwIfAborted();
      logger.info('a run begins without what the desktop knows', {
        ...{ runId, from, code: asKodaError(error).code },
      });
      return undefined;
    } finally {
      cancel();
    }
  }

  const resources: Pick<Required<ContextResources>, 'memory' | 'knowledge'> = {
    memory: {
      tools: memory.tools,
      async context({ query, ...input }) {
        const { runId, signal } = input;
        // The pinned ones came with the run.
        const base = await memory.context({ ...input, query: '' });
        if (!query.trim() || !memory.tools(runId).includes('memory_search')) return base;
        const recall =
          (await begin(runId, 'memory', query, Notes, signal)) ??
          notes.recall(runOf(runId).agentId, query, await snapshotOf(runId));
        return { ...base, recall };
      },
    },
    knowledge: {
      available: knowledge.available,
      async retrieve({ runId, query, limit, signal }) {
        if (!query.trim()) return [];
        const found = await begin(runId, 'knowledge', query, Passages, signal);
        if (found) return found;
        const here = await copyFor(runId);
        if (!here?.atStart) return [];
        return (await knowledge.begin(asked(runId, query, limit, signal), here.copy)).snippets;
      },
    },
  };

  return {
    resources,
    /** Undefined when nothing came with the run. Then the call fails, and may come again. */
    async search(tool: string, input: unknown, ctx: ToolCtx): Promise<ToolResult | undefined> {
      const { runId, signal } = ctx;
      if (tool === 'memory_search') {
        const copy = await snapshotOf(runId);
        if (!copy) return undefined;
        const { items } = notes.search(copy.agentId, input, copy);
        return {
          output: {
            items: items.map(({ updatedAt, ...item }) => ({ ...item, updated_at: updatedAt })),
          },
        };
      }
      if (tool !== 'knowledge_search') return undefined;
      const here = await copyFor(runId);
      if (!here) return undefined;
      const {
        query,
        limit,
        item_ids: itemIds,
      } = input as {
        query: string;
        limit: number;
        item_ids?: string[];
      };
      const { tainted: _level, ...output } = await knowledge.search(
        { ...asked(runId, query, limit, signal), ...(itemIds ? { itemIds } : {}) },
        here.copy,
      );
      const mark = { source: tool, origin: null, ownerRecorded: true };
      return { output, untrusted: output.snippets.length ? mark : null };
    },
    finishRun(runId: string): void {
      const copy = open.get(runId);
      open.delete(runId);
      void copy?.then(
        ({ close }) => close(),
        () => undefined,
      );
    },
  };
}
export type HostReads = ReturnType<typeof hostReads>;
