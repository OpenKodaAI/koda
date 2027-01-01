import { probeIdentity, reserveTransport } from './postgres';
import { publicAvatar, cacheAvatar } from './avatar';
import { recordExpiry } from './expiry';
import type { AccountLifetime } from './lifetime';
import { isMcp } from './destination';
import { AccountIdSchema } from '@koda/contracts/entities/integrations';
import * as z from 'zod';
import { McpToolViewSchema } from '@koda/contracts/entities/mcp';
import type { WriteTx } from '../../db';
import { publishEvent } from '../../db';
import { KodaError, type Clock } from '../../kernel';
import type { IntegrationAccountDeps as Deps, Preview } from './ports';
import { load } from './views';
import { type Connection, limit, type Start, unavailable } from './flow';
import { authorize, authorizationTarget } from './oauth';
import { activity } from './activity';
import { prepare, claim, primaryRef, type Draft } from './credentials';

const identitySchema = z.object({
  externalId: z.string().min(1).max(2048),
  name: z.string().min(1).max(256),
  handle: z.string().max(512),
  avatarUrl: z.string().max(8192).optional(),
  expiresAt: z.int().nonnegative().optional(),
  roleCanWrite: z.boolean().nullable().optional(),
  scopes: z.array(z.string().max(512)).optional(),
});
type Identity = z.infer<typeof identitySchema>;
function choose(d: Deps, draft: Draft, identity: Identity) {
  const { mode, entry, target } = draft;
  if (mode.kind === 'reconnect') {
    const row = load(d.db, mode.accountId, entry.id);
    if (
      row.external_id !== identity.externalId ||
      row.base_url !== target.base ||
      row.region !== (draft.ctx.region ?? null)
    )
      throw new KodaError('integrations.account_mismatch');
    return row.id;
  }
  const duplicate = d.db.conn
    .prepare(
      'SELECT id FROM integration_accounts WHERE integration_id=? AND external_id=? AND base_url IS ?',
    )
    .pluck()
    .get(entry.id, identity.externalId, target.base);
  if (duplicate) return AccountIdSchema.parse(duplicate);
  const size = Number(
    d.db.conn
      .prepare('SELECT count(*) FROM integration_accounts WHERE integration_id=?')
      .pluck()
      .get(entry.id),
  );
  if (size >= (entry.multiAccount ? 10 : 1)) throw limit();
  return AccountIdSchema.parse(draft.ctx.accountId);
}
function persist(
  d: Deps,
  tx: WriteTx,
  draft: Draft,
  identity: Identity,
  accountId: z.infer<typeof AccountIdSchema>,
  oauth: boolean,
) {
  const { entry, method, target, ctx } = draft;
  if (choose(d, draft, identity) !== accountId) throw new KodaError('db.conflict');
  const existing = tx.conn.prepare('SELECT 1 FROM integration_accounts WHERE id=?').get(accountId)
    ? load(d.db, accountId, entry.id)
    : undefined;
  if (existing?.grant_id && !oauth) d.auth.detach(tx, accountId);
  const refs = claim(d, tx, draft, accountId);
  const now = d.clock.now();
  tx.conn
    .prepare(
      `INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,base_url,auth_method,secret_ref,granted_scopes,region,is_default,connected_at,checked_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,NOT EXISTS(SELECT 1 FROM integration_accounts WHERE integration_id=?),?,?)
 ON CONFLICT(id) DO UPDATE SET name=excluded.name,handle=excluded.handle,auth_method=excluded.auth_method,
 secret_ref=excluded.secret_ref,granted_scopes=excluded.granted_scopes,status='connected',status_reason=NULL,expires_at=NULL,checked_at=excluded.checked_at`,
    )
    .run(
      accountId,
      entry.id,
      identity.externalId,
      identity.name,
      identity.handle,
      target.base,
      method.type,
      primaryRef(refs),
      identity.scopes?.join(' ') ?? '',
      ctx.region ?? null,
      entry.id,
      now,
      now,
    );
  tx.conn
    .prepare(
      'INSERT INTO integration_connection_details(account_id,method_index,fields_json) VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET method_index=excluded.method_index, fields_json=excluded.fields_json',
    )
    .run(accountId, ctx.methodIndex, JSON.stringify(refs));
  if (!oauth) recordExpiry(d, tx, entry.id, accountId, identity.expiresAt, existing);
  const actor = 'local-desktop';
  const link = { integrationId: entry.id, accountId, actor } as const;
  publishEvent(
    d,
    tx,
    existing ? 'integration.account_reconnected' : 'integration.account_connected',
    actor,
    link,
  );
  activity(d).system(tx, link, 'connected', 'success');
}
export async function bounded<T>(
  clock: Clock,
  signal: AbortSignal,
  ms: number,
  fn: (child: AbortSignal) => Promise<T>,
) {
  signal.throwIfAborted();
  const ctl = new AbortController();
  const child = AbortSignal.any([signal, ctl.signal]);
  const cancel = clock.setTimer(ms, () => ctl.abort());
  let abort = () => {};
  const timeout = new Promise<never>((_, reject) => {
    abort = () => reject(new KodaError('net.timeout'));
    child.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([fn(child), timeout]);
  } finally {
    cancel();
    child.removeEventListener('abort', abort);
  }
}
async function oauth(d: Deps, draft: Draft, flow: Connection) {
  const { method, ctx, input } = draft;

  if (
    method.type === 'device' ||
    method.type === 'oauth-pkce' ||
    method.type === 'oauth-mcp' ||
    method.type === 'byo-oauth'
  ) {
    const result = await authorize(d, authorizationTarget(d, draft, method), method, flow, input);
    ctx.token = result.token;
    return result.flowId;
  }
}
async function probe(
  d: Deps,
  draft: Draft,
  flow: Connection,
  remember: (preview: Preview) => void,
) {
  flow.emit({ state: 'probing-identity' });
  const { ctx, entry, method } = draft;
  const identity = await bounded(d.clock, flow.signal, 15000, async (signal) => {
    if (!isMcp(entry, method)) return probeIdentity(d, { ...ctx, signal });
    const stage = await d.mcp.stage({ ...ctx, signal }, draft.target.resource, {
      ...flow.caller,
      signal,
    });
    if (signal.aborted) {
      await stage.close();
      throw unavailable();
    }
    remember(stage);
    return stage.identity;
  });
  if (identity)
    return identitySchema.parse({
      ...identity,
      avatarUrl: publicAvatar(entry.id, identity.avatarUrl),
    });
  if (entry.identity !== 'ask') throw unavailable();
  const named = await flow.ask(ctx.accountId);
  return identitySchema.parse({
    ...named,
    externalId: entry.multiAccount ? ctx.accountId : 'local',
  });
}
export async function connect(d: Deps, start: Start, flow: Connection, lifetime: AccountLifetime) {
  const draft = await prepare(d, start, flow);
  const flowId = await oauth(d, draft, flow);
  let preview: Preview | undefined;
  const caller = { ...flow.caller, signal: undefined };
  let committed = false;
  try {
    const identity = await probe(d, draft, flow, (stage) => {
      preview = stage;
    });
    const accountId = choose(d, draft, identity);
    const transport = await reserveTransport(d, draft, accountId, identity.roleCanWrite);
    const review = (value: unknown) => {
      const reviewed = McpToolViewSchema.array().parse(value);
      if (d.secrets.redactor.redact(JSON.stringify({ identity, tools: reviewed })).hits)
        throw unavailable();
      return reviewed;
    };
    let tools = review(preview?.tools ?? []);
    const duplicate = draft.mode.kind !== 'reconnect' && accountId !== draft.ctx.accountId;
    const commit = (tx: WriteTx) => {
      flow.signal.throwIfAborted();
      if (lifetime.blocked(accountId)) throw unavailable();
      persist(d, tx, draft, identity, accountId, !!flowId);
      transport?.(tx);
      const final = preview?.commit(tx, accountId);
      if (final) tools = review(final);
      tx.afterCommit(() => {
        committed = true;
        flow.emit({
          state: 'completed',
          accountId,
          notice: duplicate ? { key: 'integrations.account_exists' } : undefined,
          tools: preview ? tools : undefined,
        });
        lifetime.invalidate(accountId);
        const adopted = load(d.db, accountId);
        if (adopted.grant_id) lifetime.markValidated(accountId, adopted.grant_id);
      });
    };
    if (flowId) await d.auth.adopt(flowId, accountId, caller, commit);
    else d.db.write(commit);
    await d.reindex?.(draft.entry.id);
    if (identity.avatarUrl)
      await cacheAvatar(d, accountId, identity.avatarUrl, lifetime.signal(accountId)).catch(
        () => undefined,
      );
  } finally {
    try {
      if (flowId && !committed) await d.auth.discard(flowId, caller);
    } finally {
      await preview?.close();
    }
  }
}
