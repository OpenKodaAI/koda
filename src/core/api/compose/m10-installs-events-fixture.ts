import { createHmac } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { channelDesktop } from './m7-channels-fixture';
import { freePort } from './m7-events-fixture';
import { gitHubDesktop } from './m7-github-fixture';
import { tokenForm, trigger } from './m7-linear-fixture';
import { sourcesOn } from './m7-task-sources-fixture';
import { optIn, pass, type Pair } from './m10-autonomy-fixture';
import { mirrorPair, replaced } from './m10-mirror-fixture';

/** Two real Cores over one Linear. Its clock is the one of this desktop. */

type Start = Parameters<typeof mirrorPair>[0];
export const STEP = 10_000;

/** "Allow on hosts" of an account, with the question that comes first. */
export async function allowOnHosts({ t }: Pair, id: string, accountId: string): Promise<void> {
  const { integrations } = t.client;
  const account = { id, accountId: accountId as never, allow: true };
  const { value } = await integrations.setAllowOnHosts(account);
  if ('challenge' in value)
    await integrations.setAllowOnHosts({ ...account, challenge: value.challenge });
}

export async function linearPair(start: Start) {
  let h: Pair | undefined;
  const app = await sourcesOn(() =>
    channelDesktop(async () => {
      h = await mirrorPair(start)();
      return h.t;
    }),
  )();
  if (!h) throw new Error('no pair');
  const pair = h;
  const { accountId, api, link, twoWay, t, linear } = app;
  const { automations } = t.client;
  await allowOnHosts(pair, 'linear', accountId);
  return {
    h: pair,
    ...{ accountId, api, link, twoWay, vendors: linear.vendors },
    /** An automation that the person of this desktop makes. */
    async on(name: string, event = 'issue.created') {
      const { value: made } = await automations.create({
        ...{ name, agentId: pair.agentId as never, prompt: 'Handle {{event.title}}' },
        ...{ ...trigger(accountId, event), maxRunsPerHour: 200 },
        destination: { kind: 'none', label: '' },
      } as never);
      return made.id;
    },
    /** Time goes by on both sides, in steps in which a poll is done. */
    async both(ms: number) {
      for (let left = ms; left > 0; left -= STEP) {
        t.clock.advance(STEP);
        await pass(pair, STEP, STEP);
        for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done));
      }
    },
    async host(ms: number) {
      await pass(pair, ms, STEP);
    },
  };
}

/**
 * An organization of Sentry, whose issues have no version. The person signed in through the browser,
 * so the account has only its API credential that can go to a host.
 */
export async function sentryAccount({ h, vendors }: Awaited<ReturnType<typeof linearPair>>) {
  const { t } = h;
  const token = 'sentry-events-only';
  const issues = new Map<string, { id: string; status: string; at: number }>();
  const seen: string[] = [];
  vendors['sentry.io'] = (request: Request) => {
    seen.push(new URL(request.url).pathname);
    if (request.headers.get('authorization') !== `Bearer ${token}`)
      return Promise.resolve(new Response(null, { status: 401 }));
    const headers = { date: new Date(t.clock.now()).toUTCString() };
    const answer = request.url.includes('/issues/')
      ? [...issues.values()].map(({ id, status, at }) => ({
          ...{ id, status, title: `Crash ${id}`, project: { slug: 'web' } },
          ...{ firstSeen: new Date(at).toISOString(), lastSeen: new Date(at).toISOString() },
        }))
      : [{ slug: 'acme' }];
    return Promise.resolve(Response.json(answer, { headers }));
  };
  const accountId = 'acc_01KDVDNA0047C4FEZDQK8YZGSE';
  t.db
    .prepare(
      `insert into integration_accounts (id, integration_id, external_id, name, handle,
         auth_method, connected_at) values (?, 'sentry', 'acme', 'Acme', 'acme', 'oauth-mcp', ?)`,
    )
    .run(accountId, t.clock.now());
  await t.client.integrations.setApiCredential({
    ...{ id: 'sentry', accountId },
    secretFormId: await tokenForm(t, 'integrations.apiCredential', accountId, token),
  } as never);
  await allowOnHosts(h, 'sentry', accountId);
  return {
    ...{ accountId, issues, seen, token },
    async on(name: string, event: string) {
      const { value } = await t.client.automations.create({
        ...{ name, agentId: h.agentId as never, prompt: 'Handle {{event.title}}' },
        trigger: {
          ...{ kind: 'event', source: 'sentry', event, accountId },
          scope: { kind: 'organization', ids: ['acme'] },
        },
        destination: { kind: 'none', label: '' },
      } as never);
      return value.id;
    },
  };
}

