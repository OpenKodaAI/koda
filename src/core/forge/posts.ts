import type { ReviewCommentView } from '@koda/contracts/entities/forge';
import type { Client } from './client';
import { fail, row, rows, type Row } from './protocol';
import { timeline } from './reviews';

type Found = Pick<ReviewCommentView, 'at' | 'body'>;

/**
 * Publishes a text once (L20 §5.8, R4070). When the answer of an earlier identical request was
 * lost, looks for its text among the account's own entries since then instead of sending it again.
 */
export async function postOnce<T extends Found, R = T>(
  c: Client,
  path: string,
  body: unknown,
  own: () => Promise<readonly T[]>,
  publish: (response: Row) => R,
): Promise<T | R> {
  let found: T | undefined;
  const repeated = await c.receipts.settle(
    { path, method: 'POST', body },
    async (first) => {
      const matches = (await own()).filter((item) => first.includes(item.at));
      found = matches[0];
      if (matches.length > 1) return 'unclear';
      return found ? 'done' : 'absent';
    },
    'event',
  );
  if (!repeated || !found) return publish(row(await c.write(path, body)));
  c.receipts.confirm(path, 'POST', body);
  return found;
}
/** The account's own entries on a pull that satisfy `same`. */
export async function ownNotes(c: Client, n: number, same: (r: ReviewCommentView) => boolean) {
  const { items } = await timeline(c, n);
  return items.filter((r) => r.author.name === c.t.handle && same(r));
}
/** Approves or requests changes where the provider keeps one decision for each account. */
export async function decide(c: Client, path: string, v: Row, approve: boolean, sha: string) {
  const write = {
    path: path + (approve ? '/approve' : '/request-changes'),
    method: 'POST',
    body: c.gl ? { sha } : undefined,
  };
  let value: Row | undefined;
  await c.receipts.settle(
    write,
    async () => {
      const current = c.gl ? row(await c.get(path + '/approvals')) : participant(c, v);
      if (!current || !decided(c, current, approve)) return 'absent';
      value = current;
      return 'done';
    },
    'set',
  );
  value ??= row(await c.write(write.path, write.body));
  if (!decided(c, value, approve)) fail('forge.action_unsupported');
}
export function participant(c: Client, v: Row) {
  return rows(v.participants ?? []).find(
    (r) =>
      row(r.user).nickname === c.t.handle ||
      (c.t.userId !== undefined && row(r.user).uuid === c.t.userId),
  );
}
export function decided(c: Client, v: Row, approve: boolean) {
  if (c.gl) return rows(v.approved_by ?? []).some((u) => row(u.user).username === c.t.handle);
  return approve ? v.approved === true : v.state === 'changes_requested';
}
