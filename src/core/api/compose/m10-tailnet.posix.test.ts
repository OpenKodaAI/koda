import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { freePort } from '../../../../test/fixtures/m10-remote-phone';
import { fakeTailscale } from '../../../../test/fixtures/tailscale';
import { POLL, desktopFixture } from './m4-fixture';
import { devicesAt } from './m10-remote-fixture';

/** The composed Core with a `tailscale` that the system starts (L24 §5.1, ADR 0214). */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const ORIGIN = 'https://desk.tail1234.ts.net';

// The program of the fixture is a script, and Windows starts none.
it.skipIf(process.platform === 'win32')(
  'R5903: waits for Tailscale, pairs over it, and knows its own mapping after a crash',
  async () => {
    const fake = fakeTailscale({ backend: 'NeedsLogin' });
    onTestFinished(fake.remove);
    vi.stubEnv('PATH', `${fake.path}:${process.env['PATH'] ?? ''}`);
    onTestFinished(() => void vi.unstubAllEnvs());
    const t = await desktop();
    const status = () => t.client.remote.status({});
    const listening = () => expect.poll(async () => (await status()).state, POLL).toBe('listening');
    const proxy = () => fake.read().serve.Web?.['desk.tail1234.ts.net:443']?.Handlers?.['/']?.Proxy;
    const at = (port: number) => `http://127.0.0.1:${port.toString()}`;

    const port = await freePort();
    await t.client.remote.configure({ port, reach: 'tailscale' });
    const { value } = await t.client.remote.enable({});
    expect(value).toMatchObject({
      enabled: true,
      state: 'error',
      error: { key: 'remote.tailscale_unavailable', params: { reason: 'signed_out' } },
    });
    fake.set({ backend: 'Running' });
    t.clock.advance(5_000);
    await listening();
    expect((await status()).urls).toEqual([ORIGIN]);
    const device = await devicesAt(t, { port, origin: ORIGIN }).device(['read']);
    expect(await device.client.remote.status({})).toMatchObject({ reach: 'tailscale' });

    // The Core ends, and Tailscale cannot be told.
    fake.set({ kind: 'no-daemon' });
    const other = await freePort();
    await t.restart(true, {
      closed(dataDir) {
        const db = new Database(join(dataDir, 'koda.db'));
        db.prepare("update settings set value = ? where key = 'remote.port'").run(String(other));
        db.close();
        fake.set({ kind: 'cli' });
      },
    });
    await listening();
    expect((await status()).urls).toEqual([ORIGIN]);
    expect(proxy()).toBe(at(other));
    await t.client.remote.disable({});
    expect(fake.read().serve).toEqual({});
  },
  60_000,
);
