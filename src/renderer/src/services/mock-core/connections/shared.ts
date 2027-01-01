import type { connectionMeta } from '@koda/contracts/connection-meta';
import type { InputOf, OutputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';
import { fail } from '../kernel';

type Path = keyof typeof connectionMeta;
type Reply<P extends Path> =
  OutputOf<P> extends AsyncIterable<infer Frame> ? AsyncIterable<Frame> : OutputOf<P>;
export type Handlers = {
  [P in keyof typeof connectionMeta]?: (
    input: InputOf<P>,
    ctx: MockContext,
  ) => Reply<P> | Promise<Reply<P>>;
};

export function page<T>(rows: T[], cursor?: string, limit = 50) {
  const offset = cursor === undefined ? 0 : Number(cursor);
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > rows.length ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    fail('rpc.invalid_input');
  const items = rows.slice(offset, offset + limit);
  return { items, nextCursor: offset + limit < rows.length ? String(offset + limit) : null };
}

export function privateForm(
  ctx: MockContext,
  requestId: string,
  kind: 'integration-connect' | 'mcp' | 'provider-credential',
  id?: string,
  purpose?: string,
) {
  if (!requestId) fail('secure_form.not_found');
  if (ctx.state.vault.state !== 'unlocked') fail('vault.locked');
  const row = ctx.state.providers.forms.get(requestId);
  if (
    !row ||
    row.clientId !== ctx.clientId ||
    row.kind !== kind ||
    row.targetId !== id ||
    (purpose && row.purpose !== purpose)
  )
    fail('secure_form.not_found');
  if (ctx.kernel.now() >= row.expiresAt) fail('secure_form.expired');
  if (row.claimed || row.state === 'cancelled') fail('secure_form.answered');
  if (row.state !== 'submitted') fail('secure_form.not_found');
  return row;
}

export const ok = { ok: true } as const;
export const ttl = 10 * 60_000;
