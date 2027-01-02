import type { ServiceBlockEntity } from '@koda/contracts/entities/service-card';
import { makeCanary } from '../../../../test/canaries';
import { turn, type desktopFixture } from './m4-fixture';
import { ask, done } from './m4-proposal-fixture';
import { tokenAccount } from './m5-grants-fixture';
import { vendorDesktop } from './m7-events-fixture';

const issue = (number: number, title: string) => ({
  number,
  title,
  state: 'open',
  user: { login: 'alice' },
  html_url: `https://github.com/acme/app/issues/${number}`,
});

/** A desktop with one GitHub account, whose agent reads issues and nothing else. */
export async function gitHub(
  desktop: ReturnType<typeof desktopFixture>,
  { write = true, read = true } = {},
) {
  const token = makeCanary();
  const comments: unknown[] = [];
  const state = { status: 201, issues: [issue(1, 'Login fails'), issue(2, 'Dark mode')] };
  const { t } = await vendorDesktop(desktop, {
    async 'api.github.com'(request, url) {
      if (!request.headers.get('authorization')?.endsWith(token))
        return new Response(null, { status: 401 });
      if (url.pathname === '/user')
        return Response.json(
          { id: 7, login: 'bob', name: 'Bob' },
          { headers: { 'x-oauth-scopes': 'repo, workflow' } },
        );
      if (request.method === 'GET' && url.pathname === '/repos/acme/app/issues')
        return Response.json(state.issues);
      const one = /^\/repos\/acme\/app\/issues\/(\d+)\/comments$/.exec(url.pathname);
      if (request.method !== 'POST' || !one) return new Response(null, { status: 404 });
      if (state.status !== 201) return new Response(null, { status: state.status });
      comments.push([Number(one[1]), await request.json()]);
      return Response.json({ id: 5 }, { status: 201 });
    },
  });
  const { agent, conversationId } = await t.chat();
  const accountId = await tokenAccount(t, 'github', token);
  const { integrations } = t.client;
  const account = { id: 'github', accountId };
  if (write)
    await integrations.setScopeEnabled({ id: 'github', scopeId: 'issues:write', enabled: true });
  // The agent can only read. What the person clicks is not asked of the agent's access.
  await integrations.setAgentAccess({
    id: 'github',
    agentId: agent.id,
    access: 'read',
    askFirst: false,
  });
  await integrations.setAccountAgents({ ...account, agentIds: [agent.id] } as never);
  const call = { toolCall: { name: 'github__list_issues', args: { owner: 'acme', repo: 'app' } } };
  if (read) await ask(t, conversationId, [turn([call]), done]);
  const cards = () =>
    (
      t.db
        .prepare(
          `select m.id message, b.key block, b.value card from messages m, json_each(m.blocks) b
            where json_extract(b.value,'$.type')='service' order by m.rowid, b.key`,
        )
        .all() as { message: string; block: number; card: string }[]
    ).map(({ card, ...at }) => ({ ...at, card: JSON.parse(card) as ServiceBlockEntity }));
  const [first] = cards();
  const act = (text?: string, patch: object = {}) => {
    if (!first) throw new Error('no card');
    return integrations.act({
      messageId: first.message,
      block: first.block,
      ref: '1',
      action: 'comment',
      ...(text === undefined ? {} : { text }),
      ...patch,
    } as never);
  };
  return { t, state, comments, agent, conversationId, accountId, call, cards, first, act };
}
