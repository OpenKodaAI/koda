import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KodaError } from '../kernel';
import { tempDir } from '../kernel/testing';
import { createKernelMeta } from '../db';
import { migratedTestDb } from '../db/testing';
import { fakeGitConfig, fakeHostBridge, fakeOsUser } from '../api/testing';
import { createGitConfig } from './host-sources';
import { NO_ACTIVE_RUNS, NO_AGENTS, NO_CONVERSATIONS } from './placeholders';
import { createLanguages } from './languages';
import { createSettings, type SettingsDeps } from './service';

/** The settings module with fake ports (L26 §5.3, §5.8, §5.9). */

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function setup(over: Partial<SettingsDeps> = {}) {
  const t = migratedTestDb();
  cleanups.push(() => t.close());
  const events: { name: string; payload: unknown }[] = [];
  const deps: SettingsDeps = {
    db: t.db,
    feed: t.feed,
    meta: createKernelMeta({ db: t.db, clock: t.clock }),
    clock: t.clock,
    logger: t.logger,
    emit: (name, payload) => events.push({ name, payload }),
    host: fakeHostBridge(),
    osUser: fakeOsUser(),
    gitConfig: fakeGitConfig(),
    // The folder rules (§5.8) check links and writability on this machine's file system.
    platform: process.platform,
    folders: { dataDir: join(t.dir, 'data'), logsDir: '/d/logs', crashDir: '/d/crash' },
    build: {
      version: '1.0.0',
      commit: null,
      buildDate: '2026-01-01T00:00:00.000Z',
      channel: 'dev',
      signingTrack: 'unsigned',
      updateMode: 'off',
      electron: null,
      chromium: null,
      node: '22.0.0',
      os: 'linux',
      arch: 'x64',
      schemaVersion: null,
    },
    agents: NO_AGENTS,
    conversations: NO_CONVERSATIONS,
    activeRuns: NO_ACTIVE_RUNS,
    ...over,
  };
  return {
    ...{ ...t, events, meta: deps.meta, service: createSettings(deps) },
    again: (more: Partial<SettingsDeps>) => createSettings({ ...deps, ...more }),
  };
}

async function failure(call: Promise<unknown>): Promise<KodaError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof KodaError) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

describe('onboarding (§4.1, §5.9)', () => {
  it('L26 AC 9: a fresh database is first run; completing is idempotent with the same landing', async () => {
    const { service, events } = setup();
    expect(await service.onboardingStatus()).toEqual({ firstRun: true });
    const first = await service.completeOnboarding({ skipped: false });
    const status = await service.onboardingStatus();
    expect(status).toEqual({
      firstRun: false,
      completedAt: '2026-01-01T00:00:00.000Z',
      skipped: false,
    });
    const second = await service.completeOnboarding({ skipped: false });
    expect(second.value.landing).toEqual(first.value.landing);
    expect(events.filter((e) => e.name === 'onboarding.completed')).toHaveLength(1);
  });

  it('L26 AC 11: lands in a DM with the lead, else the first agent, else /agents', async () => {
    const opened: string[] = [];
    const conversations = {
      openDm: (agentId: string) => {
        opened.push(agentId);
        return Promise.resolve({ id: 'cnv_01JF0000000000000000000001' });
      },
    };
    const lead = 'agt_01JF00000000000000000LEAD';
    const withLead = setup({
      agents: { ...NO_AGENTS, workspaceLead: () => Promise.resolve(lead) },
      conversations,
    });
    const landing = (await withLead.service.completeOnboarding({ skipped: false })).value.landing;
    expect(landing).toEqual({ kind: 'conversation', id: 'cnv_01JF0000000000000000000001' });
    expect(opened).toEqual([lead]);

    const first = 'agt_01JF0000000000000000FIRST';
    const noLead = setup({
      agents: { ...NO_AGENTS, firstAgent: () => Promise.resolve(first) },
      conversations,
    });
    await noLead.service.completeOnboarding({ skipped: false });
    expect(opened).toEqual([lead, first]);

    const empty = setup();
    expect((await empty.service.completeOnboarding({ skipped: false })).value.landing).toEqual({
      kind: 'route',
      path: '/agents',
    });
  });

  it('a skipped onboarding lands on the landingPage route', async () => {
    const { service } = setup();
    await service.set({ key: 'landingPage', value: 'tasks' }, 'local-desktop');
    expect((await service.completeOnboarding({ skipped: true })).value.landing).toEqual({
      kind: 'route',
      path: '/tasks',
    });
    expect(await service.onboardingStatus()).toMatchObject({ firstRun: false, skipped: true });
  });
});

