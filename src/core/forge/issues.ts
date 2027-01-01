import { IssueSchema } from '@koda/contracts/entities/forge';
import { all, recent } from './pages';
import { noteWindow, openWindow, refreshWindow } from './windows';
import type { Client } from './client';
import { fail, id, num, parse, row, stamp, text, wrap, type Row } from './protocol';
import { saveIssue } from './cache';
import { login } from './reviews';

function hue(color: string) {
  if (!/^#?[a-f\d]{6}$/i.test(color)) fail();
  const rgb = parseInt(color.replace('#', ''), 16);
  function linear(x: number) {
    const v = (x & 255) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }
  const r = linear(rgb >> 16),
    g = linear(rgb >> 8),
    b = linear(rgb);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return (
    ((Math.atan2(
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    ) *
      180) /
      Math.PI +
      360) %
    360
  );
}
async function labels(c: Client, list: Row[]) {
  const colors = new Map<string, string>();
  if (c.gl && list.some((v) => Array.isArray(v.labels) && v.labels.length)) {
    for (const label of await all(c, '/labels')) colors.set(text(label.name), text(label.color));
  }
  return (v: Row) => {
    if (!Array.isArray(v.labels)) return [];
    return v.labels.map((x: unknown) => {
      const name = typeof x === 'string' ? x : text(row(x).name);
      return {
        name,
        hue: typeof x === 'string' ? hue(colors.get(name) ?? fail()) : hue(text(row(x).color)),
      };
    });
  };
}
function issueUrl(c: Client, n: number) {
  return 'https://' + c.t.host + '/' + c.t.path + (c.gl ? '/-' : '') + '/issues/' + n;
}
export async function present(c: Client, list: Row[], n?: number) {
  const getLabels = await labels(c, list);
  const comments = n
    ? (await all(c, '/issues/' + n + (c.gl ? '/notes' : '/comments')))
        .filter((v) => !v.system)
        .slice(-50)
        .map((v) => ({
          id: id(v.id),
          at: stamp(v.created_at),
          body: wrap(v.body),
          author: login(v.author ?? v.user),
        }))
    : [];
  return list
    .filter((v) => !v.pull_request)
    .map((v) => {
      const number = num(v.iid ?? v.number);
      const assigneeAgentId = c.d.assignee?.(c.t.repoId, number);
      const total = c.gh ? v.comments : v.user_notes_count;
      const i = parse(IssueSchema, {
        url: issueUrl(c, number),
        commentCount: total == null ? null : num(total),
        repoId: c.t.repoId,
        source: c.t.provider,
        number,
        title: text(v.title),
        body: wrap(v.description ?? v.body),
        state: v.state === 'opened' ? 'open' : v.state,
        createdAt: stamp(v.created_at),
        author: login(v.author ?? v.user),
        labels: getLabels(v),
        comments,
        ...(assigneeAgentId ? { assigneeAgentId } : {}),
      });
      saveIssue(c, i, stamp(v.updated_at));
      return i;
    });
}
type Listed = 'open' | 'closed' | 'all';
async function read(c: Client, state: Listed, want: number, labels: readonly string[] = []) {
  const order = c.gl ? '&order_by=updated_at&sort=desc' : '&sort=updated&direction=desc';
  // Both providers separate names with a comma, so such a name can only be matched locally.
  const names = labels.filter((name) => !name.includes(','));
  const { items, more } = await recent(
    c,
    '/issues?state=' +
      (c.gl && state === 'open' ? 'opened' : state) +
      order +
      (names.length ? '&labels=' + encodeURIComponent(names.join(',')) : ''),
    (values) => values.filter((v) => !v.pull_request).length >= want,
  );
  return { items: await present(c, items), more };
}
export async function issues(
  c: Client,
  state: Listed = 'all',
  want = 100,
  labels?: readonly string[],
) {
  if (c.bb) return { items: [], more: false };
  const { items, more } = await read(c, state, want, labels);
  if (!labels?.length) noteWindow(c, 'issue', state === 'open', more);
  return { items: items.map(({ comments: _comments, ...item }) => item), more };
}
export async function refreshIssues(c: Client) {
  if (c.bb) return;
  await refreshWindow(c, 'issue', (state) => read(c, state, state === 'all' ? 1 : openWindow));
}
export async function issue(c: Client, n: number) {
  if (c.bb) fail('forge.action_unsupported');
  const v = row(await c.get('/issues/' + n));
  if (num(v.iid ?? v.number) !== n || v.pull_request) fail('forge.not_found');
  const item = (await present(c, [v], n))[0] ?? fail('forge.not_found');
  return {
    item,
    url: issueUrl(c, n),
  };
}
