import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { makeSshKey, startFakeSsh, type FakeSsh } from '../../../../test/fake-ssh';
import { hasPowerShell, windowsName, windowsSystem } from '../../hosts/posix/testing';
import { call, done, shell, withHostAgent } from './m10-host-agent-fixture';
import { POLL, turn } from './m4-fixture';

/**
 * A run on a Windows host in the composed Core (L24b §5.30), with the scripts of the second tier in
 * PowerShell 7. The file transfer of the fake server knows no drive, so files are read and written
 * by the suites of the driver and of the workspace.
 */

const key = makeSshKey();
let system: Awaited<ReturnType<typeof windowsSystem>>;
let fake: FakeSsh;
beforeAll(async () => {
  if (!hasPowerShell) return;
  system = await windowsSystem('powershell');
  const { home, env, serve } = system;
  fake = await startFakeSsh({
    ...{ users: { ada: { keys: [key.publicKey] } }, home, env },
    ident: 'OpenSSH_for_Windows_9.5',
    handlers: [serve],
  });
});
afterAll(async () => {
  await fake?.close();
  await system?.close();
});

const agentWithHost = withHostAgent(
  () => startFakeProviderServer([...defaultRoutes]),
  () => ({
    key,
    server: {
      ...{ host: fake.host, port: fake.port, hostKey: fake.hostKey, link: fake.link },
      ...{ home: windowsName(system.home), here: system.home },
    },
  }),
);

describe.runIf(hasPowerShell)('a Windows host', () => {
  it(
    'L24b §5.30: is known as one, and an agent works in its folder there',
    { timeout: 240_000 },
    async () => {
      const { t, id, folder, session, send, results, calls, audit } = await agentWithHost();
      const { capabilities, platform } = await t.client.hosts.get({ id });
      expect(platform).toBe('windows');
      expect(capabilities).toMatchObject({
        folders: { home: windowsName(system.home) },
        sandbox: { mechanism: null, reasonKey: 'guardrails.sandbox.reason.host_unsupported' },
        windows: { driver: 'powershell', gitCredential: 'env', durableTerminals: false },
      });
      await t.load([
        shell('(Get-Location).Path; "temp $env:TEMP"; "said" | Out-File said.txt'),
        turn([call('shell', { command: 'Get-Content ../../../.ssh/id_rsa' })]),
        done,
      ]);
      mkdirSync(join(system.home, '.ssh'), { recursive: true });
      const { runId } = await send(await session(), 'Look around');
      await expect
        .poll(
          async () => {
            t.clock.advance(0);
            // Whatever is not plain words asks, as in the PowerShell of this computer (L09 §5.7).
            const open = t.db.prepare("select id from approvals where state = 'pending'").pluck();
            const [approvalId] = open.all() as `apr_${string}`[];
            if (approvalId) await t.client.approvals.answer({ approvalId, answer: 'allow-once' });
            return t.db.prepare('select status from runs where id = ?').pluck().get(runId);
          },
          { ...POLL, timeout: 90_000 },
        )
        .toBe('completed');
      expect(calls(runId)).toMatchObject([{ status: 'done' }, { status: 'done' }]);
      const said = await results();
      expect(said).toContain('temp Z:');
      expect(said).toContain(`koda-${runId}`);
      expect(readFileSync(join(folder, 'said.txt'), 'utf8').trim()).toBe('said');
      expect(audit()[0]).toMatchObject({ hostId: id, runId, exitCode: 0 });

      // Our folder is there until the host is forgotten.
      expect(readdirSync(join(system.home, '.koda', 'n'))).toHaveLength(1);
      const { value } = await t.client.hosts.forget({ id });
      expect(value).toMatchObject({ removed: true });
      expect(existsSync(join(system.home, '.koda'))).toBe(false);
      expect(existsSync(folder)).toBe(true);
    },
  );
});
