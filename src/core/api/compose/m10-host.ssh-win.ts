import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { fingerprintOf } from '../../../../test/fake-ssh';
import { windowsHost } from '../../../../test/ssh-windows';
import { desktopFixture } from './m4-fixture';
import { hostsOf } from './m10-hosts-fixture';

/** The composed Core with the OpenSSH Server of the runner (CI job `ssh-windows`). */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it(
  'L24b AC 50, L24b AC 81: the test of a host says that it runs Windows and what it cannot do',
  { timeout: 180_000 },
  async () => {
    const { host, port, user: username, key, hostKey } = windowsHost();
    const fingerprint = fingerprintOf(hostKey);
    const t = await desktop(undefined, process.platform);
    const hosts = hostsOf(t, {
      privateKey: readFileSync(key, 'utf8'),
      publicKey: '',
      fingerprint: '',
    });
    const id = await hosts.add('windows', { host, port, username });
    await hosts.trust(id, { hostKey: { fingerprint } });
    const { value } = await t.client.hosts.test({ target: { id } });
    expect(value.steps.filter(({ ok }) => !ok)).toEqual([]);
    // What the host can do is found out after the test of its connection.
    await expect
      .poll(
        async () => {
          t.clock.advance(0);
          return (await t.client.hosts.get({ id })).capabilities;
        },
        { timeout: 120_000, interval: 200 },
      )
      .toBeDefined();
    const { platform, capabilities } = await t.client.hosts.get({ id });
    expect(platform).toBe('windows');
    expect(capabilities).toMatchObject({
      folders: { home: expect.stringMatching(/^[A-Z]:\\/) as string },
      sandbox: { mechanism: null, reasonKey: 'guardrails.sandbox.reason.host_unsupported' },
      windows: { durableTerminals: false, gitCredential: 'env' },
    });
  },
);
