import { isKodaError } from '../../kernel';
import { isClosed, statesInOrder, type TaskRow } from '../board';
import { linkChanged, setLinkState, type SyncCtx } from './context';
import { agreedOf } from './fields';
import { createImported } from './import';
import type { LinkRow } from './links';
import { completeStateMap } from './mapping';
import { markGone, mergeIssue } from './merge';
import type { Note, NoteStore } from './notes';
import {
  isKeyRef,
  refParts,
  type LinkedSource,
  type UpstreamIssue,
  type UpstreamScope,
} from './ports';
import {
  directoryOf,
  hasOldMap,
  issueIdOf,
  markOldMap,
  selfFor,
  siteOf,
  type schemaGuard,
} from './read';

/** Reads issues again and applies them: after an event, for a whole link, and on a timer. */

/** The link was paused, so nothing more of it is read or sent. */
export class LinkPaused extends Error {}

/** It was asked for by the id of the task. Another site can have the same id for another issue. */
const isSame = ({ external_ref: ref }: TaskRow, issue: UpstreamIssue) =>
  issue.ref === ref || isKeyRef(ref ?? '') || isKeyRef(issue.ref);

export interface InboundDeps {
  ctx: SyncCtx;
  notes: NoteStore;
  schema: ReturnType<typeof schemaGuard>;
}

