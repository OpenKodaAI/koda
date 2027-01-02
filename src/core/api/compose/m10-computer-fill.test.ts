import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  asking,
  LOGIN,
  NOT_THERE,
  questionsOf,
  SEED,
  signIn,
  taking,
} from './m10-computer-fixture';
import { homeOf, newId, type Pair } from './m10-home-fixture';
import { mirrorPair } from './m10-mirror-fixture';

/** `home.vault.requestFill` at the desktop, asked by a host that says what it likes (L24b §5.20). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const audited = (h: Pair, name: string) =>
  homeOf(h).all<{ payload: string }>(
    'select payload from events where name = ? and audit = 1',
    name,
  );
const MISMATCH = { status: 'denied', code: 'browser.credential_origin_mismatch' };

describe.skipIf(process.platform === 'win32')(
  'the fill of a secret on a host, at the desktop',
  { timeout: 60_000 },
  () => {
    it('L03 AC 41, AC 33: only an entry with "Allow on hosts" leaves, and only for its own site', async () => {
      const h = await pair();
      const { id, ref } = await signIn(h, 'https://shop.example', false);
      const { pending, answer } = questionsOf(h);
      const sent = taking(h);
      const { raw } = homeOf(h);
      const call = await asking(h, ref);
      const again = (more: object = {}) => ({ ...call, callId: newId('stp') as never, ...more });

      expect(await raw.vault.requestFill(call)).toEqual(NOT_THERE);
      await h.t.client.secrets.setAllowOnHosts({ id, allow: true });
      // The first answer stays the answer of the first call.
      expect(await raw.vault.requestFill(call)).toEqual(NOT_THERE);

      const foreign = [
        'https://shop.example.evil.test',
        'http://shop.example',
        'https://shop.example:8443',
        'https://shop.example/path',
        'null',
        'about:blank',
      ];
      for (const frameOrigin of foreign)
        expect(await raw.vault.requestFill(again({ frameOrigin }))).toEqual(MISMATCH);
      // The page around the frame does not speak for it.
      const inside = again({ frameOrigin: 'https://ads.example' });
      expect(await raw.vault.requestFill(inside)).toEqual(MISMATCH);
      expect(audited(h, 'secret.origin_mismatch').length).toBeGreaterThan(0);
      expect(pending()).toEqual([]);
      expect(sent).toEqual([]);

      const reply = raw.vault.requestFill(again());
      await h.until(() => pending()).toHaveLength(1);
      const [question] = pending();
      expect(question).toMatchObject({ tool_name: 'browser_fill_secret' });
      expect(JSON.parse(question!.options)).toEqual(['allow-once', 'deny']);
      expect(JSON.parse(question!.details)).toEqual([
        { labelKey: 'guardrails.detail.host', value: 'studio' },
        { labelKey: 'computer.fill.site', value: 'https://shop.example' },
        { labelKey: 'computer.fill.password', value: 'Shop' },
      ]);
      expect(sent).toEqual([]);
      await answer(true);
      expect(await reply).toEqual({ status: 'filled_sent' });
      expect(sent).toHaveLength(1);
      expect(sent[0]?.credentials).toMatchObject([
        { ref, kind: 'vault-fill', value: LOGIN.password, ttlMs: 30_000 },
      ]);

      // Off again: the next one is refused.
      await h.t.client.secrets.setAllowOnHosts({ id, allow: false });
      expect(await raw.vault.requestFill(again())).toEqual(NOT_THERE);
      expect(sent).toHaveLength(1);
    });

    it('L03 AC 41, L24b AC 84: a one-time code goes as its six digits, and the seed never', async () => {
      const h = await pair();
      const { ref } = await signIn(h);
      const { pending, answer } = questionsOf(h);
      const sent = taking(h);
      const reply = homeOf(h).raw.vault.requestFill(await asking(h, ref, { fields: ['totp'] }));
      await h.until(() => pending()).toHaveLength(1);
      await answer(true);
      expect(await reply).toEqual({ status: 'filled_sent' });
      expect(sent[0]?.credentials).toHaveLength(1);
      expect(sent[0]?.credentials[0]?.['value']).toMatch(/^\d{6}$/);
      expect(JSON.stringify(sent)).not.toContain(SEED);
      expect(JSON.stringify(sent)).not.toContain(LOGIN.password);
    });

    it('L24b AC 87: one name is one question, and its value is sent once', async () => {
      const h = await pair();
      const { ref } = await signIn(h);
      const { pending, answer } = questionsOf(h);
      const sent = taking(h);
      const { raw } = homeOf(h);
      const call = await asking(h, ref);
      const both = [raw.vault.requestFill(call), raw.vault.requestFill(call)];
      await h.until(() => pending()).toHaveLength(1);
      await answer(true);
      expect(await Promise.all(both)).toEqual([
        { status: 'filled_sent' },
        { status: 'filled_sent' },
      ]);
      expect(await raw.vault.requestFill(call)).toEqual({ status: 'filled_sent' });
      expect(sent).toHaveLength(1);
      expect(homeOf(h).approvals()).toHaveLength(1);
      // Nothing of the value stays with the answer.
      const kept = homeOf(h).all('select * from host_home_calls');
      expect(JSON.stringify(kept)).not.toContain('canary');
    });

    it('L24b AC 87: a yes while the link is away sends nothing, also not later', async () => {
      const h = await pair();
      const { ref } = await signIn(h);
      const { pending, answer } = questionsOf(h);
      const call = await asking(h, ref);
      const lost = homeOf(h)
        .raw.vault.requestFill(call)
        .catch(() => 'cut');
      await h.until(() => pending()).toHaveLength(1);
      await h.away();
      expect(await lost).toBe('cut');
      await answer(true);
      await h.until(() => homeOf(h).kept()).toMatchObject([{ outcome: 'denied' }]);
      await h.back();
      const sent = taking(h);
      expect(await homeOf(h).raw.vault.requestFill(call)).toEqual(NOT_THERE);
      expect(sent).toEqual([]);
      expect(homeOf(h).approvals()).toHaveLength(1);
    });

    it('L24b AC 87: a value whose receipt nobody confirmed counts as not sent, and does not go again', async () => {
      const h = await pair();
      const { ref } = await signIn(h);
      const { pending, answer } = questionsOf(h);
      const sent = taking(h, () => {
        throw new Error('cut');
      });
      const call = await asking(h, ref);
      const reply = homeOf(h).raw.vault.requestFill(call);
      await h.until(() => pending()).toHaveLength(1);
      await answer(true);
      expect(await reply).toEqual(NOT_THERE);
      expect(await homeOf(h).raw.vault.requestFill(call)).toEqual(NOT_THERE);
      expect(sent).toHaveLength(1);
    });

    it('L24b §5.20: a no, the kill switch and a switch that went off after the question send nothing', async () => {
      const h = await pair();
      const { id, ref } = await signIn(h);
      const { pending, answer } = questionsOf(h);
      const sent = taking(h);
      const { raw } = homeOf(h);
      const call = await asking(h, ref);
      const again = () => ({ ...call, callId: newId('stp') as never });
      const no = raw.vault.requestFill(call);
      await h.until(() => pending()).toHaveLength(1);
      await answer(false);
      expect(await no).toEqual({ status: 'denied', code: 'guardrail.denied' });

      const late = raw.vault.requestFill(again());
      await h.until(() => pending()).toHaveLength(1);
      await h.t.client.secrets.setAllowOnHosts({ id, allow: false });
      await answer(true);
      expect(await late).toEqual(NOT_THERE);
      await h.t.client.secrets.setAllowOnHosts({ id, allow: true });

      const killed = raw.vault.requestFill(again());
      await h.until(() => pending()).toHaveLength(1);
      const [question] = pending();
      await h.t.client.guardrails.engageKillSwitch({});
      // The switch ends the question, and a yes that comes late does not lift it.
      expect(pending()).toEqual([]);
      await expect(
        h.t.client.approvals.answer({
          ...{ approvalId: question!.id as `apr_${string}`, answer: 'allow-once' },
          clickAt: h.t.clock.now(),
        }),
      ).rejects.toThrow();
      expect(await killed).toEqual({ status: 'denied', code: 'guardrail.denied' });
      expect(sent).toEqual([]);
    });

    it('L24b AC 92: an entry of another agent is not in the list of the run, and is refused', async () => {
      const h = await pair();
      const { ref } = await signIn(h);
      const other = await signIn(h);
      h.t.db
        .prepare('update secrets set requested_by_agent = ? where id = ?')
        .run(newId('agt'), other.id);
      const sent = taking(h);
      const call = await asking(h, ref, { secretRef: other.ref });
      await expect(homeOf(h).raw.vault.requestFill(call)).rejects.toMatchObject({
        code: 'rpc.forbidden',
      });
      expect(homeOf(h).denied()).toMatchObject([
        { service: 'vault.requestFill', reason: 'not_granted' },
      ]);
      // The key of a provider is no sign-in, whoever knows its name.
      const key = h.t.db.prepare("select id from secrets where kind = 'api-key'").pluck().get();
      const wrong = {
        ...call,
        callId: newId('stp') as never,
        secretRef: `secret://${key}` as never,
      };
      await expect(homeOf(h).raw.vault.requestFill(wrong)).rejects.toMatchObject({
        code: 'rpc.forbidden',
      });
      expect(sent).toEqual([]);
    });

    it('L24b §5.19: what the Core before this one had begun to send is answered as not sent', async () => {
      const h = await pair();
      const { ref } = await signIn(h);
      const { pending, answer } = questionsOf(h);
      const sent = taking(h, () => new Promise(() => undefined));
      const call = await asking(h, ref);
      homeOf(h)
        .raw.vault.requestFill(call)
        .catch(() => undefined);
      await h.until(() => pending()).toHaveLength(1);
      await answer(true);
      await h.until(() => sent).toHaveLength(1);
      await h.t.restart(true);
      expect(homeOf(h).kept()).toMatchObject([{ outcome: 'denied' }]);
      expect(
        homeOf(h).one<{ answer: string }>('select result_json as answer from host_home_calls')
          .answer,
      ).toBe(JSON.stringify(NOT_THERE));
    });
  },
);