/** One repository at a fake GitHub that is open on this desktop only. */
export async function gitHubPair(start: Start) {
  let h: Pair | undefined;
  const app = await gitHubDesktop(
    async () => {
      h = await mirrorPair(start)();
      return h.t;
    },
    (t) => t.client.agents.get({ id: (h as Pair).agentId as never }),
  );
  if (!h) throw new Error('no pair');
  const pair = h;
  const { trigger, accountId, repoId, gitHub, requests, t } = app;
  await allowOnHosts(pair, 'github', accountId);
  return {
    h: pair,
    ...{ accountId, repoId, gitHub, requests },
    /** Another project, opened now. */
    async open(name: string) {
      const folder = join(t.home, name);
      await mkdir(folder);
      return app.open(name, folder);
    },
    /** `ids`: the repositories that it follows. Without one it follows all that are open. */
    async on(event: string, ids: readonly string[] = [repoId]) {
      const { trigger: made } = trigger(event);
      const { value } = await t.client.automations.create({
        ...{ name: event, agentId: pair.agentId, prompt: 'Handle {{event.title}}' },
        trigger: { ...made, scope: { ...made.scope, ids } },
        destination: { kind: 'none', label: '' },
      } as never);
      return value.id;
    },
    host: (ms: number) => pass(pair, ms, STEP),
  };
}

/** A webhook automation with an address on each computer. Here both are in one container. */
export async function webhookPair(
  start: Start,
  options: Parameters<ReturnType<typeof mirrorPair>>[0] = {},
) {
  const h = await mirrorPair(start)(options);
  const { t } = h;
  const [here, there] = [await freePort(), await freePort()];
  await t.client.settings.set({ key: 'automations.webhookPort', value: here });
  const { value } = await t.client.automations.create({
    ...{ name: 'Hook', agentId: h.agentId as never, prompt: 'Read {{event}}' },
    ...{ trigger: { kind: 'webhook' }, maxRunsPerHour: 200 },
    destination: { kind: 'none', label: '' },
  } as never);
  t.dialogs.confirmed = true;
  const { secret } = (await t.client.automations.revealWebhookSecret({ id: value.id })).value;
  /** For each new Core of the host: its listener gets a port that nobody else has. */
  const listen = async () => {
    replaced(h, 'autonomy', 'set', (honest, input) => {
      const asked = input as { webhookBind?: object };
      return honest({ ...asked, webhookBind: { ...asked.webhookBind, port: there } });
    });
    await optIn(h, { webhookBase: 'https://host.example.com' });
  };
  await listen();
  const url = async () => (await t.client.automations.get({ id: value.id })).webhook?.url ?? '';
  /** What a sender outside of Koda posts. */
  async function send(port: number, address: string, delivery: string) {
    const text = JSON.stringify({ delivery });
    const at = String(Math.floor(t.clock.now() / 1_000));
    const v1 = createHmac('sha256', secret).update(`${at}.${text}`).digest('hex');
    // eslint-disable-next-line no-restricted-globals -- the test is the sender outside of Koda
    const answer = await fetch(`http://127.0.0.1:${port.toString()}${new URL(address).pathname}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'koda-signature': `t=${at},v1=${v1}`,
        'koda-delivery': delivery,
      },
      body: text,
    });
    return { status: answer.status, body: (await answer.json().catch(() => null)) as unknown };
  }
  /** An address without an automation answers 404, and later nobody listens there any more. */
  const takes = (port: number, address: string, delivery: string) =>
    send(port, address, delivery).then(
      ({ status }) => status !== 404,
      () => false,
    );
  return { h, id: value.id, url, here, there, listen, send, takes };
}
