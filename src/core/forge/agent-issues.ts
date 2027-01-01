import type { IssueView } from '@koda/contracts/entities/forge';
import type { ForgeAction, ForgeToolResult } from './agent-ports';
import type { Client } from './client';
import { issue, issues, present } from './issues';
import { fail, row } from './protocol';
import { postOnce } from './posts';
import { comment } from './reviews';

function card({ repoId, number }: Pick<IssueView, 'repoId' | 'number'>) {
  return { type: 'issue' as const, repoId, number };
}

async function opened(c: Client, a: Extract<ForgeAction, { kind: 'issue_create' }>) {
  if (c.gl && a.labels.some((l) => l.includes(','))) fail('forge.action_unsupported');
  const body = c.gl
    ? { title: a.title, description: a.body, labels: a.labels.join(',') }
    : { title: a.title, body: a.body, labels: a.labels };
  const v = row(await c.write('/issues', body));
  const item = (await present(c, [v]))[0] ?? fail();
  // GitHub can accept a new issue while silently dropping labels.
  if (
    item.title !== a.title ||
    item.body !== a.body ||
    item.author !== c.t.handle ||
    item.state !== 'open' ||
    !a.labels.every((name) => item.labels.some((label) => label.name === name))
  )
    fail();
  return item;
}

async function closeIssue(c: Client, n: number) {
  const path = '/issues/' + n;
  const body = c.gl ? { state_event: 'close' } : { state: 'closed' };
  const method = c.gl ? 'PUT' : 'PATCH';
  // Closing twice has the same result, and the approved issue is read again before the request.
  await c.receipts.settle({ path, method, body }, () => 'absent', 'set');
  const v = row(await c.write(path, body, method));
  if ((v.iid ?? v.number) !== n || v.state !== 'closed') fail();
  const item = (await present(c, [v]))[0] ?? fail();
  return { output: { number: item.number, state: item.state } };
}

export async function issueAction(c: Client, a: ForgeAction): Promise<ForgeToolResult> {
  switch (a.kind) {
    case 'issue_list': {
      const { items: list, more } = await issues(c, a.state, 100, a.labels);
      const items = list.filter((i) =>
        a.labels.every((name) => i.labels.some((label) => label.name === name)),
      );
      return { output: { items, more }, blocks: items.slice(0, 10).map(card) };
    }
    case 'issue_get': {
      const { item } = await issue(c, a.number);
      return { output: item, blocks: [card(item)] };
    }
    case 'issue_create': {
      const item = await opened(c, a);
      return { output: { number: item.number }, blocks: [card(item)] };
    }
    case 'issue_comment': {
      const own = async () =>
        (await issue(c, a.number)).item.comments
          .filter((r) => r.author === c.t.handle && r.body === a.body)
          .map((r) => ({ at: r.at, body: r.body, author: { name: r.author } }));
      const result = await postOnce<Awaited<ReturnType<typeof own>>[number]>(
        c,
        '/issues/' + a.number + (c.gl ? '/notes' : '/comments'),
        { body: a.body },
        own,
        comment,
      );
      if (result.body !== a.body || result.author.name !== c.t.handle) fail();
      return { output: { accepted: true } };
    }
    case 'issue_close':
      return closeIssue(c, a.number);
    default:
      return fail('forge.action_unsupported');
  }
}
