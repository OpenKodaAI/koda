import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { makeCanary } from '../canaries';
import { HeadlessCanaries } from './headless-canaries';
import { headlessScenario } from './headless-scenario';
import { keyForm } from './key-form';
import { realTransport, REAL_CORE_LEG } from './transport';

/**
 * The harness itself (L28 §5.4). The module suites run against the `mock` and `real` transports
 * of `test/contract/transport.ts`.
 */
describe('contract harness', () => {
  it('runs in Node and resolves @koda/contracts', () => {
    expect(CONTRACT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it.skipIf(!REAL_CORE_LEG)(
    'the real Core runs with a temp home: agent folders never land under the user’s ~/Koda',
    async () => {
      const backend = await realTransport('team');
      try {
        const home = backend.home;
        expect(home).toBeDefined();
        const page = await backend.client.agents.list({});
        expect(page.items.length).toBeGreaterThan(0);
        for (const row of page.items) {
          const agent = await backend.client.agents.get({ id: row.id });
          const rel = relative(home ?? '', agent.storage.outputDir);
          expect(rel.startsWith('..') || isAbsolute(rel), agent.storage.outputDir).toBe(false);
          expect(rel.split(/[\\/]/).slice(0, 2)).toEqual(['Koda', 'agents']);
        }
      } finally {
        await backend.close();
      }
    },
    30_000,
  );
});

async function expectLeak(verification: Promise<void>, location: 'file' | 'request' | 'payload') {
  const safe = await verification.then(
    () => false,
    (failure: unknown) =>
      failure instanceof Error &&
      // A file is told with its folder, for the one who reads the log.
      failure.message.replace(/(?<= in file) [\w-]+[/]canary\.bin$/, '') ===
        'L28 I2: synthetic marker in ' + location,
  );
  // A failing test must not echo any scenario bytes, even if the scanner is broken.
  expect(safe).toBe(true);
}

it.each(['stdout', 'stderr', 'reply', 'refused passphrase'] as const)(
  'L28 AC 9, I2: earlier inputs remain protected across a restart (%s)',
  async (sink) => {
    const root = await mkdtemp(join(tmpdir(), 'koda-i2-'));
    try {
      const guard = new HeadlessCanaries();
      const first = guard.nextParent();
      const next = guard.nextParent();
      expect(first !== next).toBe(true);
      const child = { spawnargs: [], stderr: new PassThrough(), stdout: new PassThrough() };
      guard.captureProcess(child);
      if (sink === 'refused passphrase') {
        const passphrase = makeCanary().slice(-5);
        guard.captureCalls([{ path: 'vault.setRecoveryPassphrase', input: { passphrase } }]);
        guard.captureReply(Buffer.from(passphrase));
      } else if (sink === 'reply') guard.captureReply(Buffer.from(first));
      else {
        child[sink].write(first.slice(0, 12));
        child[sink].end(first.slice(12));
      }
      await expectLeak(guard.verify(root, []), 'payload');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

describe.runIf(REAL_CORE_LEG)('L28 AC 9, I2: headless teardown', () => {
  it.each(['provider body', 'home file', 'wrong auth header', 'unclaimed form header'] as const)(
    'fails closed on a synthetic leak in a %s and still disposes the scenario',
    async (sink) => {
      const backend = await realTransport('empty');
      const { client, home, dataDir, provider } = backend;
      const passphrase = makeCanary();
      const marker = makeCanary();
      try {
        if (!provider || !home || !dataDir) throw new Error('missing disposable scenario');
        await client.vault.setup({ method: 'passphrase', passphrase });
        await keyForm(client, marker);
        if (sink === 'home file') {
          await writeFile(join(home, 'canary.bin'), Buffer.from(passphrase, 'utf16le'));
        } else {
          const auth = sink !== 'provider body';
          const header = sink === 'unclaimed form header' ? marker : passphrase;
          provider.requests.push({
            method: 'POST',
            path: '/v1/chat/completions',
            headers: auth ? { authorization: 'Bearer ' + header } : {},
            body: auth ? '' : Buffer.from('!' + marker).toString('base64'),
          });
        }
      } finally {
        await expectLeak(backend.close(), sink === 'home file' ? 'file' : 'request');
        expect(home && existsSync(home)).toBe(false);
        expect(dataDir && existsSync(dataDir)).toBe(false);
      }
    },
    30_000,
  );

  it('observes sensitive writes on a client reattached after reload', async () => {
    const scenario = await headlessScenario();
    try {
      const first = await scenario.start();
      first.drop();
      const second = await first.connect();
      const passphrase = makeCanary();
      await second.client.vault.setup({ method: 'passphrase', passphrase });
      await scenario.verify();
      scenario.provider.requests.push({
        method: 'POST',
        path: '/v1/chat/completions',
        headers: {},
        body: passphrase,
      });
      second.close();
    } finally {
      await expectLeak(scenario.close(), 'request');
    }
  }, 30_000);
});
