import { Server as NetServer } from 'node:net';
import { Server as TlsServer } from 'node:tls';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { createInProcessClient } from '../api';
import { loadHostArgs } from '../kernel';
import { tempDir } from '../kernel/testing';
import { productionPorts } from './runtime';
import { startServe } from './serve';

afterEach(() => vi.restoreAllMocks());

const everywhere = '0.0.0.0:17317';
const flags = [
  [],
  ['--listen', everywhere],
  ['--listen', '[::]:17317'],
  ['--listen', everywhere, '--dev-attach', '--i-know'],
  ['--listen', '192.0.2.7:17317', '--dev-attach', '--i-know'],
  ['--reach', 'lan'],
  ['--no-tls'],
  ['--safe-mode'],
];
const variables = [
  {},
  {
    HOST: '0.0.0.0',
    PORT: '17317',
    KODA_LISTEN: everywhere,
    KODA_REMOTE_REACH: 'lan',
    KODA_REMOTE_BIND: '0.0.0.0',
    KODA_REMOTE_TLS: '0',
    KODA_INSECURE: '1',
    NODE_TLS_REJECT_UNAUTHORIZED: '0',
  },
];

it('L24 AC 1: no flag and no variable of the environment moves the server off this computer', async () => {
  const dir = tempDir('koda-exposure-');
  onTestFinished(dir.cleanup);
  const passphrase = 'exposure test phrase';
  const listen = vi.spyOn(NetServer.prototype, 'listen');
  const outcomes: string[] = [];
  let first = true;
  for (const extra of flags)
    for (const variable of variables) {
      const env = { KODA_TEST_HOOKS: '1', ...variable };
      const argv = ['serve', '--data-dir', dir.path, '--log-level', 'error', ...extra];
      listen.mockClear();
      let serving: Awaited<ReturnType<typeof startServe>> | undefined;
      try {
        const args = loadHostArgs(argv, { platform: 'linux', home: dir.path, env });
        const { ports } = productionPorts(argv, args.config, env);
        serving = await startServe(args.config, args.serve, ports);
        const client = createInProcessClient(serving.core);
        if (first) {
          await client.vault.setup({ method: 'passphrase', passphrase });
          await client.remote.configure({ port: 17_318 });
          await client.remote.enable({});
        } else await client.vault.unlock({ passphrase });
        first = false;
        await expect
          .poll(async () => (await client.remote.status({})).state)
          .toBe(extra.includes('--safe-mode') ? 'off' : 'listening');
        outcomes.push('open');
      } catch (error) {
        const { code } = toKodaError(error);
        expect(code).toBe('core.invalid_config');
        outcomes.push(code);
      } finally {
        for (const [index, call] of listen.mock.calls.entries()) {
          const server = listen.mock.contexts[index] as unknown;
          const [target] = call as unknown as [{ host?: string } | undefined];
          expect(server).not.toBeInstanceOf(TlsServer);
          expect(['127.0.0.1', '::1']).toContain(target?.host);
        }
        await serving?.stop();
      }
    }
  expect(new Set(outcomes)).toEqual(new Set(['open', 'core.invalid_config']));
}, 60_000);