export function createInbound({ ctx, notes, schema }: InboundDeps) {
  function pause(link: LinkRow, reason: 'scope_missing' | 'schema'): never {
    ctx.db.write((tx) => {
      const now = ctx.links.get(link.id);
      if (now?.state === 'active') setLinkState(ctx, tx, now, 'paused', reason);
    });
    throw new LinkPaused();
  }

  function complete({ id, source }: LinkRow, { states }: UpstreamScope): void {
    if (!hasOldMap(ctx, id)) return;
    ctx.db.write((tx) => {
      const now = ctx.links.get(id);
      markOldMap(ctx, tx, id, false);
      if (!now) return;
      const map = completeStateMap(source, now.state_map, states, statesInOrder(tx));
      ctx.links.change(tx, id, { state_map: JSON.stringify(map), updated_at: ctx.clock.now() });
      linkChanged(ctx, tx, now);
    });
  }

  /**
   * Reads one issue. Null when it is gone, undefined when that is not known.
   * A refusal says that the team or project is closed to this account.
   */
  async function readIssue(
    source: LinkedSource,
    accountId: string,
    id: string,
    { link, scopeId }: { link: LinkRow | null; scopeId: string | undefined },
    signal: AbortSignal,
  ): Promise<UpstreamIssue | null | undefined> {
    const directory = directoryOf(ctx, source, accountId);
    try {
      const issue = await directory.read(accountId, id, signal);
      // A missing issue can also be a team that this account no longer sees.
      if (!issue && scopeId !== undefined && !(await directory.scope(accountId, scopeId, signal)))
        return link ? pause(link, 'scope_missing') : undefined;
      return issue;
    } catch (error) {
      if (!isKodaError(error)) throw error;
      if (error.code === 'integrations.scope_missing' && link) return pause(link, 'scope_missing');
      // A tool says only in words that there is no such issue. The others are still worth reading.
      if (error.code === 'mcp.tool_error') return undefined;
      if (error.code !== 'tasks.external_unparseable') throw error;
      if (link && schema.failed(link.id)) return pause(link, 'schema');
      return undefined;
    }
  }

  function applyTo(task: TaskRow, issue: UpstreamIssue | null, link: LinkRow | null): void {
    ctx.db.write((tx) => {
      const now = ctx.board.reads.find(task.id);
      if (now?.external_ref !== task.external_ref || !now) return;
      if (issue === null) {
        // Nobody told when, and the issue can come back as it was (R4705).
        if (!isClosed(now.status)) markGone(ctx, tx, now, now.external_updated_at ?? 0);
      } else mergeIssue(ctx, tx, { link, task: now, issue });
    });
  }

  const linkOf = (task: TaskRow) =>
    task.external_link_id === null ? undefined : ctx.links.get(task.external_link_id);

  async function refresh(
    task: TaskRow,
    source: LinkedSource,
    accountId: string,
    signal: AbortSignal,
  ) {
    const link = linkOf(task) ?? null;
    if (link && link.state !== 'active') return;
    // The credential is for another site now, where the same numbers are other issues.
    const site = directoryOf(ctx, source, accountId).site?.(accountId);
    if (site !== undefined && site !== refParts(task.external_ref ?? '').siteId) return;
    const scopeId = link?.scope_id ?? agreedOf(task.external_hashes).scope;
    const issue = await readIssue(source, accountId, issueIdOf(task), { link, scopeId }, signal);
    if (issue === undefined || (issue && !isSame(task, issue))) return;
    applyTo(task, issue, link);
  }

  const importable = (link: LinkRow | undefined, created: number | null): link is LinkRow =>
    link?.state === 'active' &&
    link.import_mode === 'auto' &&
    (created === null || created >= link.created_at);

  return {
    readIssue,
    refresh,
    /** What an event was about. Answers whether it became a new task. */
    async changed(source: LinkedSource, accountId: string, note: Note, signal: AbortSignal) {
      const { siteId } = await selfFor(ctx, source, accountId, signal);
      const task = ctx.board.reads.imported(source, `${source}:${siteId}:${note.id}`);
      const link = ctx.links.inScope(source, accountId, note.scope);
      const forget = () => ctx.db.write((tx) => notes.done(tx, accountId, note));
      // A task that came over MCP is known by its key until the API was asked for it once.
      const byKey = ctx.board.reads.external
        .ofAccount(accountId)
        .some(({ external_ref: ref }) => isKeyRef(ref ?? ''));
      if (task) {
        // Two accounts can see one issue. It is followed by the one that brought it.
        if (task.external_account_id === accountId) await refresh(task, source, accountId, signal);
        forget();
        return false;
      }
      const wants = importable(link, note.created);
      if (!wants && !byKey) {
        forget();
        return false;
      }
      const issue = await readIssue(
        source,
        accountId,
        note.id,
        { link: link?.state === 'active' ? link : null, scopeId: undefined },
        signal,
      );
      const found = issue && ctx.board.reads.external.of(source, accountId, issue);
      if (found) {
        if (found.external_account_id === accountId)
          await refresh(found, source, accountId, signal);
        forget();
        return false;
      }
      const wanted =
        wants &&
        issue &&
        !issue.gone &&
        issue.scopeId === link.scope_id &&
        issue.createdAt >= link.created_at &&
        (await directoryOf(ctx, source, accountId).matches(accountId, issue, link.filter, signal));
      if (!wanted) {
        forget();
        return false;
      }
      return ctx.db.write((tx) => {
        notes.done(tx, accountId, note);
        const now = ctx.links.get(link.id);
        if (!importable(now, issue.createdAt)) return false;
        if (ctx.board.reads.external.of(source, accountId, issue)) return false;
        createImported(ctx, tx, { source, accountId, link: now, issue });
        return true;
      });
    },
    /** Checks that the team or project is still there. */
    async checkScope(link: LinkRow, signal: AbortSignal): Promise<void> {
      const { source, account_id: accountId } = link;
      const directory = directoryOf(ctx, source, accountId);
      const site = directory.site?.(accountId);
      const made = siteOf(ctx, link.id);
      if (made !== undefined && site !== undefined && site !== made)
        return pause(link, 'scope_missing');
      try {
        const scope = await directory.scope(accountId, link.scope_id, signal);
        if (scope) return complete(link, scope);
      } catch (error) {
        if (!isKodaError(error) || error.code !== 'integrations.scope_missing') throw error;
      }
      pause(link, 'scope_missing');
    },
  };
}
export type Inbound = ReturnType<typeof createInbound>;
