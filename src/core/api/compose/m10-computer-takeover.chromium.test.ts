import { dirname } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { atDesktop, browserWorld, onHost } from './m10-computer-fixture';
import { calls, homeOf, type Pair } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';
import { hasPlacedChromium } from '../../../../test/fixtures/chromium';
import { fakeDisclaim } from '../../../../test/fixtures/fake-disclaim';
import { tempDir } from '../../kernel/testing';
import { installChromium } from './m9-tools-fixture';

/** The browser of a host, and its page in the hands of the person at the desktop (L23 §5.11). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

const ROBOT = `<style>*{margin:0}button{width:300px;height:200px}</style>
<button onclick="document.body.innerHTML='<h1>Welcome</h1><input type=password>';
  const i = document.querySelector('input'); i.focus();
  i.oninput = () => document.querySelector('h1').textContent = 'Welcome ' + i.value.length">
Robot?</button>`;
const TYPED = 'canary-typed-by-the-person';
const takeOver: [string, object] = [
  'browser_take_over',
  { kind: 'captcha', reason: 'Solve the puzzle' },
];

interface Item {
  jpeg: string | null;
  widthPx: number;
  heightPx: number;
  dialog?: { id: string; kind: string; text: string } | undefined;
}
/** What a window of the desktop gets, one item after the other. */
function pictures(stream: AsyncIterable<{ type: string; items?: Item[] }>) {
  const items = stream[Symbol.asyncIterator]();
  return async () => {
    for (;;) {
      const { value, done } = (await items.next()) as {
        value?: { type: string; items?: Item[] };
        done?: boolean;
      };
      if (done || value?.type === 'end') return 'over';
      if (value?.type === 'items') return value.items?.[0];
    }
  };
}
/** Both clocks go on while something is on its way. */
async function moving<T>(h: Pair, wait: Promise<T>): Promise<T> {
  let over = false;
  const end = wait.finally(() => (over = true));
  end.catch(() => undefined);
  await h.until(() => over).toBe(true);
  return end;
}
const taken = async (h: Pair, runId: string) => {
  const live = async () =>
    (await h.t.client.computer.status({})).live.find((one) => one.runId === runId);
  await expect
    .poll(
      async () => {
        h.t.clock.advance(10);
        h.p.host.clock.advance(10);
        return (await live())?.state;
      },
      { timeout: 15_000 },
    )
    .toBe('taken_over');
  return (await live())!;
};
/** Bytes that only this picture has: what it draws, not its head and not its empty ground. */
function drawn(jpeg: string): Buffer {
  const file = Buffer.from(jpeg, 'base64');
  const start = Math.ceil(file.indexOf(Buffer.from([0xff, 0xda])) / 3) * 3;
  const parts = Array.from({ length: Math.floor((file.length - start) / 60) }, (_, n) =>
    file.subarray(start + n * 60, start + n * 60 + 60),
  );
  const [most] = parts.sort((a, b) => new Set(b).size - new Set(a).size);
  expect(new Set(most).size).toBeGreaterThan(30);
  return most ?? Buffer.alloc(0);
}
const mouse = (id: string, type: 'down' | 'up', inputId: string) => ({
  ...{ computerSessionId: id as `cus_${string}`, inputId },
  event: {
    ...{ kind: 'mouse' as const, type, x: 100, y: 100, button: 'left' as const },
    ...{ clickCount: 1, modifiers: [] },
  },
});

