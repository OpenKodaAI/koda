import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient, openTestCore } from '../testing';

type Opened = ReturnType<typeof openTestCore>;
const open: Opened[] = [];
afterEach(() => {
  for (const t of open.splice(0)) t.close();
});

function core(dataDir?: string) {
  const t = openTestCore({}, dataDir);
  open.push(t);
  const client: KodaClient = createInProcessClient(t.core);
  const rows = <T>(sql: string) => t.core.db.conn.prepare<[], T>(sql).all();
  return { ...t, client, rows };
}
const code = (value: string) => ({ code: value });

describe('the browser in the composed Core (L23 §3.1, §5.2)', () => {
  it('makes one shared profile, starts nothing and has no folder before the first use', async () => {
    const { client, dataDir, rows } = core();
    const list = await client.browser.profiles.list({});
    expect(list).toMatchObject([{ kind: 'shared', missing: false, inUse: false, sizeBytes: 0 }]);
    expect(existsSync(join(dataDir, 'browser-profiles'))).toBe(false);
    expect(existsSync(join(dataDir, 'ms-playwright'))).toBe(false);
    expect(rows("select 1 from processes where owner = 'browser'")).toEqual([]);
  });

  it('creates, renames, clears and deletes a named profile, each with its event', async () => {
    const { client, dataDir, rows } = core();
    const { value: made } = await client.browser.profiles.create({ name: 'Work' });
    await expect(client.browser.profiles.create({ name: 'work' })).rejects.toMatchObject(
      code('browser.profile_name_taken'),
    );
    const { id } = made;
    const folder = join(dataDir, 'browser-profiles', id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'Cookies'), 'x');
    const { value: renamed } = await client.browser.profiles.rename({ id, name: 'Office' });
    expect(renamed).toMatchObject({ id, name: 'Office' });
    await client.browser.profiles.clearData({ id });
    expect(existsSync(folder)).toBe(false);
    await client.browser.profiles.delete({ id });
    expect(await client.browser.profiles.list({})).toHaveLength(1);
    const events = rows<{ payload: string }>(
      "select payload from events where name = 'browser.profile_changed' order by seq",
    ).map(({ payload }) => JSON.parse(payload) as { profileId: string; change: string });
    expect(events.filter((e) => e.profileId === id).map((e) => e.change)).toEqual([
      'created',
      'renamed',
      'cleared',
      'deleted',
    ]);
  });

  it('refuses to delete the shared profile and an id that does not exist', async () => {
    const { client } = core();
    const [shared] = await client.browser.profiles.list({});
    if (!shared) throw new Error('no shared profile');
    await expect(client.browser.profiles.delete({ id: shared.id })).rejects.toMatchObject(
      code('browser.profile_builtin'),
    );
    const id = 'bpr_01JM0CK0000000000000000009';
    await expect(client.browser.profiles.clearData({ id })).rejects.toMatchObject(
      code('browser.profile_not_found'),
    );
  });

  it('a build without a pinned archive offers no installation', async () => {
    const { client, dataDir } = core();
    await expect(client.computer.browser.install({})).rejects.toMatchObject(
      code('computer.install_failed'),
    );
    expect(existsSync(join(dataDir, 'browser-install'))).toBe(false);
  });
});
