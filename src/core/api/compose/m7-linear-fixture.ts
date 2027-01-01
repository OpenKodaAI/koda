import { createHmac } from 'node:crypto';
import { makeCanary } from '../../../../test/canaries';
import type { Desktop } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { eventDesk, hookAddress, MINUTE, vendorDesktop } from './m7-events-fixture';
import { linearVendor } from './m7-linear-vendor-fixture';

/** Linear with its API and its MCP server, and the webhook it would send. */

/** A form of the UI with one secret in it, for an app to connect or an account that exists. */
export async function tokenForm(t: Desktop, purposeKey: string, id: string, value: string) {
  const { secrets } = t.client;
  const {
    value: { requestId },
  } = await secrets.createForm({
    purposeKey,
    target: { kind: 'integration-connect', id },
    fields: [
      { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'api-key' },
    ],
  });
  await secrets.submitRequested({ requestId, value });
  return requestId;
}

export async function linearDesktop(desktop: () => Promise<Desktop>, { credential = true } = {}) {
  const linear = linearVendor();
  const { t, requests } = await vendorDesktop(desktop, linear.vendors);
  linear.state.now = () => t.clock.now();
  const id = 'linear';
  /** Connects the account. With an id, the same account again. */
  async function connect(existing?: string): Promise<string> {
    const { client } = t;
    const secretFormId = await tokenForm(t, 'integrations.connect', id, linear.state.mcpToken);
    const { value: flow } = await client.integrations.startConnect({
      id,
      method: 'token',
      mode: existing ? { kind: 'reconnect', accountId: existing } : { kind: 'new' },
      input: { secretFormId },
    });
    for await (const frame of await client.integrations.connectFlow(flow)) {
      if (frame.type !== 'items') continue;
      for (const event of frame.items) {
        if (event.state === 'needs-name')
          await client.integrations.nameAccount({ ...flow, name: 'Studio', handle: 'studio' });
        if (event.state === 'failed') throw new Error(event.error.code);
        if (event.state === 'completed') return event.accountId;
      }
    }
    throw new Error('not connected');
  }
  const accountId = await connect();
  const account = { id, accountId };
  const addCredential = async (value = linear.state.apiToken) =>
    t.client.integrations.setApiCredential({
      ...account,
      secretFormId: await tokenForm(t, 'integrations.apiCredential', accountId, value),
    } as never);
  if (credential) await addCredential();
  return { t, requests, linear, accountId, account, connect, addCredential, ...eventDesk(t) };
}

/** Accepts the tools of the account as they are now. */
export async function acceptTools({ t }: Pick<Awaited<ReturnType<typeof linearDesktop>>, 't'>) {
  const { mcp } = t.client;
  const [server] = t.db.prepare('select id from mcp_servers').pluck().all() as [never];
  const { tools, toolsHash } = await mcp.listTools({ serverId: server });
  await mcp.reviewTools({
    serverId: server,
    toolsHash,
    approve: tools.map(({ name }) => name),
    reject: [],
  });
  return server;
}

/**
 * A webhook that this vendor's preset accepts. Linear has no published signature, so the product
 * does not offer one yet and the row is written here. Everything after it is the real path.
 */
export async function linearWebhook(t: Desktop, accountId: string) {
  const secret = makeCanary();
  const id = 'evs_01KDVDNA0047C4FEZDQK8YZGKW';
  const token = 'k'.repeat(43);
  const port = await hookAddress(t);
  t.db
    .prepare(
      `insert into event_subscriptions (id, source, account_id, resource, token, scheme,
         registration, reachability, created_at)
       values (?, 'linear', ?, 'linear-team:T1', ?, 'linear', 'manual', 'tunnel', ?)`,
    )
    .run(id, accountId, token, t.clock.now());
  await t.client.eventSubscriptions.setSecret({
    id,
    secretFormId: await tokenForm(t, 'eventSubscriptions.setSecret', 'linear', secret),
  });
  const sign = (body: string) => ({
    'content-type': 'application/json',
    'linear-signature': createHmac('sha256', secret).update(body).digest('hex'),
  });
  const body = (value: object) => JSON.stringify({ ...value, webhookTimestamp: t.clock.now() });
  async function post(text: string, headers: Record<string, string>) {
    // eslint-disable-next-line no-restricted-globals -- the test is the sender outside of Koda
    const answer = await fetch(`http://127.0.0.1:${port}/events/${token}`, {
      method: 'POST',
      headers,
      body: text,
    });
    return answer.status;
  }
  let serial = 0;
  /** One signed delivery. */
  const deliver = (value: object, delivery = `d${(serial += 1)}`) => {
    const text = body(value);
    return post(text, { ...sign(text), 'linear-delivery': delivery });
  };
  return { id, token, port, body, sign, post, deliver };
}

/** An agent that may write comments in Linear without a question. */
export async function linearAgent(
  { t, account }: Pick<Awaited<ReturnType<typeof linearDesktop>>, 't' | 'account'>,
  name = 'Rune',
) {
  const { agent } = await t.chat(name);
  const { value } = await t.client.agents.update({
    id: agent.id,
    rev: agent.rev,
    patch: { permissions: { canSendMessages: true, audience: 'anyone', mode: 'auto-edit' } },
  } as never);
  const { integrations } = t.client;
  await acceptTools({ t });
  await integrations.setScopeEnabled({ id: account.id, scopeId: 'comments', enabled: true });
  await integrations.setAgentAccess({
    id: account.id,
    agentId: agent.id,
    access: 'write',
    askFirst: false,
  });
  const linked = (await integrations.get({ id: account.id })).accounts.find(
    (row) => row.id === account.accountId,
  );
  await integrations.setAccountAgents({
    ...account,
    agentIds: [...(linked?.agentIds ?? []), agent.id],
  } as never);
  return value;
}

export const trigger = (accountId: string, event = 'comment.created') => ({
  trigger: {
    kind: 'event' as const,
    source: 'linear',
    event,
    accountId: accountId as never,
    scope: { kind: 'team' as const, ids: ['T1'] },
  },
});
export const bob = { id: 'u2', name: 'Bob' };
export const reply = [
  {
    stream: [
      { toolCall: { name: 'linear__create_comment', args: { issueId: 'i1', body: 'Done' } } },
    ],
  },
  done,
];

export function issue(
  at: (minutes: number) => string,
  status: string,
  minutes: number,
  change?: string,
) {
  return {
    id: 'i1',
    identifier: 'ENG-1',
    url: 'https://linear.app/x/issue/ENG-1',
    title: 'Tides',
    createdAt: at(-600),
    updatedAt: at(minutes),
    state: { name: status },
    assignee: null,
    creator: bob,
    team: { id: 'T1', key: 'ENG' },
    history: {
      nodes: change
        ? [
            {
              id: change,
              createdAt: at(minutes),
              actor: bob,
              fromState: { name: 'Todo' },
              toState: { name: status },
            },
          ]
        : [],
    },
  };
}

export async function watching(desktop: () => Promise<Desktop>, event = 'issue.status_changed') {
  const x = await linearDesktop(desktop);
  const { agent } = await x.t.chat();
  const start = x.t.clock.now();
  const at = (minutes: number) => new Date(start + minutes * MINUTE).toISOString();
  x.linear.state.issues = [issue(at, 'Todo', -600)];
  const id = await x.watch(agent.id, trigger(x.accountId, event));
  await x.pass(2 * MINUTE);
  return { ...x, id, at, agent };
}
/** What Linear posts for a change of an issue. */
export const moved = (value: object, updatedFrom: object) => ({
  action: 'update',
  type: 'Issue',
  data: value,
  updatedFrom,
});
