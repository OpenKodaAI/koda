import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, onTestFinished } from 'vitest';
import type { seedToolRun } from '../../src/core/db/testing';
import { createLibrary } from '../../src/core/skills/library';
import { createMaterializer } from '../../src/core/skills/materialize';
import { fixture, form, local } from '../../src/core/skills/testing';

export async function checkoutFixture(
  t: Parameters<typeof fixture>[0],
  { agentId, sessionId }: ReturnType<typeof seedToolRun>,
) {
  const f = fixture(t);
  onTestFinished(() => f.close());
  const root = join(f.out.path, 'work');
  mkdirSync(root);
  f.sessions.set(sessionId, { root, runtime: 'codex' });
  const family = join(root, '.agents', 'skills');
  const dir = join(family, 'koda-plan');
  const spec = join(dir, 'SKILL.md');
  const lib = createLibrary(f.deps);
  const cli = createMaterializer(lib);
  const skill = (await lib.service.create({ form: form('plan', agentId) }, local)).value;
  const lease = await cli.materialize(agentId, sessionId);
  expect(existsSync(spec)).toBe(true);
  const edits = join(root, '.koda', 'skill-edits', '.agents');
  return { t, f, root, dir, spec, family, skill, lease, cli, lib, edits, sessionId, agentId };
}
