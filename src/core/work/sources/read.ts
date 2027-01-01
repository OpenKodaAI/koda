import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { TaskRow } from '../board';
import type { SyncCtx } from './context';
import { fieldHash } from './fields';
import { keepSelf, selfOf } from './self';
import { refParts, type LinkedSource, type SourceDirectory, type UpstreamSelf } from './ports';

/** How the sync reaches a tracker for one account. */

const HOUR = 3_600_000;
const SCHEMA_FAILURES = 20;

export function directoryOf(
  ctx: SyncCtx,
  source: LinkedSource,
  accountId: string,
): SourceDirectory {
  return ctx.directories[source][ctx.accounts.hasApi(accountId) ? 'api' : 'mcp'];
}

/** Throws for an account that is not there or not signed in. */
export function requireAccount(ctx: SyncCtx, source: LinkedSource, accountId: string): void {
  const account = ctx.accounts.get(accountId);
  if (account?.integrationId !== source || account.status !== 'connected')
    throw new KodaError('integrations.not_connected');
}

/** Who the account is there. Asked once, and again after its credential changed. */
export async function selfFor(
  ctx: SyncCtx,
  source: LinkedSource,
  accountId: string,
  signal: AbortSignal,
): Promise<UpstreamSelf> {
  const directory = directoryOf(ctx, source, accountId);
  const known = selfOf(ctx, accountId);
  const credential = ctx.accounts.credential(accountId);
  const site = directory.site?.(accountId);
  if (known?.credential === credential && (site === undefined || site === known.siteId))
    return known;
  const self = await directory.self(accountId, signal);
  // An MCP server does not say who it is. The API will.
  if (self.siteId === '') return self;
  ctx.db.write((tx) => {
    keepSelf(ctx, tx, accountId, self, credential);
    if (known && known.id !== self.id) assignTo(ctx, tx, accountId, known, self);
  });
  return self;
}

/** What waits to be assigned to the account goes to who the account is now. */
function assignTo(
  ctx: SyncCtx,
  tx: WriteTx,
  accountId: string,
  before: UpstreamSelf,
  { id, name }: UpstreamSelf,
): void {
  for (const link of ctx.links.all().filter((one) => one.account_id === accountId))
    for (const row of ctx.outbox.ofLink(link.id))
      if (row.field === 'assignee' && row.value.to === before.id && row.state !== 'sending')
        ctx.outbox.change(tx, row.id, {
          value: { ...row.value, to: id, shown: name },
          value_hash: fieldHash(link.source, 'assignee', id),
        });
}

export const issueIdOf = (task: Pick<TaskRow, 'external_ref'>): string =>
  refParts(task.external_ref ?? '').id;

/** Counts answers nobody can read. `full` when there were too many of them in an hour (§4.5). */
export function schemaGuard({ clock }: Pick<SyncCtx, 'clock'>) {
  const failures = new Map<string, number[]>();
  return {
    failed(linkId: string): boolean {
      const now = clock.now();
      const recent = [...(failures.get(linkId) ?? []), now].filter((at) => now - at < HOUR);
      failures.set(linkId, recent);
      return recent.length >= SCHEMA_FAILURES;
    },
    clear: (linkId: string) => void failures.delete(linkId),
  };
}

const siteKey = (linkId: string) => `task-sync.site:${linkId}`;
/** The site a link was made for. Its account can get a credential for another one. */
export const siteOf = ({ meta }: Pick<SyncCtx, 'meta'>, linkId: string): string | undefined => {
  const stored = meta.get(siteKey(linkId));
  return typeof stored === 'string' ? stored : undefined;
};
export const keepSite = (
  { meta }: Pick<SyncCtx, 'meta'>,
  tx: WriteTx,
  linkId: string,
  site: string | null,
): void => meta.set(tx, siteKey(linkId), site);

const mapKey = (linkId: string) => `task-sync.map:${linkId}`;
/** Whether the state map was made from what an MCP server told, and the API was not asked yet. */
export const hasOldMap = ({ meta }: Pick<SyncCtx, 'meta'>, linkId: string): boolean =>
  meta.get(mapKey(linkId)) === true;
export const markOldMap = (
  { meta }: Pick<SyncCtx, 'meta'>,
  tx: WriteTx,
  linkId: string,
  old: boolean,
): void => meta.set(tx, mapKey(linkId), old || null);
