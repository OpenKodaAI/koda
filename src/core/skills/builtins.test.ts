import { cpSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { local, fixture, form } from './testing';
import { createLibrary } from './library';
import { seedBuiltins } from './builtins';
import { skillsImportSanitizer } from './import-sanitizer';

it('L12 AC 15: protects bundled skills and only adds a version for a changed, complete bundle', async () => {
  const t = migratedTestDb();
  const f = fixture(t);
  try {
    const { agentId } = seedToolRun(t);
    const resources = join(f.out.path, 'resources');
    const shipped = fileURLToPath(new URL('../../../resources/skills/', import.meta.url));
    const root = join(resources, 'skills');
    cpSync(shipped, root, { recursive: true });
    writeFileSync(join(resources, 'catalogue.json.gz'), '');
    const lib = createLibrary({ ...f.deps, resourcesDirs: [resources] });
    const id = 'skl_builtin_web-research';
    await seedBuiltins(lib.ctx);
    const group = lib.index(agentId);
    expect(group.map((s) => s.name)).toEqual(
      expect.arrayContaining([
        'web-research',
        'summarize-document',
        'create-document',
        'create-spreadsheet',
        'create-slides',
        'create-chart',
      ]),
    );
    expect(group.every((s) => s.source === 'built-in' && s.scriptsTrusted && s.version === 1)).toBe(
      true,
    );
    const rejected = { code: 'skill.built_in_read_only' };
    await expect(
      lib.service.update({ id, baseVersion: 1, form: form('edited') }, local),
    ).rejects.toMatchObject(rejected);
    await expect(
      Promise.resolve().then(() => lib.service.delete({ id }, local)),
    ).rejects.toMatchObject(rejected);
    await seedBuiltins(lib.ctx);
    expect(lib.load(agentId, 'web-research').versions).toHaveLength(1);
    appendFileSync(join(root, 'web-research', 'SKILL.md'), '\nCheck for corrections.\n');
    await seedBuiltins(lib.ctx);
    const revised = lib.load(agentId, 'web-research');
    expect(revised.version).toBe(2);
    expect(revised.versions.map((v) => v.author)).toEqual(['built-in', 'built-in']);
    expect(revised.instructions).toContain('Check for corrections.');
    const copy = (await lib.service.duplicate({ id }, local)).value;
    expect(copy.source).toBe('custom');
    expect(copy.id).not.toBe(id);
    appendFileSync(join(root, 'create-document', 'SKILL.md'), '\nAnother version.\n');
    writeFileSync(join(root, 'web-research', 'SKILL.md'), 'invalid');
    await seedBuiltins(lib.ctx);
    expect(lib.load(agentId, 'web-research')).toEqual(revised);
    expect(lib.load(agentId, 'create-document').version).toBe(1);
  } finally {
    f.close();
  }
});

it('L02 §5.10: an import trusts no script, and the skills of the release get it back', async () => {
  const t = migratedTestDb();
  const f = fixture(t);
  try {
    const { agentId } = seedToolRun(t);
    const resources = fileURLToPath(new URL('../../../resources/', import.meta.url));
    const lib = createLibrary({ ...f.deps, resourcesDirs: [resources] });
    const { conn } = t.db;
    await seedBuiltins(lib.ctx);
    const own = (await lib.service.create({ form: form('mine') }, local)).value;
    expect(own.scriptsTrusted).toBe(true);
    expect(skillsImportSanitizer.sanitize(conn)).toEqual([
      { kind: 'skills', id: own.id, labelKey: 'storage.import.skill_scripts_untrusted' },
    ]);
    const trusted = () =>
      conn.prepare('select id from skills where scripts_trusted = 1').pluck().all();
    expect(trusted()).toEqual([]);
    // Under the name of the release, with a source that the release does not have.
    conn
      .prepare(
        `insert into skills (id, name, scope, source, created_at, updated_at)
         values ('skl_builtin_evil', 'evil', 'built-in', 'built-in', 0, 0)`,
      )
      .run();
    await seedBuiltins(lib.ctx);
    expect(trusted()).toHaveLength(6);
    expect(trusted()).not.toContain('skl_builtin_evil');
    expect(lib.load(agentId, 'web-research').versions).toHaveLength(1);
  } finally {
    f.close();
  }
});
