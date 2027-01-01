import { createHmac } from 'node:crypto';
import { expect, onTestFinished, vi } from 'vitest';
import { makeCanary } from '../../../../test/canaries';
import type { OAuthTransport } from '../../provider-net';
import * as testing from '../testing';
import { POLL, type Desktop } from './m4-fixture';
import { hookAddress, type Vendor } from './m7-events-fixture';
import { discordPeer, said, telegramPeer, whatsappPeer } from './m7-bridge-peers-fixture';

/** The whole Core with a bot in one of the three chats. */

export const HOUR = 3_600_000;
export type VendorId = 'telegram' | 'discord' | 'whatsapp';
type Peer =
  | ReturnType<typeof telegramPeer>
  | ReturnType<typeof discordPeer>
  | ReturnType<typeof whatsappPeer>;

export interface PairingRow {
  external_user_id: string;
  is_owner: number;
}

export async function bridgeDesk<P extends Peer>(peer: P, open: () => Promise<Desktop>) {
  const requests: string[] = [];
  const hosts: Record<string, Vendor> = {
    [peer.host]: peer.handle,
    ...(peer.vendor === 'whatsapp' ? { 'lookaside.fbsbx.com': peer.files } : {}),
  };
  const transport: OAuthTransport = {
    checkOAuth: () => Promise.resolve(),
    async send(request, scope) {
      const url = new URL(request.url);
      // What the guarded transport would refuse as well.
      if ('origins' in scope && scope.origins && !scope.origins.includes(url.origin))
        throw new Error('host');
      requests.push(`${request.method} ${url.host}${url.pathname}`);
      const vendor = hosts[url.host];
      return vendor ? vendor(request, url) : new Response(null, { status: 404 });
    },
  };
  const connections = {
    transport,
    ...(peer.vendor === 'discord' ? { sockets: peer.sockets } : {}),
  };
  const { openTestCore, openTestCoreWithRestore } = testing;
  const spies = [
    vi
      .spyOn(testing, 'openTestCore')
      .mockImplementation((config, dir, options) =>
        openTestCore(config, dir, { ...options, connections }),
      ),
    vi
      .spyOn(testing, 'openTestCoreWithRestore')
      .mockImplementation((config, dir, options) =>
        openTestCoreWithRestore(config, dir, { ...options, connections }),
      ),
  ];
  onTestFinished(() => {
    for (const spy of spies) spy.mockRestore();
  });
  const t = await open();
  peer.now = () => t.clock.now();

  const rows = <T>(sql: string, ...args: unknown[]) => t.db.prepare(sql).all(...args) as T[];
  const one = <T>(sql: string, ...args: unknown[]) => rows<T>(sql, ...args)[0];
  /** Time goes on by itself, a little, until `check` holds. */
  const until = (check: () => unknown, step = 0) =>
    expect
      .poll(() => {
        t.clock.advance(step);
        return check();
      }, POLL)
      .toBeTruthy();
  /** Everything that follows from what happened, without time. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 60; i += 1) {
      t.clock.advance(0);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  async function connect(mode: object = { kind: 'new' }): Promise<string> {
    const { integrations, secrets } = t.client;
    const { value: form } = await secrets.createForm({
      purposeKey: 'integrations.connect',
      target: { kind: 'integration-connect', id: peer.vendor },
      fields: Object.keys(peer.fields).map((name) => ({
        name,
        label: name,
        kind: 'secret' as const,
        required: true,
        secretKind: 'api-key' as const,
      })),
    });
    const { requestId } = form;
    await secrets.submitRequested({ requestId, values: { ...peer.fields } });
    const { value: flow } = await integrations.startConnect({
      id: peer.vendor,
      method: 'token',
      mode: mode as { kind: 'new' },
      input: { secretFormId: requestId },
    });
    for await (const frame of await integrations.connectFlow(flow)) {
      if (frame.type !== 'items') continue;
      for (const event of frame.items) {
        if (event.state === 'needs-name')
          await integrations.nameAccount({ ...flow, name: 'Bot', handle: '@koda' });
        if (event.state === 'failed') throw new Error(event.error.code);
        if (event.state === 'completed') return event.accountId;
      }
    }
    throw new Error('not connected');
  }
  const accountId = await connect();
  const runs = () =>
    rows<{ id: string; status: string; instruction_source: string; conversation_id: string }>(
      `select r.* from runs r join engine_external_deliveries d on d.run_id = r.id
        where d.thread_key like 'acc_%' order by r.rowid`,
    );
  const dropped = () =>
    Object.fromEntries(
      rows<{ reason: string; count: number }>(
        'select reason, sum(dropped_count) as count from bridge_drops group by reason',
      ).map(({ reason, count }) => [reason, count]),
    );
  const desk = {
    t,
    peer,
    accountId: accountId as `acc_${string}`,
    requests,
    hosts,
    rows,
    one,
    until,
    settle,
    connect,
    runs,
    dropped,
    pairings: () => rows<PairingRow>('select * from bridge_pairings order by external_user_id'),
    events: (name: string) =>
      rows<{ payload: string }>('select payload from events where name = ? order by seq', name).map(
        ({ payload }) => JSON.parse(payload) as Record<string, unknown>,
      ),
    inbox: async () => (await t.client.inbox.list({ filter: 'all' })).items,
    said: () => peer.sent.map(said),
    view: () => t.client.bridge.pairings({ accountId: accountId as `acc_${string}` }),
    /** Gives the account to an agent. */
    async bind(agentId: string): Promise<void> {
      await t.client.integrations.setAccountAgents({
        id: peer.vendor,
        accountId: accountId as `acc_${string}`,
        agentIds: [agentId as `agt_${string}`],
      });
      await settle();
    },
    async change(agentId: string, patch: object): Promise<void> {
      const id = agentId as `agt_${string}`;
      const { rev } = await t.client.agents.get({ id });
      await t.client.agents.update({ id, rev, patch });
    },
    async code(isOwner: boolean): Promise<string> {
      const { value } = await t.client.bridge.startPairing({
        accountId: accountId as `acc_${string}`,
        isOwner,
      });
      return value.code;
    },
    /** The last run of the bridge ends and its reply is sent. */
    async answered(count: number): Promise<void> {
      await until(
        () =>
          runs().filter(({ status }) => status === 'completed').length >= count &&
          !one("select 1 from bridge_replies where state in ('queued', 'sending')"),
      );
    },
  };
  return desk;
}
export type BridgeDesk<P extends Peer = Peer> = Awaited<ReturnType<typeof bridgeDesk<P>>>;

