import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHROMIUM, hasPlacedChromium } from '../../../../test/fixtures/chromium';
import type { ComputerActor } from '../../computer';
import { createEventStore } from '../../db';
import { migratedTestDb, seedToolRun, type MigratedTestDb } from '../../db/testing';
import { realClock } from '../../kernel';
import { createProcesses } from '../../processes';
import { buildBrowser, type BrowserArea } from './m9-browser';
import { childEnvironment } from './processes';

/** The wiring of the browser with a real Chromium in the place of the installed engine. */
const REVISION = 'INSTALLATION_COMPLETE';
const signal = new AbortController().signal;

let t: MigratedTestDb;
let area: BrowserArea | undefined;
let servers: Server[] = [];

afterEach(async () => {
  await area?.close();
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  servers = [];
  t.close();
});

async function serve(text: string) {
  const server = createServer((_message, reply) =>
    reply.setHeader('content-type', 'text/html').end(`<title>${text}</title>`),
  );
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

function build(bridge: ReturnType<typeof vi.fn>, served: () => number, revision: string) {
  t = migratedTestDb();
  const processes = createProcesses({
    db: t.db,
    clock: realClock,
    ids: t.ids,
    logger: t.logger,
    bootId: 'boot-1',
    platform: 'linux',
    envPolicy: childEnvironment,
  });
  const seeded = seedToolRun(t);
  const actor: ComputerActor = {
    ...seeded,
    conversationId: 'cnv_01JM0CK0000000000000000001',
    hostId: null,
    unattended: false,
  };
  const engine = join(t.dir, 'ms-playwright', `chromium-${revision}`);
  mkdirSync(join(engine, 'chrome-linux64'), { recursive: true });
  writeFileSync(join(engine, REVISION), revision);
  writeFileSync(join(engine, 'chrome-linux64/chrome'), `#!/bin/sh\nexec '${CHROMIUM}' "$@"\n`, {
    mode: 0o755,
  });
  const k = {
    db: t.db,
    feed: t.feed,
    events: createEventStore({ db: t.db, clock: t.clock, ids: t.ids }),
    clock: realClock,
    ids: t.ids,
    logger: t.logger,
    settings: { get: (key: string) => (key === 'computer.browser.headless' ? true : undefined) },
    ports: {
      runtime: { platform: 'linux', node: '22', arch: 'x64' },
      hostBridge: { call: bridge },
    },
    opened: { layout: { root: t.dir } },
  };
  const deps = {
    m3: {
      procs: { processes, egress: {}, killEngaged: () => false },
      guardrails: {
        policy: { rules: { compiled: () => [] }, egress: { hostClass: () => null } },
      },
    },
    runs: { ctx: { git: { network: () => ({ worktreeId: 'wtr_1', repoId: null }) } } },
    terminals: {
      listeners: () => [{ worktreeId: 'wtr_1', ports: [{ port: served(), state: 'listening' }] }],
    },
  };
  type Args = Parameters<typeof buildBrowser>;
  const made = buildBrowser(k as unknown as Args[0], deps as unknown as Args[1], {
    chromiumSandbox: false,
    // The servers of this test are in the process of the Core, whose ports are refused.
    ownPorts: () => own,
  });
  area = made;
  made.start();
  return { actor, browser: made };
}
let own: number[] = [];

describe.skipIf(!hasPlacedChromium)('the browser of the composed Core', () => {
  it('L09 AC 54: opens the port of the worktree, refuses a port of Koda and stores the refusal', async () => {
    const bridge = vi.fn(() => Promise.resolve({}));
    const { pinnedRevision } = await import('../../computer');
    let port = 0;
    const { actor, browser } = build(bridge, () => port, pinnedRevision());
    port = await serve('served');
    const koda = await serve('koda');
    own = [koda];
    expect(browser.status()).toMatchObject({ engineInstalled: true, enabled: true });

    const { id } = await browser.profiles.forAgent(actor.agentId, null);
    const lease = await browser.engine.acquire({ actor, profileId: id, signal });
    const page = await browser.engine.pages.open(actor.runId);
    const go = (url: string) =>
      browser.engine.pages.navigate(actor.runId, page.id, url, { timeoutMs: 15_000, signal });
    expect(await go(`http://localhost:${port}/`)).toMatchObject({ title: 'served' });
    const refused = { code: 'browser.url_blocked' };
    await expect(go(`http://127.0.0.1:${koda}/`)).rejects.toMatchObject(refused);
    await expect(go('http://169.254.169.254/')).rejects.toMatchObject(refused);
    expect(browser.profiles.list().find((profile) => profile.id === id)?.inUse).toBe(true);

    const stored = t.db.conn
      .prepare<[], { payload: string }>("select payload from events where name = 'egress.blocked'")
      .all()
      .map(({ payload }) => JSON.parse(payload) as { host: string });
    expect(stored).toContainEqual({ host: '127.0.0.1', reason: 'ssrf', context: 'browser' });
    expect(stored).toContainEqual({ host: '169.254.169.254', reason: 'ssrf', context: 'browser' });
    expect(bridge).toHaveBeenCalledWith(
      'computer.browserProcess',
      expect.objectContaining({ running: true }),
    );

    // The deletion of the agent ends its browser and removes the folder.
    await browser.profiles.removeOfAgent(actor.agentId);
    expect(browser.engine.contextsOf(id)).toBe(0);
    expect(readdirSync(join(t.dir, 'browser-profiles'))).toEqual([]);
    expect(bridge).toHaveBeenLastCalledWith(
      'computer.browserProcess',
      expect.objectContaining({ running: false }),
    );
    await lease.release();
  });
});
