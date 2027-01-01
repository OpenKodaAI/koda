import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import type { Conversation } from '@koda/contracts/entities/conversation';
import { createMockCore, fixtureId } from '..';
import { dispatch } from '../runtimes/policy';

/** Computer use of a conversation on `mac-mini` in the web demo (L23 §5.11). */

const host = fixtureId('hst', 'mac-mini') as `hst_${string}`;
const blank = { providerConnectionId: null, permissionMode: null } as Conversation;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

async function onHost() {
  const core = createMockCore({ params: new URLSearchParams('live=on') });
  onTestFinished(() => core.dispose());
  const { client } = core;
  // One of Koda's own: a command-line agent has no page and no screen of Koda.
  const { state } = core;
  const agent = state.agents.find(
    ({ id, permissions }) => dispatch(state, id, blank, permissions.mode).runtime === 'native',
  );
  if (!agent) throw new Error('no agent');
  const { value } = await client.conversations.create({
    ...{ kind: 'session', title: 'On the mini', agentIds: [agent.id], hostId: host },
  });
  const conversationId = value.id;
  return {
    core,
    client,
    async play(name: string) {
      const message = { text: `fixture:${name}`, delivery: 'queue' } as const;
      await client.sessions.send({ conversationId, ...message });
      await wait(20_000);
    },
    session: async () => (await client.computer.sessions.list({ conversationId })).items[0],
    ask: async () => (await client.approvals.list({})).items.find((row) => row.runId !== null),
  };
}

it('L23 §5.11: a fill on a host needs the switch, and names the host, the site and the entry', async () => {
  const t = await onHost();
  await t.play('signIn');
  expect(await t.session()).toMatchObject({ hostId: host });
  expect(await t.ask()).toBeUndefined();

  const { items } = await t.client.secrets.list({});
  const entry = items.find(({ kind }) => kind === 'login');
  if (!entry) throw new Error('the seed has a sign-in');
  await t.client.secrets.setAllowOnHosts({ id: entry.id, allow: true });
  await t.play('signIn');
  const question = await t.ask();
  expect(question).toMatchObject({ toolName: 'browser_fill_secret', alwaysOffered: false });
  expect(question?.options).toEqual(['allow-once', 'deny']);
  expect(question?.details.rows).toEqual([
    { labelKey: 'guardrails.detail.host', value: 'mac-mini' },
    { labelKey: 'computer.fill.site', value: 'https://example.com' },
    { labelKey: 'computer.fill.username', value: entry.label },
    { labelKey: 'computer.fill.password', value: entry.label },
  ]);
});

it('L23 §5.11: a session of the screen starts only on a host with one, and its question says whose', async () => {
  const t = await onHost();
  await t.client.settings.set({ key: 'computer.desktop.enabled', value: true });
  await t.play('screen');
  expect(await t.ask()).toBeUndefined();
  const row = t.core.state.hosts.rows.get(host);
  if (!row?.capabilities) throw new Error('no capabilities');
  row.capabilities = { ...row.capabilities, display: { kind: 'x11', permissions: null } };
  await t.play('screen');
  expect((await t.ask())?.details.rows[0]?.labelKey).toBe('computer.desktop.start_warning_host');
  expect(await t.session()).toMatchObject({ hostId: host, kind: 'desktop' });
});
