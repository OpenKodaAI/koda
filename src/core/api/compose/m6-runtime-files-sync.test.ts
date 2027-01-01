import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { fileDesktop, skillForm } from './m6-runtime-files-fixture';

const signal = new AbortController().signal;
async function setup(external = false) {
  const f = await fileDesktop(() => startFakeProviderServer([...defaultRoutes]));
  const skill = (
    await f.t.client.skills.create({ form: { ...skillForm, scope: 'agent', agentId: f.agentId } })
  ).value;
  const a = await f.turn(f.conversationId, 'codex', external);
  const root = join(a.cwd, '.agents', 'skills');
  const spec = join(root, 'koda-map-points', 'SKILL.md');
  const request = {
    agentId: f.agentId,
    sessionId: a.sessionId,
    hostId: null,
    runtime: 'codex',
    external,
  };
  const available = () => f.current().runtimeFiles.skillsSynced(request);
  return { ...f, ...a, skill, root, spec, request, available };
}

it('L07 §5.10, L12 §5.6: checks local capability without publishing or opening a checkout', async () => {
  const f = await setup();
  const count = f.t.db.prepare('select count(*) from skill_materializations').pluck();
  expect(f.available()).toBe(true);
  expect(existsSync(f.root)).toBe(false);
  expect(count.get()).toBe(0);
  const check = f.current().runtimeFiles.skillsSynced;
  expect(check({ ...f.request, runtime: 'native' })).toBe(false);
  expect(check({ ...f.request, hostId: 'remote' })).toBe(false);
  expect(check({ ...f.request, sessionId: f.k.ids.next('ses') })).toBe(false);
  expect(check({ ...f.request, agentId: f.k.ids.next('agt') })).toBe(false);
  const pointer = join(f.cwd, '.git');
  writeFileSync(pointer, 'gitdir: ../unverified');
  expect(f.available()).toBe(false);
  renameSync(pointer, pointer + '.disabled');
  expect(f.available()).toBe(true);
  mkdirSync(join(f.root, 'koda-map-points'), { recursive: true });
  writeFileSync(f.spec, 'user owned');
  expect(f.available()).toBe(false);
  expect(readFileSync(f.spec, 'utf8')).toBe('user owned');
  expect(count.get()).toBe(0);
});

it('L12 §5.6: rechecks the same live process, physical files, audience and receipt at dispatch', async () => {
  const f = await setup();
  const lease = f.start();
  await lease.beforeTurn(f.runId, signal);
  expect(f.available()).toBe(true);
  const check = f.current().runtimeFiles.skillsSynced;
  expect(check({ ...f.request, runtime: 'copilot' })).toBe(false);
  expect(check({ ...f.request, external: true })).toBe(false);
  const text = readFileSync(f.spec, 'utf8');
  writeFileSync(f.spec, text.replace('Label', 'Title'));
  expect(f.available()).toBe(false);
  await lease.afterTurn(f.runId);
  expect(f.available()).toBe(true);
  const genuine = f.t.db
    .prepare('select proof from skill_materializations where skill_id=?')
    .pluck()
    .get(f.skill.id);
  if (typeof genuine !== 'string') throw new Error('Expected an authenticated checkout');
  f.t.db
    .prepare("update skill_materializations set proof='forged' where skill_id=?")
    .run(f.skill.id);
  expect(f.available()).toBe(false);
  f.t.db
    .prepare('update skill_materializations set proof=? where skill_id=?')
    .run(genuine, f.skill.id);
  expect(f.available()).toBe(true);
  const folder = join(f.root, 'koda-map-points');
  renameSync(folder, folder + '.old');
  mkdirSync(folder);
  writeFileSync(f.spec, text);
  expect(f.available()).toBe(false);
  await lease.release();
  expect(readFileSync(f.spec, 'utf8')).toBe(text);
});

it('L12 AC 21: preflight and recheck both exclude library skills for an external run', async () => {
  const f = await setup(true);
  await f.t.client.skills.create({ form: { ...skillForm, name: 'owner-only', scope: 'global' } });
  const user = join(f.root, 'koda-owner-only');
  mkdirSync(user, { recursive: true });
  const marker = join(user, 'SKILL.md');
  writeFileSync(marker, 'untouched');
  expect(f.available()).toBe(true);
  const lease = f.start();
  await lease.beforeTurn(f.runId, signal);
  expect(f.available()).toBe(true);
  expect(f.t.db.prepare('select count(*) from skill_materializations').pluck().get()).toBe(1);
  expect(readFileSync(marker, 'utf8')).toBe('untouched');
  f.opts.valid = () => false;
  expect(f.available()).toBe(false);
  await expect(lease.afterTurn(f.runId)).rejects.toMatchObject({ code: 'guardrail.scope_race' });
});

it('L12 §5.6: stale audience cannot authorize dispatch before its checkout is retired', async () => {
  const f = await setup();
  const global = (
    await f.t.client.skills.create({ form: { ...skillForm, name: 'shared', scope: 'global' } })
  ).value;
  const lease = f.start();
  await lease.beforeTurn(f.runId, signal);
  expect(f.available()).toBe(true);
  // Simulate a committed settings change before notification and refresh.
  f.t.db
    .prepare('insert into agent_disabled_skills (agent_id,skill_id) values (?,?)')
    .run(f.agentId, global.id);
  expect(f.available()).toBe(false);
  await lease.afterTurn(f.runId);
  expect(f.available()).toBe(true);
  expect(existsSync(join(f.root, 'koda-shared'))).toBe(false);
  await lease.release();
});
