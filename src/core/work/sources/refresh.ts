import type { SyncCtx } from './context';
import { createImported } from './import';
import type { Inbound } from './inbound';
import type { LinkRow } from './links';
import type { LinkedSource } from './ports';
import { directoryOf } from './read';

/** The pass of links and tasks that no event reaches: over MCP (L17 §5.10.8) or after a gap. */

export const PASS_MS = 15 * 60_000;
const TASKS = 100;
const NEWEST = 50;

export function createRefresh(ctx: SyncCtx, inbound: Inbound) {
  /** The last task of the pass before, so that a link with more than one pass holds gets round. */
  const last = new Map<string, string>();

  async function some(
    key: string,
    source: LinkedSource,
    accountId: string,
    tasks: readonly { id: string }[],
    signal: AbortSignal,
  ): Promise<void> {
    const from = last.get(key) ?? '';
    const sorted = [...tasks].sort((a, b) => (a.id < b.id ? -1 : 1));
    const start = sorted.findIndex(({ id }) => id > from);
    const order = start === -1 ? sorted : [...sorted.slice(start), ...sorted.slice(0, start)];
    for (const { id } of order.slice(0, TASKS)) {
      if (signal.aborted) return;
      const task = ctx.board.reads.find(id);
      if (task) await inbound.refresh(task, source, accountId, signal);
      last.set(key, id);
    }
  }

  /** Imports what was made since the link, for a link that does that and heard no event of it. */
  async function newest(link: LinkRow, signal: AbortSignal): Promise<void> {
    const { source, account_id: accountId } = link;
    if (link.import_mode !== 'auto') return;
    const directory = directoryOf(ctx, source, accountId);
    const query = { text: '', scopeId: link.scope_id, limit: NEWEST };
    for (const found of await directory.find(accountId, query, signal)) {
      if (signal.aborted) return;
      if (ctx.board.reads.external.of(source, accountId, found)) continue;
      const issue = await inbound.readIssue(
        source,
        accountId,
        found.id,
        { link, scopeId: undefined },
        signal,
      );
      if (!issue || issue.gone || issue.createdAt < link.created_at) continue;
      if (!(await directory.matches(accountId, issue, link.filter, signal))) continue;
      ctx.db.write((tx) => {
        const now = ctx.links.get(link.id);
        if (now?.state === 'active' && !ctx.board.reads.external.of(source, accountId, issue))
          createImported(ctx, tx, { source, accountId, link: now, issue });
      });
    }
  }

  return {
    newest,
    async link(link: LinkRow, signal: AbortSignal): Promise<void> {
      const { source, account_id: accountId } = link;
      await inbound.checkScope(link, signal);
      await some(link.id, source, accountId, ctx.board.reads.external.ofLink(link.id), signal);
      await newest(link, signal);
    },
    single: (source: LinkedSource, accountId: string, signal: AbortSignal) =>
      some(
        accountId,
        source,
        accountId,
        ctx.board.reads.external.single(source, accountId),
        signal,
      ),
  };
}
export type Refresh = ReturnType<typeof createRefresh>;
