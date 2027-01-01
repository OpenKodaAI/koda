import { expect, it } from 'vitest';
import { newKeyPair } from '@koda/noise';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { connected, random } from '../../../../test/fixtures/m10-remote-phone';
import { desktopFixture, POLL } from './m4-fixture';
import { remoteOf } from './m10-remote-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('R4790: strangers write no row while a pairing is open, and a device writes its two', async () => {
  const t = await desktop();
  const remote = await remoteOf(t);
  const { coreKey } = await remote.code();
  const of = t.db.prepare(
    `select count(*) from events where name in ('client.connected', 'client.disconnected')
       and json_extract(payload, '$.kind') = 'remote'`,
  );
  const rows = () => Number(of.pluck().get());
  for (let i = 0; i < 20; i += 1) {
    const at = { port: remote.port, origin: remote.origin, coreKey };
    const stranger = await connected({ ...at, key: newKeyPair(random) });
    stranger.say('{"i":"1","p":{"u":"/system/health","b":{}}}');
    await stranger.hear();
    stranger.ws.terminate();
    await stranger.ended;
  }
  expect(rows()).toBe(0);
  const { client, phone } = await remote.device();
  await client.system.health({});
  phone.ws.terminate();
  await expect.poll(rows, POLL).toBe(2);
}, 60_000);
