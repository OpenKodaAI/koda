import { readFile, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * L28 AC 12 (provider-net half): `FakeLanguageModel` cannot reach a release bundle. Production code
 * never imports the fake model or the AI SDK's test mocks (they are injected through
 * `ProviderNetDeps.testModels`), and every use of the injected factory sits behind
 * `__KODA_TEST_HOOKS__`, which release builds define as `false` so the branch is dropped.
 */

const ROOT = resolve(import.meta.dirname, '../../..');

async function sources(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await sources(path)));
    else if (/\.tsx?$/.test(entry.name) && !/\.(test|ssh|ssh-win)\.tsx?$/.test(entry.name))
      out.push(path);
  }
  return out;
}

/** Helpers that only tests import. */
const TEST_ONLY = new Set([
  'src/core/hosts/windows/testing-real.ts',
  'src/core/provider-net/testing.ts',
  'src/core/usage/testing-ledger.ts',
]);

describe('no fake model in production code (L28 §5.2)', () => {
  it('L28 AC 12: no production source imports the fake model or ai/test', async () => {
    const offenders: string[] = [];
    for (const file of await sources(resolve(ROOT, 'src'))) {
      const rel = relative(ROOT, file).replaceAll('\\', '/');
      if (TEST_ONLY.has(rel)) continue;
      const text = await readFile(file, 'utf8');
      if (/from\s+['"][^'"]*(test\/fake-model|ai\/test)['"]/.test(text)) offenders.push(rel);
      if (/from\s+['"](\.\/testing|[./]+testing-ledger)['"]/.test(text)) offenders.push(rel);
      if (
        /\bFakeLanguageModel\b|\bMockLanguageModelV\d\b/.test(
          text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''),
        )
      )
        offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it('L28 AC 12: every use of the injected test model factory is behind __KODA_TEST_HOOKS__', async () => {
    for (const name of ['sdk.ts', 'index.ts']) {
      const text = await readFile(resolve(import.meta.dirname, name), 'utf8');
      const uses = text
        .split('\n')
        .filter((line) => /\btestModels\b/.test(line) && /deps\./.test(line));
      expect(uses.length, name).toBeGreaterThan(0);
      for (const line of uses)
        expect(line, `${name}: ${line.trim()}`).toContain('__KODA_TEST_HOOKS__');
    }
  });

  it('L28 AC 12: every use of the scripted player (R125) is behind __KODA_TEST_HOOKS__', async () => {
    for (const name of ['sdk.ts', 'index.ts', '../api/compose/provider-net.ts']) {
      const text = await readFile(resolve(import.meta.dirname, name), 'utf8');
      const uses = text
        .split('\n')
        .filter((line) => /\b(deps\.scripted|createScriptedModels\()/.test(line));
      expect(uses.length, name).toBeGreaterThan(0);
      for (const line of uses)
        expect(line, `${name}: ${line.trim()}`).toContain('__KODA_TEST_HOOKS__');
    }
  });

  it('reads KODA_TEST_PROVIDER_BASE only in test builds', async () => {
    const text = await readFile(resolve(import.meta.dirname, 'index.ts'), 'utf8');
    const gate = /function testBaseOf[\s\S]*?\n}/.exec(text)?.[0] ?? '';
    expect(gate).toContain('if (!__KODA_TEST_HOOKS__');
    expect(text).toMatch(/const testBase = testBaseOf\(deps\.testBase\);/);
    expect(text.match(/deps\.testBase/g)).toHaveLength(1);
  });
});