describe.skipIf(!hasPlacedChromium)('the browser of a host', { timeout: 90_000 }, () => {
  it('L23 AC 28, L24b AC 110: the person sees and uses the page, and nothing of it stays on either side', async () => {
    const h = await pair();
    await h.t.client.settings.set({ key: 'computer.desktop.enabled', value: true });
    const display = h.t.db.prepare("select capabilities -> '$.display' from hosts where id = ?");
    expect(JSON.parse(display.pluck().get(h.p.id) as string)).toMatchObject({ kind: null });

    const w = await browserWorld(h, { '/': ROBOT });
    const { conversationId, runId } = await w.run(w.open, takeOver, ['browser_snapshot', {}]);
    const live = await taken(h, runId);
    expect(live).toMatchObject({ hostId: h.p.id, kind: 'browser', state: 'taken_over' });
    expect(live.takeover?.url).toBe(`${w.shop.url}/`);
    // A host without a screen has a browser, and no tool for a screen.
    const [asked] = await h.calls();
    const tools = JSON.stringify(asked);
    expect(tools).toContain('"name":"browser_take_over"');
    expect(tools).not.toContain('"name":"computer"');

    const { takeover } = h.t.client.computer;
    const id = live.id;
    const stop = new AbortController();
    const view = await takeover.view({ computerSessionId: id }, { signal: stop.signal });
    const next = pictures(view);
    const first = (await moving(h, next())) as Item;
    expect(first.jpeg).toMatch(/^\/9j\//);
    const second = await h.t.other.computer.takeover.view(
      { computerSessionId: id },
      { signal: stop.signal },
    );
    expect(await moving(h, pictures(second)())).toMatchObject({ jpeg: null });

    // The click goes through both Cores into the page, and the page changes.
    await takeover.input(mouse(id, 'down', 'input-0001'));
    await takeover.input(mouse(id, 'up', 'input-0002'));
    const last = await moving(
      h,
      (async () => {
        for (;;) {
          const item = await next();
          if (item === 'over') throw new Error('the picture never changed');
          if (item?.jpeg && item.jpeg !== first.jpeg) return item;
        }
      })(),
    );
    const text = { kind: 'text' as const, text: TYPED };
    await takeover.input({ computerSessionId: id, inputId: 'input-0003', event: text });
    await moving(h, takeover.done({ computerSessionId: id }));
    await h.until(() => h.run(runId)?.status).toBe('completed');
    stop.abort();

    const results = w.home.results(runId);
    expect(results[1]?.text).toContain('The person is done after');
    expect(results[2]?.text).toContain(`Welcome ${String(TYPED.length)}`);
    // Neither side kept a picture, a word or an input.
    await h.until(() => h.mirror(conversationId).sync_state).toBe('live');
    for (const kept of [onHost(h), atDesktop(h)]) {
      expect(kept).not.toContain(TYPED);
      expect(kept).not.toContain('input-0001');
      for (const { jpeg } of [first, last]) {
        const part = drawn(jpeg ?? '');
        expect(kept).not.toContain(part.toString('latin1'));
        // Its text form starts at a whole group of three bytes.
        expect(kept).not.toContain(part.toString('base64').slice(0, 80));
      }
    }
    // The log of the host says that the person had the page, and the desktop has the same log.
    const { here, there } = h.logs(conversationId);
    const types = (rows: { type: string }[]) => rows.map(({ type }) => type);
    expect(types(here)).toEqual(types(there));
    expect(types(here)).toEqual(
      expect.arrayContaining(['computer.takeover_requested', 'computer.takeover_ended']),
    );
  });

  it('L23 §5.8, §5.11: a question of the page there is answered from here', async () => {
    const h = await pair();
    const ask = `<style>*{margin:0}button{width:300px;height:200px}</style>
<button onclick="document.body.textContent = confirm('Send it now?') ? 'Sent' : 'Kept'">Send</button>`;
    const w = await browserWorld(h, { '/': ask });
    const { conversationId, runId } = await w.run(w.open, takeOver, ['browser_snapshot', {}]);
    const { id } = await taken(h, runId);
    const { takeover } = h.t.client.computer;
    const stop = new AbortController();
    const next = pictures(await takeover.view({ computerSessionId: id }, { signal: stop.signal }));
    await moving(h, next());
    await takeover.input(mouse(id, 'down', 'input-0001'));
    await takeover.input(mouse(id, 'up', 'input-0002'));
    const asked = await moving(
      h,
      (async () => {
        for (;;) {
          const item = await next();
          if (item === 'over') throw new Error('the page asked nothing');
          if (item?.dialog) return item.dialog;
        }
      })(),
    );
    expect(asked).toMatchObject({ kind: 'confirm', text: 'Send it now?' });
    await takeover.input({
      ...{ computerSessionId: id, inputId: 'input-0003' },
      event: { kind: 'dialog', id: asked.id, accept: true },
    });
    await moving(h, takeover.done({ computerSessionId: id }));
    await h.until(() => h.run(runId)?.status).toBe('completed');
    stop.abort();
    expect(w.home.results(runId)[2]?.text).toContain('Sent');
    await h.until(() => h.mirror(conversationId).sync_state).toBe('live');
    for (const kept of [onHost(h), atDesktop(h)]) expect(kept).not.toContain('Send it now?');
  });

  it('L24b §3.2: a take-over goes on when the link comes back, and "Stop" ends it from here', async () => {
    const h = await pair();
    const w = await browserWorld(h, { '/': ROBOT });
    const { runId } = await w.run(w.open, takeOver);
    const { id } = await taken(h, runId);
    const { takeover } = h.t.client.computer;
    const stop = new AbortController();
    const next = pictures(await takeover.view({ computerSessionId: id }, { signal: stop.signal }));
    expect(await moving(h, next())).toMatchObject({ widthPx: expect.any(Number) as number });
    await h.away();
    await expect(takeover.input(mouse(id, 'down', 'input-0001'))).rejects.toMatchObject({
      code: 'host.offline',
    });
    await expect(takeover.done({ computerSessionId: id })).rejects.toMatchObject({
      code: 'host.offline',
    });
    await h.back();
    // The same view shows the page again.
    expect(await moving(h, next())).toMatchObject({ widthPx: expect.any(Number) as number });
    const { value } = await moving(h, h.t.client.computer.stop({ computerSessionId: id }));
    expect(value).toEqual({ stopped: 1 });
    expect(await moving(h, next())).toBe('over');
    stop.abort();
    expect(
      h.host.prepare('select state, end_reason from computer_sessions where id = ?').get(id),
    ).toEqual({ state: 'ended', end_reason: 'stopped_by_user' });
    await expect(takeover.input(mouse(id, 'up', 'input-0002'))).rejects.toMatchObject({
      code: 'computer.not_taken_over',
    });
  });

  it('L23 AC 38: an agent has a profile on each computer, and so has everybody together', async () => {
    const h = await pair();
    await installChromium({ dataDir: dirname(h.t.db.name), client: h.t.client });
    const w = await browserWorld(h, { '/': '<h1>Hello</h1>' });
    const profiles = {
      here: () => homeOf(h).all('select id, kind, agent_id, host_id from browser_profiles'),
      there: () => homeOf(h).onHost('select id, kind, agent_id, host_id from browser_profiles'),
    };
    // The desktop has the shared one since its start. A host has none before somebody needs it.
    expect(profiles.here()).toMatchObject([{ kind: 'shared', agent_id: null }]);
    expect(profiles.there()).toEqual([]);

    const { runId } = await w.run(w.open);
    await h.until(() => h.run(runId)?.status).toBe('completed');
    const dm = (await h.t.client.conversations.create({ kind: 'dm', agentIds: [h.agentId] })).value;
    await h.t.client.test.fakeModel.load({
      connectionId: h.connectionId,
      script: { turns: [calls(w.open), said('Done')] },
    });
    const own = await h.send(dm.id, 'The same here');
    await h.until(() => h.run(own.runId)?.status).toBe('completed');
    expect(profiles.here()).toHaveLength(2);
    const [mine] = profiles.there() as { id: string }[];
    expect(mine).toMatchObject({ kind: 'agent', agent_id: h.agentId });
    expect(profiles.here()).toContainEqual(
      expect.objectContaining({ kind: 'agent', agent_id: h.agentId }),
    );
    expect(JSON.stringify(profiles.here())).not.toContain(mine?.id);

    const agent = await h.t.client.agents.get({ id: h.agentId });
    await h.t.client.agents.update({
      ...{ id: h.agentId, rev: agent.rev },
      patch: { permissions: { browserProfile: 'shared' } },
    });
    const shared = await w.run(w.open);
    await h.until(() => h.run(shared.runId)?.status).toBe('completed');
    expect(profiles.there()).toMatchObject([{ kind: 'agent' }, { kind: 'shared', agent_id: null }]);
  });

  it('L23 AC 32: the browser and the commands of a Mac host answer for themselves', async () => {
    const { path, cleanup } = tempDir('koda-disclaim-');
    onTestFinished(cleanup);
    const disclaim = fakeDisclaim(path);
    const h = await pair({ full: true, host: { ports: { disclaim: disclaim.program } } });
    const w = await browserWorld(h, { '/': '<h1>Hello</h1>' });
    const { runId } = await w.run(['shell', { command: 'echo canary' }], w.open);
    await h.until(() => h.run(runId)?.status).toBe('completed');
    expect(w.home.results(runId).map(({ status }) => status)).toEqual(['done', 'done']);
    const started = disclaim.started();
    expect(started).toContainEqual(expect.stringContaining('echo canary'));
    const browser = started.filter((line) => line.includes('--remote-debugging-pipe'));
    expect(browser).toHaveLength(1);
    // The program comes first, and what the library asks of it after.
    expect(browser[0]).toMatch(/^\/\S+ --/);
  });
});
