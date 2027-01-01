import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import type { FakeSsh } from '../../../../test/fake-ssh';
import { shortFolder } from '../../../../test/fixtures/short-folder';
import { done, shell, withHostAgent } from './m10-host-agent-fixture';

const agentWithHost = withHostAgent(() => startFakeProviderServer([...defaultRoutes]));
const namespaces = ['--unshare-all', '--ro-bind', '/', '/', '--proc', '/proc', 'true'];
const able = process.platform === 'linux' && spawnSync('bwrap', namespaces).status === 0;

describe.skipIf(!able)('a host that is another place now', () => {
  function account(home: string) {
    mkdirSync(join(home, '.ssh'));
    writeFileSync(join(home, '.ssh', 'id'), 'a key');
  }
  const envOf = (home: string) => ({
    PATH: `${home}/bin:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
  });
  /** Another account, whose files are not those of the first. */
  function other() {
    const home = shortFolder('koda-host2-');
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    account(home);
    writeFileSync(join(home, '.profile'), 'PATH="$HOME/bin:$PATH"\n');
    return home;
  }
  const start = (ssh: object = {}) =>
    agentWithHost({ sandbox: 'real', accepted: false, before: account, ssh });
  const homeOf = async ({ t, id }: Awaited<ReturnType<typeof agentWithHost>>) =>
    (await t.client.hosts.get({ id })).capabilities?.folders?.home;
  /** What a run gets when it reads the keys of the account that it works in. */
  async function reads(s: Awaited<ReturnType<typeof agentWithHost>>, home: string) {
    await s.t.load([shell(`cat ${home}/.ssh/id`), done]);
    const { runId } = await s.send(await s.session(), 'Read the key');
    await s.t.waitForRun(runId);
    return s.calls(runId);
  }
  const denied = [expect.objectContaining({ status: 'denied' })];

  it('R5348: is asked again after an edit, before a run works there', async () => {
    const s = await start();
    expect(await reads(s, s.home)).toEqual(denied);
    const home = other();
    const { port } = await s.hosts.server({
      ...{ home, env: envOf(home) },
      hostKeys: [(s.fake as unknown as FakeSsh).hostKey],
    });
    const { value } = await s.t.client.hosts.update({ id: s.id, patch: { port } });
    expect([value.capabilities, value.sandbox]).toEqual([undefined, undefined]);
    expect(await reads(s, home)).toEqual(denied);
    expect(await homeOf(s)).toBe(home);
  });

  it('R5349: is asked again when a connection says another home folder', async () => {
    const env: Record<string, string> = {};
    const s = await start({ env });
    expect(await reads(s, s.home)).toEqual(denied);
    await s.t.client.hosts.disconnect({ id: s.id });
    const home = other();
    Object.assign(env, envOf(home), { HOME: home });
    expect(await reads(s, home)).toEqual(denied);
    expect(await homeOf(s)).toBe(home);
  });
});
