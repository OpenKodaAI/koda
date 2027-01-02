import * as z from 'zod';
import type { IntegrationEntry } from '@koda/contracts/integration-catalogue';
import { KodaError, isKodaError, type Clock } from '../../kernel';
import type { IntegrationAccountDeps as Deps, Preview } from './ports';
import { publicAvatar } from './avatar';
import type { Draft } from './credentials';
import { isMcp } from './destination';
import { type Connection, unavailable } from './flow';
import { probeIdentity } from './postgres';
import { load, type Account } from './views';

export const identitySchema = z.object({
  externalId: z.string().min(1).max(2048),
  name: z.string().min(1).max(256),
  handle: z.string().max(512),
  avatarUrl: z.string().max(8192).optional(),
  expiresAt: z.int().nonnegative().optional(),
  roleCanWrite: z.boolean().nullable().optional(),
  scopes: z.array(z.string().max(512)).optional(),
});
export type Identity = z.infer<typeof identitySchema>;

/**
 * An MCP server is asked several questions, and the server of a vendor that sleeps takes its time
 * for the first. An API is asked one.
 */
export const answerWithin = (entry: IntegrationEntry, method: Draft['method']) =>
  entry.kind === 'remote-mcp' && isMcp(entry, method) ? 60_000 : 15_000;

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

/** The vendor's own record of who this is: an account that Koda could ask has another ID than its own. */
export const unverified = (row: Pick<Account, 'id' | 'external_id'>) => row.external_id === row.id;

async function look(d: Deps, draft: Draft, flow: Connection) {
  const { ctx, entry, method } = draft;
  let preview: Preview | undefined;
  try {
    const found = await bounded(
      d.clock,
      flow.signal,
      answerWithin(entry, method),
      async (signal) => {
        if (!isMcp(entry, method)) return probeIdentity(d, { ...ctx, signal });
        const stage = await d.mcp.stage({ ...ctx, signal }, draft.target.resource, {
          ...flow.caller,
          signal,
        });
        if (signal.aborted) {
          await stage.close();
          throw unavailable();
        }
        preview = stage;
        return stage.identity;
      },
    );
    const identity =
      found &&
      identitySchema.parse({ ...found, avatarUrl: publicAvatar(entry.id, found.avatarUrl) });
    if (!identity && entry.identity !== 'ask') throw unavailable();
    if (d.secrets.redactor.redact(JSON.stringify({ identity, tools: preview?.tools })).hits)
      throw unavailable();
    return { identity, preview };
  } catch (error) {
    await preview?.close();
    throw error;
  }
}
/** What speaks against the grant itself. Everything else can be asked again later. */
const refusals = [
  'integrations.account_expired',
  'integrations.account_mismatch',
  'mcp.auth_required',
];
function keeps(error: unknown, flow: Connection, previous: Account | undefined) {
  if (flow.signal.aborted || previous?.status === 'connected') return false;
  return !isKodaError(error) || !refusals.includes(error.code);
}
/**
 * Who the new account belongs to. After a sign-in the access is there, and a vendor that does not
 * answer the next question is no reason to throw it away: the account is then kept unchecked, and
 * a check completes it (L16 §5.8).
 */
export async function identify(
  d: Deps,
  draft: Draft,
  flow: Connection,
  granted: boolean,
): Promise<{ identity: Identity; preview?: Preview | undefined; problem?: string | undefined }> {
  const { ctx, entry, mode } = draft;
  const previous = mode.kind === 'reconnect' ? load(d.db, mode.accountId, entry.id) : undefined;
  if (granted) flow.granted(previous ?? { name: entry.name, handle: '' });
  flow.emit({ state: 'probing-identity' });
  let preview: Preview | undefined;
  let problem: string | undefined;
  try {
    const found = await look(d, draft, flow);
    if (found.identity) return { identity: found.identity, preview: found.preview };
    preview = found.preview;
  } catch (error) {
    if (!granted || !keeps(error, flow, previous)) throw error;
    problem = isKodaError(error) ? error.code : 'integrations.method_unavailable';
    if (previous) {
      const { external_id: externalId, name, handle } = previous;
      return { identity: { externalId, name, handle }, problem };
    }
    if (entry.identity !== 'ask')
      return { identity: { externalId: ctx.accountId, name: entry.name, handle: '' }, problem };
  }
  try {
    const named = await flow.ask(ctx.accountId);
    const identity: Identity = identitySchema.parse({
      ...named,
      externalId: entry.multiAccount ? ctx.accountId : 'local',
    });
    return { identity, preview, problem };
  } catch (error) {
    await preview?.close();
    throw error;
  }
}
