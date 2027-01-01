import { afterAll, describe, expect, it, vi } from 'vitest';
import { hasPlacedChromium } from '../../../../test/fixtures/chromium';
import { siteProcess } from '../../../../test/fixtures/local-sites';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, sessionCores } from './m9-session-fixture';
import { agentOf, calls, ended, useChromium } from './m9-tools-fixture';

const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);

describe.skipIf(!hasPlacedChromium)('S13 of L28 §5.5', { timeout: 60_000 }, () => {
  it('L28 AC 8, 14, S13: a login goes into the field of its own site and into no other, and the person takes the page and gives it back', async () => {
    const t = await sessionCore({ screen: false });
    await useChromium(t);
    // Another port is another origin, and this one asks for the same password inside of the shop.
    const thief = await siteProcess({ '/': '<input aria-label=Password type=password>' });
    const shop = await siteProcess({
      '/': `<input aria-label=Password type=password>
        <button onclick="document.querySelector('h1').textContent = 'Solved'">Robot?</button>
        <h1>Shop</h1><iframe src="${thief.url}/"></iframe>`,
    });
    const agent = await agentOf(t, 'ask');
    await t.client.guardrails.createRule({
      rule: { effect: 'allow', matcher: { kind: 'host', host: '127.0.0.1' } },
    });
    const { value: secret } = await t.client.secrets.set({
      ...{ kind: 'login', label: 'Shop', allowedOrigins: [shop.url] },
      value: JSON.stringify({ username: 'ada', password: 'only-for-the-shop-41' }),
    });
    const fill = (ref: string) => ({
      name: 'browser_fill_secret',
      args: { ref, field: 'password', secret_ref: secret.ref },
    });
    const runId = await agent.run([
      { name: 'browser_open', args: { url: `${shop.url}/` } },
      fill('s1f1e2'),
      fill('s1e2'),
      { name: 'browser_take_over', args: { kind: 'captcha', reason: 'Solve the puzzle' } },
      { name: 'browser_snapshot', args: {} },
    ]);
    // The only question is the one for the shop.
    const question = await t.question();
    expect(question.target).toContain('Shop: password');
    expect(calls(t, runId).map(({ status, error_code: code }) => code ?? status)).toEqual([
      ...['done', 'browser.credential_origin_mismatch', 'awaiting_approval'],
    ]);
    await t.client.approvals.answer({
      ...{ approvalId: question.id, answer: 'allow-once', clickAt: t.clock.now() },
    });

    const { id } = await t.drive(
      vi.waitFor(() => {
        const live = t.computer.sessions.live({ runId }).find((one) => one.state === 'taken_over');
        if (!live) throw new Error('the person was not asked');
        return live;
      }, POLL),
    );
    expect(t.status(runId)?.status).toBe('waiting_input');
    const stop = new AbortController();
    const view = await t.client.computer.takeover.view(
      { computerSessionId: id },
      { signal: stop.signal },
    );
    await t.drive(view[Symbol.asyncIterator]().next());
    for (const key of ['Tab', 'Enter'])
      for (const type of ['down', 'up'] as const)
        await t.client.computer.takeover.input({
          ...{ computerSessionId: id, inputId: `input-${key}-${type}` },
          event: { kind: 'key', type, key, code: key, modifiers: [] },
        } as Parameters<typeof t.client.computer.takeover.input>[0]);
    await t.client.computer.takeover.done({ computerSessionId: id });
    stop.abort();
    expect(await ended(t, runId)).toBe('completed');
    const sent = await agent.sent();
    expect(sent).toContain('Solved');
    expect(sent).not.toContain('only-for-the-shop-41');
  });
});
