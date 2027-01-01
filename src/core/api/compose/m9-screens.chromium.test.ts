import { afterAll, describe, expect, it, vi } from 'vitest';
import { hasPlacedChromium } from '../../../../test/fixtures/chromium';
import { siteProcess } from '../../../../test/fixtures/local-sites';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, sessionCores } from './m9-session-fixture';
import { agentOf, ended, useChromium } from './m9-tools-fixture';

/** What the screens get of a page (L23 §9), with the browser of Koda and a local site. */
const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);

async function world(pages: Parameters<typeof siteProcess>[0]) {
  const t = await sessionCore({ screen: false });
  await useChromium(t);
  const site = await siteProcess(pages);
  const agent = await agentOf(t);
  await t.client.guardrails.createRule({
    rule: { effect: 'allow', matcher: { kind: 'host', host: '127.0.0.1' } },
  });
  const live = async () => (await t.client.computer.status({})).live[0];
  return { t, site, agent, live };
}

describe.skipIf(!hasPlacedChromium)('the page of a live browser', { timeout: 60_000 }, () => {
  it('L23 §9: its address shows without the secret in it, and is the one of the request while the person has the page', async () => {
    const secret = 'sk-ant-api03-' + 'a1B2c3D4'.repeat(11) + 'AA';
    const { t, site, agent, live } = await world({
      [`/?token=${secret}`]: `<button onclick="location='/signed-in?code=only-the-person-sees'">Place order</button>`,
      '/signed-in?code=only-the-person-sees': '<h1>Welcome</h1><button>Next</button>',
    });
    const runId = await agent.run([
      { name: 'browser_open', args: { url: `${site.url}/?token=${secret}` } },
      { name: 'browser_click', args: { ref: 's1e2' } },
      { name: 'browser_take_over', args: { kind: 'sign_in', reason: 'Sign in for me' } },
    ]);
    // The question about the click: the page is open and the session waits.
    const question = await t.question();
    const asked = await live();
    expect(asked?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=/);
    expect(asked?.url).not.toContain(secret);
    expect((await t.client.computer.sessions.list({ runId })).items[0]?.url).toBe(asked?.url);
    await t.client.approvals.answer({
      approvalId: question.id,
      answer: 'allow-once',
      clickAt: t.clock.now(),
    });
    await t.drive(vi.waitFor(async () => expect((await live())?.state).toBe('taken_over'), POLL));
    const taken = await live();
    expect(taken).not.toHaveProperty('url');
    expect(taken?.takeover?.url).toBe(`${site.url}/signed-in`);
    expect(JSON.stringify(taken)).not.toContain('only-the-person-sees');
    await t.client.computer.takeover.done({ computerSessionId: taken?.id ?? '' });
    expect(await ended(t, runId)).toBe('completed');
    const [over] = (await t.client.computer.sessions.list({ runId })).items;
    expect(over).toMatchObject({ state: 'ended' });
    expect(over).not.toHaveProperty('url');
    // The rows of the reply: what each call did, and nothing of the page that the person had.
    const { items } = await t.client.messages.list({
      conversationId: agent.conversationId,
      limit: 50,
    });
    const rows = items
      .flatMap(({ blocks }) => blocks)
      .flatMap((block) => (block.type === 'work' ? block.calls : []));
    expect(rows.map(({ status, actionClass }) => [status, actionClass])).toEqual([
      ['done', 'navigate'],
      ['done', 'pointer'],
      ['done', 'observe'],
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/"frame"|only-the-person-sees/);
  });
});
