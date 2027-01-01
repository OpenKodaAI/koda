import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../../src/core/db/testing';
import { createProcesses } from '../../../src/core/processes';
import { buildChildEnv, isListedEnvName, isNeverPassed } from '../../../src/core/secrets';
import { assertCanaryFreeSync, makeCanary } from '../../canaries';

it.each(['clean', 'argv', 'environment'])('L28 AC 9: scan the child dump (%s)', async (mode) => {
  const t = migratedTestDb();
  onTestFinished(t.close);
  const { spawner } = createProcesses({
    ...t,
    bootId: 'fixture',
    envPolicy: { isAllowedName: (name) => isListedEnvName(name) && !isNeverPassed(name) },
  });
  const marker = makeCanary();
  const env = buildChildEnv({
    platform: process.platform,
    consumer: 'agent-shell',
    source: { LANG: 'C', KODA_PARENT_MARKER: marker },
    set: { KODA_RUN: mode === 'environment' ? marker : 'fixture' },
  });
  const child = await spawner.spawn({
    owner: 'tool',
    runId: null,
    stepId: null,
    command: process.execPath,
    args: [join(import.meta.dirname, 'index.mjs'), mode === 'argv' ? marker : 'ok'],
    cwd: t.dir,
    env,
    sandboxed: false,
  });
  expect((await child.exited).exitCode).toBe(0);
  const dump = readFileSync(join(t.dir, 'child.json'), 'utf8');
  expect(dump.includes('"LANG":"C"')).toBe(true);
  const scan = () =>
    assertCanaryFreeSync({ markers: [marker], roots: [t.dir], payloads: [t.sink.records] });
  if (mode === 'clean') scan();
  else expect(scan).toThrow('L28 I2: synthetic marker in file');
});
