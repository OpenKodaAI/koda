import { beforeEach, afterEach, it, expect } from 'vitest';
import { runCommand, readQuery } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness } from '@/services/data/test-harness';
import { saveSkill } from './skill-commands';

const form = {
  title: 'Quality',
  name: 'quality',
  description: 'Use this to check work.',
  scope: 'global' as const,
  instructions: 'Check carefully.',
  files: [],
  tools: [],
};
beforeEach(() => {
  setDataLayerForTests(createHarness({ target: 'web' }).layer);
});
afterEach(() => setDataLayerForTests(undefined));
it('keeps the opened skill version through remote changes and restores a deleted skill', async () => {
  const first = await saveSkill(form);
  const next = await saveSkill({ ...form, title: 'Changed' }, first);
  expect(next.version).toBeGreaterThan(first.version);
  await expect(saveSkill(form, first)).rejects.toMatchObject({ code: 'db.conflict' });
  const { id } = first;
  await runCommand('skills.delete', { id });
  await runCommand('skills.restore', { id });
  expect(await readQuery('skills.get', { id })).toMatchObject({ id, title: 'Changed' });
});
