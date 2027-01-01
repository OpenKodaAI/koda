import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CATALOGUE, KodaError } from '@koda/contracts/errors';
import { buildCrashEnvelope, parseDsn } from '@koda/contracts/security/crash-envelope';
import { crashAddress } from '../../src/renderer/src/features/settings/sections/privacy/crash-address';
import { LEGS, type ContractBackend } from './transport';

/**
 * What a window without a computer around it gets of L27 §3 and L29 §3: the numbers, the state of
 * the reports, the example, and `core.no_host` where the system would have to ask.
 */

/**
 * The names in it, at every depth, with the kind of each value. Of a list the last one: that is the
 * place of the error, and the frames before it can be of Node, which have other names.
 */
function names(value: unknown): unknown {
  if (Array.isArray(value)) return value.slice(-1).map(names);
  if (typeof value !== 'object' || value === null) return typeof value;
  return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, names(inner)]));
}
const shape = (envelope: string) => {
  const [head, item, event, ...rest] = envelope.split('\n');
  expect(rest).toEqual(['']);
  expect(JSON.parse(item ?? '')).toMatchObject({ type: 'event', length: event?.length });
  const { contexts, ...facts } = names(JSON.parse(event ?? '')) as { contexts: { koda: object } };
  // A Core on a server has no Electron.
  const { electron: _, ...koda } = contexts.koda as { electron?: string };
  return [names(JSON.parse(head ?? '')), facts, { ...contexts, koda }];
};

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`diagnostics and removal on the ${leg.name} Core`, () => {
    let backend: ContractBackend | undefined;
    const client = () => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    beforeAll(async () => {
      backend = await leg.factory('empty');
    }, 30_000);
    afterAll(() => backend?.close());

    it('L29 AC 16: the reports are off, and their state follows the two settings', async () => {
      expect(await client().app.crashUploadStatus({})).toEqual({ enabled: false, queued: 0 });
      const set = (key: string, value: string | boolean) =>
        client().settings.set({ key: `diagnostics.crashUpload.${key}`, value });
      await set('endpoint', 'https://key@reports.example.com/1');
      await set('enabled', true);
      expect(await client().app.crashUploadStatus({})).toEqual({
        ...{ enabled: true, endpointHost: 'reports.example.com', queued: 0 },
      });
      await set('enabled', false);
    });

    it('L29 AC 16: the example is what the builder writes', async () => {
      const error = new KodaError('core.internal');
      error.stack = 'KodaError: core.internal\n    at startCore (/app/out/core/index.js:210:7)';
      const built = buildCrashEnvelope(
        {
          ...{ id: '01KFG8XQ00000000000000000A', at: 1, process: 'core', uptimeMs: 1 },
          safeMode: false,
          build: {
            ...{ version: '0.1.0', channel: 'dev', track: 'dev' },
            ...{ contractVersion: '0.12', schemaVersion: null },
          },
          system: { platform: 'linux', release: '6.1', arch: 'x64', node: '24.1.0' },
          fact: { kind: 'error', error, root: '/app' },
        },
        ERROR_CATALOGUE,
      );
      const { envelope } = await client().app.previewCrashEnvelope({});
      expect(shape(envelope)).toEqual(shape(built));
    });

    it('L29 §3: what a dialog of the system has to ask is refused without one', async () => {
      const noHost = { code: 'core.no_host' };
      await expect(
        client().app.exportDiagnostics({ destination: { pick: true }, includeCrashDumps: false }),
      ).rejects.toMatchObject(noHost);
      await expect(
        client().app.prepareRemoval({ wipeData: true, forgetHosts: false }),
      ).rejects.toMatchObject(noHost);
      expect((await client().system.info({})).safeMode).toBe(false);
    });

    it('L27 §3: tells the numbers, one frame at once, and takes a mark', async () => {
      const report = await client().diagnostics.perf({});
      expect(report.samples.length).toBeLessThanOrEqual(600);
      const stop = new AbortController();
      const live = await client().diagnostics.perfLive(
        { streamId: 'diagnostics-live' },
        { signal: stop.signal },
      );
      const first = await live[Symbol.asyncIterator]().next();
      expect(first.done).toBe(false);
      stop.abort();
      const mark = await client().diagnostics.mark({ name: 'interactive', atMs: 1 });
      expect(mark.value).toEqual({ ok: true });
    });
  });
}

it('L29 §5.9.2: the field of the address and the sender take the same addresses', () => {
  for (const text of [
    ...['https://abc123@sentry.example.com/1', 'https://abc123@example.com/glitch/tip/42/'],
    ...['http://key@127.0.0.1:9000/1', 'http://key@localhost/1', 'http://key@[::1]:80/1'],
    ...['sentry', 'https://sentry.example.com/1', 'https://key@sentry.example.com'],
    ...['https://key@sentry.example.com/shop', 'http://key@sentry.example.com/1'],
    ...['ftp://key@sentry.example.com/1', 'https://k-y@sentry.example.com/1'],
  ])
    expect(crashAddress(text) !== undefined, text).toBe(parseDsn(text) !== undefined);
});