describe('workspace folder (§5.8)', () => {
  it('L26 AC 15: changing workspaceFolder while a run is active is a precondition failure', async () => {
    const home = tempDir();
    cleanups.push(home.cleanup);
    const { service } = setup({ activeRuns: { count: () => 1 } });
    const error = await failure(
      service.set({ key: 'workspaceFolder', value: join(home.path, 'Koda2') }, 'local-desktop'),
    );
    expect(error.code).toBe('settings.precondition');
  });

  it('L26 AC 29: with main reporting the login item absent at boot, launchAtLogin reads false', async () => {
    let openAtLogin: boolean | null = true;
    const host = fakeHostBridge({
      'os.setLoginItem': () => ({ ok: true, method: 'login-item' }),
      'os.getLoginItem': () => ({ openAtLogin }),
    });
    const { service } = setup({ host });
    await service.set({ key: 'launchAtLogin', value: true }, 'local-desktop');
    openAtLogin = null; // unknown: the setting stays
    await service.syncLoginItem();
    expect((await service.all('local-desktop')).workspace.launchAtLogin).toBe(true);
    openAtLogin = false; // removed in the OS
    await service.syncLoginItem();
    expect((await service.all('local-desktop')).workspace.launchAtLogin).toBe(false);
    // The sync never asked main to change the login item again.
    expect(host.calls.filter((c) => c.method === 'os.setLoginItem')).toHaveLength(1);
  });

  it('the boot login-item sync never rejects (a failing bootstrap is logged)', async () => {
    const host = fakeHostBridge({ 'os.getLoginItem': () => ({ openAtLogin: false }) });
    const osUser = { info: () => Promise.reject(new Error('no passwd entry')) };
    const { service } = setup({ host, osUser });
    await expect(service.syncLoginItem()).resolves.toBeUndefined();
  });

  it('L26 AC 28: the data dir, / and an agent output folder are refused', async () => {
    const home = tempDir();
    cleanups.push(home.cleanup);
    const agentFolder = join(home.path, 'Koda', 'agents', 'rune');
    const { service, dir } = setup({
      agents: { ...NO_AGENTS, outputFolders: () => Promise.resolve([agentFolder]) },
    });
    // This machine's filesystem root and one of its system folders (§5.8).
    const root = parse(dir).root;
    const system = process.platform === 'win32' ? join(root, 'Windows', 'x') : '/usr/x';
    for (const value of [join(dir, 'data'), join(dir, 'data', 'x'), root, agentFolder, system]) {
      const error = await failure(service.set({ key: 'workspaceFolder', value }, 'local-desktop'));
      expect(error.code, value).toBe('settings.invalid_value');
    }
    const ok = join(home.path, 'Elsewhere', 'Koda');
    await service.set({ key: 'workspaceFolder', value: ok }, 'local-desktop');
    expect(await service.settings.get('workspaceFolder')).toBe(ok);
  });

  it('L26 §5.8: a symlink to the data dir or to an agent folder is refused like the folder itself', async () => {
    const home = tempDir();
    cleanups.push(home.cleanup);
    const agentFolder = join(home.path, 'agents', 'rune');
    mkdirSync(agentFolder, { recursive: true });
    const { service, dir } = setup({
      agents: { ...NO_AGENTS, outputFolders: () => Promise.resolve([agentFolder]) },
    });
    mkdirSync(join(dir, 'data'), { recursive: true });
    // Junctions on Windows: directory links that need no symlink privilege.
    symlinkSync(join(dir, 'data'), join(home.path, 'to-data'), 'junction');
    symlinkSync(agentFolder, join(home.path, 'to-rune'), 'junction');
    for (const value of [join(home.path, 'to-data', 'ws'), join(home.path, 'to-rune')]) {
      const error = await failure(service.set({ key: 'workspaceFolder', value }, 'local-desktop'));
      expect(error.code, value).toBe('settings.invalid_value');
    }
  });

  it('refuses a folder under a file (not creatable)', async () => {
    const home = tempDir();
    cleanups.push(home.cleanup);
    writeFileSync(join(home.path, 'file'), 'x');
    const { service } = setup();
    const error = await failure(
      service.set(
        { key: 'git.projectsFolder', value: join(home.path, 'file', 'p') },
        'local-desktop',
      ),
    );
    expect(error.code).toBe('settings.invalid_value');
  });
});

