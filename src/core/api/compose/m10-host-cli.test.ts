import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { visit } from '../../../../test/fixtures/m10-host-cli';
import { realClock } from '../../kernel';
import { withHostAgent } from './m10-host-agent-fixture';
import { during, onlyFakes } from './m10-host-cli-fixture';
import { POLL } from './m4-fixture';

/** The agent CLIs of an SSH host and their logins (L05 §5.14.4, §5.14.6). */

const agentWithHost = withHostAgent(
  () => startFakeProviderServer([...defaultRoutes]),
  undefined,
  (home) => ({ discovery: 'path', env: { HOME: home, PATH: home } }),
);

async function hostWithClis() {
  const s = await agentWithHost({ before: onlyFakes });
  const { runtimes } = s.t.client;
  const hostId = s.id;
  const detect = (kind: 'claude-cli' | 'codex') =>
    during(s, runtimes.detect({ kind, hostId })).then(({ value }) => value[0]);
  const enable = (kind: 'claude-cli' | 'codex') =>
    runtimes.setFlag({ kind, enabled: true, disclosureVersion: 1 });
  const cli = join(s.home, '.koda/n', readdirSync(join(s.home, '.koda/n'))[0] ?? '', 'cli');
  return { ...s, runtimes, hostId, detect, enable, cli };
}

it.skipIf(process.platform === 'win32')(
  'L05 AC 29: finds the CLIs of the host, and none of this computer',
  async () => {
    const s = await hostWithClis();
    expect(await s.detect('claude-cli')).toMatchObject({
      installed: true,
      version: '2.1.351',
      supported: true,
      hostId: s.id,
      installable: true,
    });
    expect(await s.detect('codex')).toMatchObject({ installed: true, version: '0.178.0' });
    const here = await s.runtimes.list({});
    expect(here.filter((row) => row.installed)).toEqual([]);
    // What an agent can write is no program of the user.
    mkdirSync(join(s.home, 'koda'), { recursive: true });
    writeFileSync(join(s.home, 'koda/claude'), '#!/bin/sh\n', { mode: 0o755 });
    const path = join(s.home, 'bin/claude');
    rmSync(path);
    symlinkSync(join(s.home, 'koda/claude'), path);
    await expect(
      during(s, s.runtimes.detect({ kind: 'claude-cli', hostId: s.id })),
    ).rejects.toMatchObject({
      code: 'runtime.not_executable',
    });
  },
  60_000,
);

it.skipIf(process.platform === 'win32')(
  'L05 AC 29, L24b AC 67: signs in on the host in a private folder, through the same port here',
  async () => {
    const s = await hostWithClis();
    await s.detect('codex');
    await s.enable('codex');
    const { credentialId } = (
      await during(s, s.runtimes.addLogin({ runtime: 'codex', hostId: s.id, isolated: true }))
    ).value;
    const folder = join(s.cli, credentialId);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    const login = async () =>
      (await s.runtimes.list({ hostId: s.id }))
        .find(({ kind }) => kind === 'codex')
        ?.credentials.find(({ id }) => id === credentialId);
    expect(await login()).toMatchObject({ status: 'signed-out' });

    const { terminalId } = (await during(s, s.runtimes.signIn({ credentialId }))).value;
    // Both computers of this test have the same ports, so the CLI itself holds the one here.
    const notices = async () =>
      (await s.t.client.code.listTerminals({})).find(({ id }) => id === terminalId)?.signInNotices;
    await expect
      .poll(async () => {
        // One look at the ports each second. The next one has to find the last one done.
        s.t.clock.advance(1_000);
        await new Promise<void>((resolve) => realClock.setTimer(700, resolve));
        return notices();
      }, POLL)
      .toEqual([
        {
          code: 'runtime.sign_in_port_busy',
          params: { port: 1455, deviceCommand: 'codex login --device-auth' },
        },
      ]);
    expect(await visit('http://127.0.0.1:1455/callback')).toBe('signed in');
    await expect
      .poll(async () => {
        s.t.clock.advance(50);
        return (await login())?.status;
      }, POLL)
      .toBe('ok');
    expect(existsSync(join(folder, 'signed-in'))).toBe(true);
  },
  60_000,
);

it.skipIf(process.platform === 'win32')(
  'L05 §5.14.6: takes a login away from the host, also one that was away',
  async () => {
    const s = await hostWithClis();
    await s.detect('claude-cli');
    await s.enable('claude-cli');
    const add = async () =>
      (
        await during(
          s,
          s.runtimes.addLogin({ runtime: 'claude-cli', hostId: s.id, isolated: true }),
        )
      ).value.credentialId;
    const [first, second] = [await add(), await add()];
    expect(readdirSync(s.cli).sort()).toEqual([first, second].sort());
    await s.t.client.providers.removeCredential({ id: first });
    await expect
      .poll(() => {
        s.t.clock.advance(50);
        return readdirSync(s.cli);
      }, POLL)
      .toEqual([second]);
    await s.t.client.hosts.disconnect({ id: s.id });
    await s.t.client.providers.removeCredential({ id: second });
    expect(readdirSync(s.cli)).toEqual([second]);
    await during(s, s.t.client.hosts.connect({ id: s.id }));
    await expect
      .poll(() => {
        s.t.clock.advance(50);
        return readdirSync(s.cli);
      }, POLL)
      .toEqual([]);
  },
  60_000,
);