export const telegram = () => telegramPeer(`123456:${makeCanary()}`);
export const discord = () => discordPeer(makeCanary());
export const whatsapp = () => whatsappPeer(makeCanary(), makeCanary());

interface Arrival {
  chat?: string;
  id?: string;
  message?: object;
}

/** WhatsApp only pushes: its address, the secret of the app and its signed deliveries. */
export async function whatsappHook(d: BridgeDesk<ReturnType<typeof whatsapp>>) {
  const { t, peer, accountId } = d;
  const port = await hookAddress(t);
  const { value } = await t.client.eventSubscriptions.register({
    source: 'whatsapp',
    accountId,
    resource: 'messages',
    registration: 'manual',
  });
  const token = new URL(value.url ?? '').pathname.split('/').at(-1) ?? '';
  const address = `http://127.0.0.1:${String(port)}/events/${token}`;
  let serial = 0;
  async function post(body: string, secret = peer.fields.appSecret): Promise<number> {
    const signature = createHmac('sha256', secret).update(body).digest('hex');
    // eslint-disable-next-line no-restricted-globals -- the test is the vendor outside of Koda
    const answer = await fetch(address, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${signature}`,
      },
      body,
    });
    return answer.status;
  }
  const body = (from: string, text: string, { chat, id, message }: Arrival = {}) =>
    JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '8800',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: peer.fields.phoneNumberId },
                contacts: [{ wa_id: from, profile: { name: `Person ${from}` } }],
                messages: [
                  {
                    from,
                    id: id ?? `wamid.${String((serial += 1))}`,
                    timestamp: String(Math.floor(t.clock.now() / 1_000)),
                    ...(chat ? { group_id: chat } : {}),
                    ...(text ? { text: { body: text } } : {}),
                    ...message,
                  },
                ],
              },
            },
          ],
        },
      ],
    });
  return { token, address, post, body, webhookUrl: value.url ?? '' };
}

/** The same steps for each vendor. */
export async function chatDesk(vendor: VendorId, open: () => Promise<Desktop>) {
  if (vendor === 'whatsapp') {
    const d = await bridgeDesk(whatsapp(), open);
    const hook = await whatsappHook(d);
    return Object.assign(d, {
      hook,
      async write(from: string, text: string, extra: Arrival = {}) {
        expect(await hook.post(hook.body(from, text, extra))).toBeLessThan(203);
        await d.settle();
      },
    });
  }
  const d =
    vendor === 'telegram' ? await bridgeDesk(telegram(), open) : await bridgeDesk(discord(), open);
  return Object.assign(d, {
    hook: undefined,
    async write(from: string, text: string, extra: Arrival = {}) {
      d.peer.write(from, text, { ...(extra.chat ? { chat: extra.chat } : {}), ...extra.message });
      await d.settle();
    },
  });
}
export type ChatDesk = Awaited<ReturnType<typeof chatDesk>>;

/** The person pairs with a code of the desktop. */
type Pairs = Pick<BridgeDesk, 'code' | 'pairings' | 'until'> & Pick<ChatDesk, 'write'>;
export async function pair(d: Pairs, from: string, isOwner = true): Promise<void> {
  await d.write(from, `/pair ${await d.code(isOwner)}`);
  await d.until(() => d.pairings().some((row) => row.external_user_id === from));
}

/** The last request to the model: the sender's words, the untrusted text beside them, and all of it. */
export async function lastRequest({ t }: Pick<BridgeDesk, 't'>) {
  const call = (await t.calls()).at(-1) as unknown as {
    prompt: { role: string; content: string | { type: string; text?: string }[] }[];
  };
  const last = call.prompt.filter(({ role }) => role === 'user').at(-1)?.content ?? [];
  const texts = typeof last === 'string' ? [last] : last.map(({ text }) => text ?? '');
  const open = /<untrusted_content[^>]*>([\s\S]*?)<\/untrusted_content/g;
  const beside = texts.slice(1).join('\n');
  return {
    words: texts[0] ?? '',
    data: [...beside.matchAll(open)].map(([, text]) => text).join('\n'),
    all: JSON.stringify(call),
  };
}
