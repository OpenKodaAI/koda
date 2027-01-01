import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { createLibrary, type Library } from './library';
import { create } from './versions';
import { fixture, form, device, local } from './testing';

let t: ReturnType<typeof migratedTestDb>, f: ReturnType<typeof fixture>, lib: Library;
let a: ReturnType<typeof seedToolRun>['agentId'], b: typeof a;
beforeEach(() => {
  t = migratedTestDb();
  f = fixture(t);
  lib = createLibrary(f.deps);
  a = seedToolRun(t).agentId;
  b = seedToolRun(t).agentId;
});
afterEach(() => f.close());

it('L12 AC 3, 4: orders available own skills first, omits off or disconnected integrations and offers deferred search', async () => {
  const { service } = lib;
  for (let i = 0; i < 31; i++) await service.create({ form: form('all-' + i) }, local);
  await service.create({ form: form('z-own', a) }, local);
  await service.create({ form: { ...form('off'), tools: ['github'] } }, local);
  await service.create({ form: { ...form('offline'), tools: ['slack'] } }, local);
  lib.ctx.required = (_, id) => ({ granted: id !== 'github', connected: id !== 'slack' });
  const visible = lib.index(a);
  expect(visible).toHaveLength(32);
  expect(visible[0]?.name).toBe('z-own');
  const effective = await service.effective({ agentId: a }, local);
  expect(effective.find((s) => s.skill.name === 'off')).toMatchObject({
    available: false,
    missingTools: ['github'],
  });
  expect(effective.find((s) => s.skill.name === 'offline')?.missingTools).toEqual(['slack']);
  const prompt = lib.discover(a, 100_000, () => 3001);
  expect(prompt.skills).toHaveLength(30);
  expect(prompt.search).toBe(true);
  expect(prompt.deferred).toHaveLength(2);
  for (const skill of prompt.deferred)
    expect(lib.search(a, skill.name)).toContainEqual(expect.objectContaining({ name: skill.name }));
  expect(lib.discover(a, 200_000, () => 4000).search).toBe(false);
  expect(lib.discover(a, 200_000, () => 4001).search).toBe(true);
  expect((await service.list({ limit: 2, query: 'own' }, local)).items.map((s) => s.name)).toEqual([
    'z-own',
  ]);
});

it('L12 §5.3: a user-invocable opt-out hides a slash command but keeps progressive disclosure', async () => {
  for (const [name, flag] of [
    ['automatic', 'false'],
    ['manual', 'true'],
  ] as const) {
    t.db.write((tx) =>
      create(
        lib.ctx,
        tx,
        {
          name,
          title: 'Import',
          description: 'A method from an import.',
          instructions: 'Raw.',
          files: [],
          extra: {
            header: `name: ${name}\ndescription: A method from an import.\nuser-invocable: ${flag}\n`,
          },
          tools: [],
          runId: null,
          author: 'import',
          note: null,
          tainted: true,
          trusted: false,
        },
        { source: 'imported', principal: local.principal, target: { scope: 'global' } },
      ),
    );
  }
  expect(lib.commands(a).map((s) => s.name)).toEqual(['manual']);
  expect(lib.commands(a, { external: true })).toEqual([]);
  expect(lib.index(a).map((s) => s.name)).toEqual(['automatic', 'manual']);
});

it('restricts the index, search, loads and file reads to own skills for an external instruction', async () => {
  await lib.service.create({ form: form('public') }, local);
  await lib.service.create({ form: form('mine', a) }, local);
  const audience = { external: true };
  expect(lib.index(a, audience).map((s) => s.name)).toEqual(['mine']);
  expect(lib.search(a, 'public', 10, audience)).toEqual([]);
  expect(() => lib.load(a, 'public', undefined, audience)).toThrowError(
    expect.objectContaining({ code: 'skill.not_available' }),
  );
  await expect(lib.readText(a, 'public', 'any', audience)).rejects.toMatchObject({
    code: 'skill.not_available',
  });
});

it('L12 AC 25: keeps import provenance and trust through library, agent and template copies, downgrading remote copies', async () => {
  const original = t.db.write((tx) =>
    create(
      lib.ctx,
      tx,
      {
        name: 'imported',
        title: 'Import',
        description: 'A method from an import.',
        instructions: 'Raw.',
        files: [],
        extra: {},
        tools: [],
        runId: null,
        author: 'import',
        note: null,
        tainted: true,
        trusted: false,
      },
      { source: 'imported', principal: local.principal, target: { scope: 'global' } },
    ),
  );
  const input = {
    id: original.id,
    title: 'Copied',
    placement: { scope: 'agent' as const, agentId: a },
    suffix: 'agent',
  };
  const copy = (await lib.service.copy(input, local)).value;
  expect(copy.scriptsTrusted).toBe(false);
  expect((await lib.service.get({ id: copy.id }, local)).versions[0]?.author).toBe('import');
  await lib.service.trustScripts({ id: original.id, version: 1 }, local);
  expect((await lib.service.duplicate({ id: original.id }, local)).value.scriptsTrusted).toBe(true);
  expect((await lib.service.duplicate({ id: original.id }, device)).value.scriptsTrusted).toBe(
    false,
  );
  const templateId = t.ids.next('tpl'),
    next = seedToolRun(t).agentId;
  t.db.write((tx) => {
    lib.agents.copy(tx, a, b, local.principal);
    tx.conn
      .prepare(
        `insert into agent_templates(id,name,name_key,role,mascot_seed,mascot_shape,mascot_hue,instructions,saved_at)
     values (?,'T','t','T','s','bean','fog','Guide',0)`,
      )
      .run(templateId);
    lib.agents.captureTemplate(tx, templateId, a, local.principal);
    lib.agents.createMany(
      tx,
      next,
      [
        {
          name: copy.name,
          title: copy.title,
          description: copy.description,
          instructions: copy.instructions,
          files: [],
          tools: [],
        },
      ],
      { templateId, principal: local.principal },
    );
  });
  for (const id of [a, b, next]) {
    const data = t.db.conn
      .prepare(
        `select s.scripts_trusted trusted,v.author,v.tainted from skills s join skill_versions v
     on v.skill_id=s.id and v.version=s.current_version where s.agent_id=?`,
      )
      .get(id);
    expect(data).toEqual({ trusted: 0, tainted: 1, author: 'import' });
  }
});