describe('profile (§2.3, §5.3)', () => {
  it('L26 AC 13: the first-boot profile uses git config --global user.name from a temp HOME', async () => {
    const home = tempDir();
    cleanups.push(home.cleanup);
    writeFileSync(
      join(home.path, '.gitconfig'),
      '[user]\n\tname = Grace Hopper\n\temail = grace@navy.mil\n',
    );
    const osUser = fakeOsUser({ homeDir: home.path });
    const { service } = setup({
      osUser,
      gitConfig: createGitConfig({ osUser, platform: 'linux' }),
    });
    expect(await service.profile()).toEqual({
      id: 'usr_local',
      name: 'Grace Hopper',
      email: 'grace@navy.mil',
      initials: 'GH',
    });
  });

  it('falls back to the OS full name, then the account name, with no email', async () => {
    const named = setup({ osUser: fakeOsUser({ fullName: 'Ada King Lovelace' }) });
    expect(await named.service.profile()).toMatchObject({
      name: 'Ada King Lovelace',
      initials: 'AL',
    });
    const plain = setup();
    expect(await plain.service.profile()).toEqual({
      id: 'usr_local',
      name: 'ada',
      email: null,
      initials: 'AD',
    });
  });

  it('returns the local avatar on reads and unrelated edits and refuses a stored remote URL', async () => {
    const { service, db } = setup();
    await service.profile();
    const id = 'blb_' + 'f'.repeat(64);
    const write = db.conn.prepare("UPDATE profile SET avatar_blob=? WHERE id='usr_local'");
    write.run(id);
    expect((await service.profile()).avatarUrl).toBe('koda-blob://' + id);
    expect((await service.updateProfile({ name: 'Alice' })).value.avatarUrl).toBe(
      'koda-blob://' + id,
    );
    write.run('https://example.invalid/image');
    expect((await service.profile()).avatarUrl).toBeUndefined();
  });

  it('profile.update checks name and email, emits profile.changed and keeps the row', async () => {
    const { service, events } = setup();
    expect((await failure(service.updateProfile({ name: '  ' }))).code).toBe(
      'profile.invalid_name',
    );
    expect((await failure(service.updateProfile({ email: 'nope' }))).code).toBe(
      'profile.invalid_email',
    );
    const { value } = await service.updateProfile({ name: ' Ada Lovelace ', email: 'a@b.dev' });
    expect(value).toEqual({
      id: 'usr_local',
      name: 'Ada Lovelace',
      email: 'a@b.dev',
      initials: 'AL',
    });
    expect((await service.updateProfile({ email: null })).value.email).toBeNull();
    expect(events.filter((e) => e.name === 'profile.changed')).toHaveLength(2);
    expect((await service.profileReader.get()).name).toBe('Ada Lovelace');
  });
});

