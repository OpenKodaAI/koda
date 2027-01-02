import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import type { FakeProviderServer } from '../../../../test/fake-provider-http';
import { turn } from './m4-fixture';
import { mirrorPair } from './m10-mirror-fixture';

/** The host starts again while an agent works there (L24b §5.13, §5.28). */

let server: FakeProviderServer;
const pair = mirrorPair(async () => (server = await startFakeProviderServer([...defaultRoutes])));
const asked = () => server.requests.filter(({ path }) => path === '/v1/messages').length;

describe.skipIf(process.platform === 'win32')(
  'a host that starts again',
  { timeout: 60_000 },
  () => {
    it('L24b AC 39: its Core comes back, waits for the keys, and goes on with the run', async () => {
      const h = await pair();
      // It ran for a minute, so what it was doing is not what ends it (L01 §5.2).
      h.p.host.clock.advance(61_000);
      const conversationId = await h.talk();
      server.script('POST', '/v1/messages', { hang: true });
      const { runId } = await h.send(conversationId, 'Hello');
      await h.until(asked).toBe(1);
      const before = h.p.starts().length;
      // Everything of the host is gone at once: its Core, and the connection.
      h.p.kill();
      h.p.server.link.cut({ refuse: true });
      await h.until(() => h.p.cores().current(h.p.id)).toBeUndefined();
      await h.back();
      expect(h.p.starts()).toHaveLength(before + 1);
      await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
      const states = h.logs(conversationId).there.flatMap(({ type, payload }) => {
        const { to, holdReason } = JSON.parse(payload) as { to?: string; holdReason?: string };
        return type === 'run.state_changed' ? [holdReason ?? to] : [];
      });
      // The first keys can be there before the run asks for them. After the boot there are none.
      expect(states.slice(states.indexOf('running'))).toEqual([
        ...['running', 'interrupted', 'queued'],
        ...['credentials', 'running', 'completed'],
      ]);
      expect(asked()).toBe(2);
    });

    it.each([
      ['closes', false],
      ['crashes', true],
    ])(
      'L24b §5.16: the desktop %s in the middle of an answer, and has all of it later',
      async (_, crash) => {
        const h = await pair();
        await h.load([
          turn([{ text: 'The first half' }, { text: ' and the rest.', delayMs: 600_000 }]),
        ]);
        const conversationId = await h.talk();
        const { runId } = await h.send(conversationId, 'Hello');
        const answer = async () =>
          (await h.said(conversationId)).find(({ author }) => author === 'agent');
        await h.until(answer).toMatchObject({ status: 'streaming', text: 'The first half' });
        await h.t.restart(crash);
        expect(await answer()).toMatchObject({ status: 'streaming' });
        await h.back();
        h.p.host.clock.advance(600_000);
        await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
        expect(await answer()).toMatchObject({
          ...{ status: 'complete', text: 'The first half and the rest.' },
        });
        const { here, there } = h.logs(conversationId);
        const lasting = (log: typeof here) =>
          log.map(({ type }) => type).filter((type) => type !== 'message.block_snapshot');
        expect(lasting(here)).toEqual(lasting(there));
      },
    );
  },
);
