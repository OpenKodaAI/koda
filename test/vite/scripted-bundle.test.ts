import { isAbsolute, resolve } from 'node:path';
import { build, type Rollup } from 'vite';
import { describe, expect, it } from 'vitest';
import { SCRIPTED_MODEL_SENTINEL } from '../../src/core/provider-net/scripted/registry';
import { testHooksDefine } from '../../vite.shared';

/**
 * L28 AC 12 for the Core's scripted player and fixture tools (R125): built the way
 * `electron.vite.config.ts` builds the Core, a release build (`__KODA_TEST_HOOKS__ = false`) drops
 * both by dead-code elimination, while a test build keeps them. The entry is the compose step that
 * creates the player and the one that registers the fixture tools; packages stay external, so the
 * check is about Koda's own modules and runs in seconds.
 */

const ROOT = resolve(import.meta.dirname, '../..');
const TEST_PATHS = [
  'test.fakeModel.load',
  'test.fakeModel.calls',
  'test.crash',
  'abortAfterChunks',
  'KODA_TEST_CODE_PICKER',
  'koda-echo:',
  'contract-repo',
];
const ENTRIES = {
  host: resolve(ROOT, 'src/core/host/node-entry.ts'),
  fileHost: resolve(ROOT, 'src/core/api/compose/file-host.ts'),
  launch: resolve(ROOT, 'src/core/terminals/launch.ts'),
  router: resolve(ROOT, 'src/core/api/router.ts'),
  renderer: resolve(ROOT, 'src/renderer/src/services/procedures.ts'),
  net: resolve(ROOT, 'src/core/api/compose/provider-net.ts'),
  tools: resolve(ROOT, 'src/core/api/compose/tools.ts'),
};

async function bundle(
  testHooks: boolean,
  entries: Record<string, string> = ENTRIES,
): Promise<string> {
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    root: ROOT,
    resolve: { alias: { '@koda/contracts': resolve(ROOT, 'src/contracts') } },
    define: testHooksDefine(testHooks),
    build: {
      write: false,
      ssr: true,
      minify: false,
      target: 'node22',
      rollupOptions: {
        input: entries,
        // Packages and Node built-ins are not what this checks. Koda's own modules are relative
        // or, once resolved, absolute: `C:\…` on Windows, so not a `/` prefix test.
        external: (id) => !id.startsWith('.') && !isAbsolute(id) && !id.startsWith('@koda/'),
      },
    },
  });
  const outputs = (Array.isArray(out) ? out : [out]) as Rollup.RollupOutput[];
  return outputs
    .flatMap((o) => o.output)
    .map((chunk) => (chunk.type === 'chunk' ? chunk.code : ''))
    .join('\n');
}

describe('test-only Core code is not in a release build (L28 AC 12, R125)', () => {
  it('a release build omits test procedures, the scripted player and fixture tools', async () => {
    const code = await bundle(false);
    for (const path of TEST_PATHS) expect(code.includes(path), path).toBe(false);
    expect(code).not.toContain(SCRIPTED_MODEL_SENTINEL);
    expect(code).not.toContain('fixture_send');
  }, 120_000);

  it('a test build has both (the check would see them)', async () => {
    const code = await bundle(true);
    for (const path of TEST_PATHS) expect(code.includes(path), path).toBe(true);
    expect(code).toContain(SCRIPTED_MODEL_SENTINEL);
    expect(code).toContain('fixture_send');
  }, 120_000);
});

it.each([false, true])(
  'L28 AC 12: desktop test environment names match the build mode (%s)',
  async (testHooks) => {
    const code = await bundle(testHooks, { supervisor: resolve(ROOT, 'src/main/child-env.ts') });
    for (const name of ['KODA_TEST_PROVIDER_BASE', 'KODA_FAULTS', 'CFFIXED_USER_HOME'])
      expect(code.includes(name), name).toBe(testHooks);
    expect(code).toContain('XDG_CONFIG_HOME');
    // R4499: a headed browser of a release needs it too.
    expect(code).toContain('XAUTHORITY');
  },
);