describe('defaults from the machine (§5.1)', () => {
  it('derives locale, reduceMotion and agentLocale from os.environment, pinning the first run', async () => {
    const host = fakeHostBridge({
      'os.environment': () => ({ systemLanguages: ['pt-PT', 'en'], reducedMotion: true }),
    });
    const { service } = setup({ host });
    const all = await service.all('local-desktop');
    expect(all.device).toMatchObject({ locale: 'pt-BR', reduceMotion: true, timeFormat: '24h' });
    expect(all.workspace.agentLocale).toBe('pt-BR');
    await service.set({ key: 'locale', value: 'en' }, 'local-desktop');
    expect(await service.settings.get('agentLocale')).toBe('pt-BR');
    expect(await service.settings.get('timeFormat')).toBe('12h');
  });

  it('gives both languages at once to a module that cannot wait', async () => {
    let system = ['pt-BR'];
    const host = fakeHostBridge({
      'os.environment': () => ({ systemLanguages: system, reducedMotion: false }),
    });
    const first = setup({ host });
    const languages = createLanguages(first);
    expect([languages.app(), languages.agents()]).toEqual(['en', 'en']);
    await first.service.all('local-desktop');
    expect([languages.app(), languages.agents()]).toEqual(['pt-BR', 'pt-BR']);
    // A value equal to the default leaves no row.
    await first.service.set({ key: 'agentLocale', value: 'pt-BR' }, 'local-desktop');
    expect(languages.agents()).toBe('pt-BR');
    await first.service.set({ key: 'locale', value: 'en' }, 'local-desktop');
    expect([languages.app(), languages.agents()]).toEqual(['en', 'pt-BR']);
    await first.service.reset({ keys: ['locale'] }, 'local-desktop');
    expect(languages.app()).toBe('pt-BR');

    // The next start finds another language of the system. Only the app follows it.
    system = ['en'];
    await first.again({ host }).all('local-desktop');
    expect([languages.app(), languages.agents()]).toEqual(['en', 'pt-BR']);
  });

  it('notifies Settings.subscribe listeners after each committed write', async () => {
    const { service } = setup();
    const seen: string[] = [];
    const off = service.settings.subscribe((change) => seen.push(change.key));
    await service.set({ key: 'git.coAuthor', value: false }, 'local-desktop');
    off();
    await service.set({ key: 'git.coAuthor', value: true }, 'local-desktop');
    expect(seen).toEqual(['git.coAuthor']);
  });

  it('ignores a stored row its schema no longer accepts', async () => {
    const { service, db } = setup();
    db.conn
      .prepare(
        "insert into settings (key, value, updated_at, updated_by) values ('fontScale', '1', 0, 'system')",
      )
      .run();
    db.conn
      .prepare(
        "insert into device_settings (principal, key, value, updated_at) values ('local-desktop', 'fontSize', '99', 0)",
      )
      .run();
    expect((await service.all('local-desktop')).device.fontSize).toBe(13);
  });
});

describe('workspace lead (L10 §5.11)', () => {
  const lead = 'agt_01JF0000000000000000000AAA';
  const other = 'agt_01JF0000000000000000000BBB';
  const live = (ids: string[]) =>
    setup({ agents: { ...NO_AGENTS, liveAgents: () => Promise.resolve(ids) } });

  it('settings.set accepts only a non-archived agent as the lead', async () => {
    const { service } = live([lead, other]);
    await service.set({ key: 'workspace.leadAgentId', value: other }, 'local-desktop');
    expect(await service.settings.get('workspace.leadAgentId')).toBe(other);
    const unknown = 'agt_01JF0000000000000000000CCC';
    const error = await failure(
      service.set({ key: 'workspace.leadAgentId', value: unknown }, 'local-desktop'),
    );
    expect(error.code).toBe('settings.invalid_value');
    expect(await service.settings.get('workspace.leadAgentId')).toBe(other);
  });

  it('settings.set and settings.reset cannot clear the lead while a non-archived agent exists', async () => {
    const { service } = live([lead]);
    await service.set({ key: 'workspace.leadAgentId', value: lead }, 'local-desktop');
    const cleared = await failure(
      service.set({ key: 'workspace.leadAgentId', value: null }, 'local-desktop'),
    );
    expect(cleared.code).toBe('settings.invalid_value');
    const reset = await failure(
      service.reset({ keys: ['workspace.leadAgentId'] }, 'local-desktop'),
    );
    expect(reset.code).toBe('settings.invalid_value');
    expect(await service.settings.get('workspace.leadAgentId')).toBe(lead);
  });

  it('with no agents, null is the only lead', async () => {
    const { service } = live([]);
    await service.reset({ keys: ['workspace.leadAgentId'] }, 'local-desktop');
    expect(await service.settings.get('workspace.leadAgentId')).toBeNull();
    const error = await failure(
      service.set({ key: 'workspace.leadAgentId', value: lead }, 'local-desktop'),
    );
    expect(error.code).toBe('settings.invalid_value');
  });
});
