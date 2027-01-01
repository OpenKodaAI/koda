import { describe, expect, it } from 'vitest';
import { siteProcess } from '../../../../test/fixtures/local-sites';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  atDesktop,
  browserWorld,
  LOGIN,
  NOT_THERE,
  onHost,
  SEED,
  signIn,
  wire,
} from './m10-computer-fixture';
import { mirrorPair, replaced } from './m10-mirror-fixture';
import { hasPlacedChromium } from '../../../../test/fixtures/chromium';

/** Sign-ins in the browser of a host (L23 §5.9, §5.11), in two composed Cores. */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

const FORM = `<form><input aria-label=User><input aria-label=Password type=password>
  <input aria-label=Code></form><p id=o></p><script>addEventListener('input', () => {
  document.querySelector('#o').textContent = 'Typed: ' +
    [...document.querySelectorAll('input')].map((i) => i.value).join(' ') })</script>`;
const PASSWORD = 's1e4';
const CODE = 's1e5';
const snapshot: [string, object] = ['browser_snapshot', {}];
const fill = (ref: string, field: string, secret: string): [string, object] => [
  'browser_fill_secret',
  { ref, field, secret_ref: secret },
];
const outcomes = (results: { code: string | null; status: string }[]) =>
  results.map(({ code, status }) => code ?? status);

describe.skipIf(!hasPlacedChromium)(
  'a sign-in in the browser of a host',
  { timeout: 90_000 },
  () => {
    it('L24b AC 84, L23 AC 31, L03 AC 41: goes one value at a time, after a yes at the desktop', async () => {
      const w = await browserWorld(await pair(), { '/': FORM });
      const { h, shop, run, open, home, pending, answer } = w;
      const { ref } = await signIn(h, shop.url);
      const sent = wire();
      const { conversationId, runId } = await run(
        open,
        fill(PASSWORD, 'password', ref),
        fill(CODE, 'totp', ref),
        snapshot,
      );
      let before = '';
      for (const field of ['password', 'totp']) {
        await h.until(() => pending()).toHaveLength(1);
        if (field === 'password') expect((before = sent())).not.toContain(LOGIN.password);
        expect(pending()[0]).toMatchObject({ tool_name: 'browser_fill_secret' });
        expect(JSON.parse(pending()[0]!.options)).toEqual(['allow-once', 'deny']);
        expect(JSON.parse(pending()[0]!.details)).toMatchObject([
          { value: 'studio' },
          { labelKey: 'computer.fill.site', value: shop.url },
          { labelKey: `computer.fill.${field}`, value: 'Shop' },
        ]);
        await answer(true);
        await h.until(() => pending()).toHaveLength(0);
      }
      await h.until(() => home.hostStatus(runId)).toBe('completed');
      const results = home.results(runId);
      expect(outcomes(results)).toEqual(Array(4).fill('done'));
      expect(results.at(-1)?.text).toContain('Typed: [filled:password] [filled:totp]');
      await h.until(() => h.run(runId)?.status).toBe('completed');
      // What the page showed stays on the host. The log at the desktop is the one of the host.
      const { here, there } = h.logs(conversationId);
      expect(here.map(({ seq }) => seq)).toEqual(there.map(({ seq }) => seq));

      const after = sent();
      const all = before + after;
      expect(all).not.toContain(SEED);
      // The password crosses once, and the code is six digits in a message of its own.
      expect(all.split(LOGIN.password)).toHaveLength(2);
      const values = [...after.matchAll(/"kind":"vault-fill"[^}]*/g)].map(([one]) => one);
      expect(values).toHaveLength(2);
      expect(values[1]).toMatch(/"value":"\d{6}"/);
      expect(onHost(h, 'no folder is left out')).not.toContain(SEED);
      expect(onHost(h)).not.toContain(LOGIN.password);
      expect(atDesktop(h)).not.toContain(LOGIN.password);
      expect(atDesktop(h)).not.toContain(SEED);
    });

    it('L24b AC 84, L23 AC 31, 28: another site in the page, an entry without the switch and a lost link get nothing', async () => {
      const h = await pair();
      const ads = await siteProcess({ '/': '<input aria-label=Password type=password>' });
      const w = await browserWorld(h, { '/': `${FORM}<iframe src="${ads.url}/"></iframe>` });
      const { ref } = await signIn(h, w.shop.url);
      const hidden = await signIn(h, w.shop.url, false);
      const sent = wire();
      const { runId } = await w.run(
        w.open,
        // The field is in the frame of the other site.
        fill('s1f1e2', 'password', ref),
        fill(PASSWORD, 'password', hidden.ref),
        fill(PASSWORD, 'password', ref),
        snapshot,
      );
      // The first question is the one about the honest field. The two before it asked nobody.
      await h.until(() => w.pending()).toHaveLength(1);
      expect(outcomes(w.home.results(runId))).toEqual([
        'done',
        'browser.credential_origin_mismatch',
        'computer.secret_not_on_host',
        'running',
      ]);
      expect(w.home.approvals()).toHaveLength(1);
      // The yes comes while the host is away. Its call asks again, and gets nothing for it.
      await h.away();
      await w.answer(true);
      await h.back();
      await h.until(() => h.run(runId)?.status).toBe('completed');
      const results = w.home.results(runId);
      expect(results[3]?.code).toBe('computer.secret_not_on_host');
      expect(results.at(-1)?.text).not.toContain('Typed:');
      expect(sent()).not.toContain(LOGIN.password);
    });

    it('L24b AC 87: a value whose receipt was lost is not used, also with another clock', async () => {
      const h = await pair();
      const w = await browserWorld(h, { '/': FORM });
      const { ref } = await signIn(h, w.shop.url);
      // Ten minutes are nothing to a value that lives by the clock of its host.
      h.t.clock.advance(600_000);
      await h.until(() => h.p.link().state).not.toBe('linked');
      await h.back();
      let came = 0;
      const honest = replaced(h, 'runs', 'credentials', async (send, input) => {
        const given = await send(input);
        if (!JSON.stringify(input).includes('vault-fill')) return given;
        came += 1;
        throw new Error('the answer was lost');
      });
      const { runId } = await w.run(w.open, fill(PASSWORD, 'password', ref), snapshot);
      await h.until(() => w.pending()).toHaveLength(1);
      await w.answer(true);
      await h.until(() => w.home.hostStatus(runId)).toBe('completed');
      expect(came).toBe(1);
      const results = w.home.results(runId);
      expect(results[1]).toMatchObject({ code: NOT_THERE.code });
      expect(results.at(-1)?.text).not.toContain('Typed:');
      honest();
      // Once more, now with an answer that arrives.
      // The third snapshot of this browser names its fields anew.
      const again = await w.run(w.open, fill('s3e4', 'password', ref), snapshot);
      await h.until(() => w.pending()).toHaveLength(1);
      await w.answer(true);
      await h.until(() => w.home.hostStatus(again.runId)).toBe('completed');
      expect(w.home.results(again.runId).at(-1)?.text).toContain('Typed: [filled:password]');
      expect(onHost(h)).not.toContain(LOGIN.password);
    });
  },
);
