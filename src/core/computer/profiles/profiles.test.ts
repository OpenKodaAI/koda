import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserProfileViewSchema } from '@koda/contracts/entities/computer';
import { migratedTestDb, seedToolRun, type MigratedTestDb } from '../../db/testing';
import { createProfileFolders, type ProfileFolders } from '../browser/profile-folder';
import { createProfiles, type Profiles, type ProfilesDeps } from './index';

const USER = 'local-desktop';

let t: MigratedTestDb;
let folders: ProfileFolders;
let profiles: Profiles;
let agent: string;
let choice: string;
let inUse: Set<string>;
let closed: string[];

beforeEach(() => {
  t = migratedTestDb();
  agent = seedToolRun(t).agentId;
  choice = 'own';
  inUse = new Set();
  closed = [];
  folders = createProfileFolders(join(t.dir, 'browser-profiles'));
  const browser: ProfilesDeps['browser'] = {
    contextsOf: (id) => (inUse.has(id) ? 1 : 0),
    withProfile: (id, work) =>
      inUse.has(id) ? Promise.reject(new Error('browser.profile_in_use')) : work(),
    closeProfile: (id) => {
      closed.push(id);
      inUse.delete(id);
      return Promise.resolve();
    },
  };
  const { clock, ids, feed, db } = t;
  const events: { name: string; payload: unknown }[] = [];
  profiles = createProfiles({
    db,
    feed,
    clock,
    ids,
    folders,
    browser,
    choice: () => choice,
    engine: () => 'playwright-chromium',
    events: {
      append: (_tx, { name, payload }) => {
        events.push({ name, payload });
        return { id: 'evt', seq: events.length };
      },
    },
  });
});
afterEach(() => t.close());

async function fill(id: string) {
  const dir = await folders.prepare(id);
  mkdirSync(join(dir, 'Default'), { recursive: true });
  writeFileSync(join(dir, 'Default/Cookies'), Buffer.alloc(500));
}

describe('browser profiles (L23 §5.2)', () => {
  it('makes the shared profile once and lists shared, named and agent profiles in this order', async () => {
    profiles.ensureShared();
    profiles.ensureShared();
    await profiles.forAgent(agent, null);
    profiles.create('Work', USER);
    profiles.create('bank', USER);
    const list = profiles.list();
    expect(list.map(({ kind, name }) => name ?? kind)).toEqual(['shared', 'bank', 'Work', 'agent']);
    for (const view of list) expect(BrowserProfileViewSchema.parse(view)).toEqual(view);
    expect(list.every(({ missing, inUse: used }) => !missing && !used)).toBe(true);
  });

  it('L23 AC 20: an agent gets a profile of its own by default, and the same one again', async () => {
    const own = await profiles.forAgent(agent, null);
    expect(own.dir).toBe(folders.path(own.id));
    expect(await profiles.forAgent(agent, null)).toEqual(own);
    expect(profiles.agentOf(own.id)).toBe(agent);
  });

  it('uses the shared or the named profile of the setting, and its own when that one is gone', async () => {
    profiles.ensureShared();
    choice = 'shared';
    expect((await profiles.forAgent(agent, null)).id).toBe(profiles.list()[0]?.id);
    const named = profiles.create('Work', USER).value.id;
    choice = named;
    expect((await profiles.forAgent(agent, null)).id).toBe(named);
    await profiles.remove(named, USER);
    const own = await profiles.forAgent(agent, null);
    expect(profiles.agentOf(own.id)).toBe(agent);
  });

  it('never gives an agent the profile of another agent', async () => {
    const other = seedToolRun(t).agentId;
    const theirs = await profiles.forAgent(other, null);
    choice = theirs.id;
    expect((await profiles.forAgent(agent, null)).id).not.toBe(theirs.id);
  });

  it('refuses a name that exists in another case or form', () => {
    profiles.create('Café', USER);
    for (const name of ['café', ' CAFÉ ', 'Cafe\u0301'])
      expect(() => profiles.create(name, USER)).toThrow('browser.profile_name_taken');
    const other = profiles.create('Other', USER).value;
    expect(() => profiles.rename(other.id, 'CAFÉ', USER)).toThrow('browser.profile_name_taken');
    expect(profiles.rename(other.id, 'OTHER', USER).value.name).toBe('OTHER');
  });

  it('renames and deletes only a named profile', async () => {
    profiles.ensureShared();
    const own = await profiles.forAgent(agent, null);
    for (const id of [profiles.list()[0]?.id ?? '', own.id]) {
      expect(() => profiles.rename(id, 'x', USER)).toThrow('browser.profile_builtin');
      await expect(profiles.remove(id, USER)).rejects.toThrow('browser.profile_builtin');
    }
    const gone = 'bpr_01JM0CK0000000000000000009';
    expect(() => profiles.rename(gone, 'x', USER)).toThrow('browser.profile_not_found');
    await expect(profiles.clearData(gone, USER)).rejects.toThrow('browser.profile_not_found');
  });

  it('clears and deletes the folder, and neither while a browser has it', async () => {
    const { id } = profiles.create('Work', USER).value;
    await fill(id);
    await profiles.used(id);
    expect(profiles.list()[0]).toMatchObject({ sizeBytes: 500, missing: false });
    expect(profiles.list()[0]?.lastUsedAt).toBeDefined();
    inUse.add(id);
    expect(profiles.list()[0]?.inUse).toBe(true);
    await expect(profiles.clearData(id, USER)).rejects.toThrow('browser.profile_in_use');
    await expect(profiles.remove(id, USER)).rejects.toThrow('browser.profile_in_use');
    expect(folders.exists(id)).toBe(true);
    inUse.clear();
    expect((await profiles.clearData(id, USER)).value).toMatchObject({
      sizeBytes: 0,
      missing: false,
    });
    expect(folders.exists(id)).toBe(false);
    await profiles.remove(id, USER);
    expect(profiles.exists(id)).toBe(false);
  });

  it('a restored row without its folder is missing until it is used again', async () => {
    const { id } = profiles.create('Work', USER).value;
    await fill(id);
    await profiles.used(id);
    await folders.remove(id);
    expect(profiles.list()[0]).toMatchObject({ name: 'Work', missing: true });
    await fill(id);
    expect(profiles.list()[0]?.missing).toBe(false);
  });

  it('the deletion of an agent ends its browser and removes its profile and folder', async () => {
    const { id } = await profiles.forAgent(agent, null);
    await fill(id);
    inUse.add(id);
    await profiles.removeOfAgent(agent);
    expect(closed).toEqual([id]);
    expect(profiles.exists(id)).toBe(false);
    expect(folders.exists(id)).toBe(false);
    await profiles.removeOfAgent(agent);
  });

  it('a profile that went away while its browser closed gives no row back', async () => {
    const used = vi.fn(() => profiles.used('bpr_01JM0CK0000000000000000009'));
    await used();
    expect(profiles.list()).toEqual([]);
  });

  it('a profile on another machine waits for M10', async () => {
    await expect(profiles.forAgent(agent, 'hst_local')).rejects.toThrow('computer.unsupported');
  });
});
