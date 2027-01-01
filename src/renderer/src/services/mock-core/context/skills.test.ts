import { expect, it } from 'vitest';
import { createMockCore, fixtureId } from '..';
import { fileUpload, installCrypto } from './test-files';
installCrypto();
const agentId = fixtureId('agt', 'nova');
const fixture = () => createMockCore({ params: new URLSearchParams('live=off') });
const form = {
  name: 'summarize-notes',
  description: 'Use for text notes',
  title: 'Summarize notes',
  instructions: 'Read notes.',
  scope: 'global' as const,
  tools: [],
  files: [],
};
it('L12 AC 7: rejects stale saves and restores the exact historical file', async () => {
  const core = fixture(),
    s = core.client.skills;
  const upload = await fileUpload(core, 'guide.txt', 'abc');
  const {
    value: { id },
  } = await s.create({
    form: { ...form, files: [{ name: upload.name, sizeBytes: 3 }] },
    files: [upload],
  });
  expect(await s.file({ id, path: 'guide.txt' })).toEqual({ text: 'abc' });
  await s.update({ id, baseVersion: 1, form });
  await expect(s.update({ id, baseVersion: 1, form })).rejects.toMatchObject({
    code: 'db.conflict',
  });
  await expect(s.file({ id, path: 'guide.txt' })).rejects.toMatchObject({
    code: 'skill.file_not_found',
  });
  expect((await s.restoreVersion({ id, version: 1 })).value.version).toBe(3);
  expect(await s.file({ id, path: 'guide.txt' })).toEqual({ text: 'abc' });
  expect((await s.get({ id })).versions).toHaveLength(3);
  await s.delete({ id });
  await expect(s.get({ id })).rejects.toMatchObject({ code: 'skill.not_found' });
  await s.restore({ id });
  expect((await s.get({ id })).version).toBe(3);
  core.dispose();
});
it('L12 AC 13: protects shipped skills, checks scope collisions, and disables a copied global for the recipient', async () => {
  const core = fixture(),
    s = core.client.skills;
  const builtins = await s.list({ scope: 'built-in' });
  expect(builtins.items.length).toBeGreaterThan(0);
  await expect(s.delete({ id: builtins.items[0]!.id })).rejects.toMatchObject({
    code: 'skill.built_in_read_only',
  });
  const {
    value: { id },
  } = await s.create({ form });
  const placement = { scope: 'agent' as const, agentId };
  await expect(s.create({ form: { ...form, ...placement } })).rejects.toMatchObject({
    code: 'skill.name_taken',
  });
  const { value: copy } = await s.copy({ id, placement, title: 'My guide', suffix: 'nova' });
  expect((await s.effective({ agentId })).some((x) => x.skill.id === id)).toBe(false);
  expect((await s.usage({ id: copy.id })).agentIds).toContain(agentId);
  await s.setEnabled({ agentId, skillId: id, enabled: true });
  expect((await s.effective({ agentId })).some((x) => x.skill.id === id)).toBe(true);
  const { value: dup } = await s.duplicate({ id });
  expect((await s.move({ id: dup.id, placement })).value.agentId).toBe(agentId);
  core.dispose();
});
it('L12 AC 14: round-trips reviewable script bytes, pins review to one window, and requires explicit trust', async () => {
  const core = fixture(),
    s = core.client.skills;
  const upload = await fileUpload(core, 'notes.sh', 'echo notes');
  const {
    value: { id },
  } = await s.create({
    form: { ...form, files: [{ name: upload.name, sizeBytes: upload.sizeBytes }] },
    files: [upload],
  });
  await s.export({ ids: [id] });
  const grant = (await core.client.app.pickGrants({ kind: 'file' })).value.grants[0]!;
  const { value: review } = await s.importStage({ grant });
  expect(review.skills[0]?.files[0]).toMatchObject({ text: 'echo notes', script: true });
  const pick = {
    name: form.name,
    placement: { scope: 'global' as const },
    rename: 'copy-1',
    trustScripts: false,
  };
  const input = { importId: review.importId, picks: [pick] };
  await expect(core.connect().skills.importCommit(input)).rejects.toMatchObject({
    code: 'import.expired',
  });
  await expect(s.importCommit({ ...input, picks: [pick, pick] })).rejects.toMatchObject({
    code: 'import.invalid',
  });
  const imported = (await s.importCommit(input)).value[0]!;
  expect(imported.scriptsTrusted).toBe(false);
  expect((await s.trustScripts({ id: imported.id, version: 1 })).value.scriptsTrusted).toBe(true);
  await expect(s.importCommit(input)).rejects.toMatchObject({ code: 'import.expired' });
  await expect(
    s.resolveExternalEdit({ skillId: id, root: 'empty', accept: false }),
  ).rejects.toMatchObject({ code: 'skill.not_found' });
  core.dispose();
});

it.each(['toggle', 'copy'])(
  'L10 AC 4: %s invalidates a pending agent form exactly once',
  async (action) => {
    const core = fixture();
    const { skills, agents } = core.client;
    const other = core.connect();
    const { value: a } = await skills.create({ form });
    const { value: b } = await skills.create({ form: { ...form, name: 'review-notes' } });
    const { id, rev } = await other.agents.get({ id: agentId });
    const placement = { scope: 'agent' as const, agentId };
    const patch = { disabledSkills: [b.name] };
    const toggle = () => skills.setEnabled({ agentId, skillId: a.id, enabled: false });
    if (action === 'copy')
      await skills.copy({ id: a.id, placement, title: 'Local notes', suffix: 'my' });
    else await toggle();
    await expect(other.agents.update({ id, rev, patch })).rejects.toMatchObject({
      code: 'db.conflict',
    });
    await toggle();
    expect(await agents.get({ id })).toMatchObject({ rev: rev + 1, disabledSkills: [a.name] });
    const updated = await other.agents.update({ id, rev: rev + 1, patch });
    expect(updated.value).toMatchObject({ rev: rev + 2, ...patch });
    const renamed = { ...form, name: 'updated-guide' };
    await skills.update({ id: b.id, baseVersion: 1, form: renamed });
    expect(await agents.get({ id })).toMatchObject({
      rev: rev + 3,
      disabledSkills: [renamed.name],
    });
    await skills.delete({ id: b.id });
    expect(await agents.get({ id })).toMatchObject({ rev: rev + 4, disabledSkills: [] });
    await skills.restore({ id: b.id });
    expect(await agents.get({ id })).toMatchObject({
      rev: rev + 5,
      disabledSkills: [renamed.name],
    });
    await skills.move({ id: b.id, placement });
    expect(await agents.get({ id })).toMatchObject({ rev: rev + 6, disabledSkills: [] });
    core.dispose();
  },
);
