import { nativeDefinition } from '../../../../test/fixtures/tools/catalogue';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeAnchor, tempDir } from '../../kernel/testing';
import {
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';

function fixture(platform: 'linux' | 'darwin' = 'linux') {
  const data = tempDir('koda-rekey-');
  const home = tempDir('koda-rekey-home-');
  const anchor = fakeAnchor();
  const ports = {
    runtime: { platform, node: '22.0.0' },
    osUser: fakeOsUser({ homeDir: home.path }),
    keyWrapper: testKeyWrapper(),
    hostBridge: fakeHostBridge({
      'vault.anchorRead': () => anchor.read(),
      'vault.anchorWrite': ({ anchor: next }) => anchor.write(next),
      'os.confirm': () => ({ confirmed: true }),
    }),
  };
  let t: ReturnType<typeof openTestCore> | undefined;
  let boots = 0;
  const open = async () => {
    t?.close();
    t = openTestCore({}, data.path, { ports, clockStart: Date.UTC(2026, 0, ++boots) });
    const client = createInProcessClient(t.core);
    const conn = t.core.db.conn;
    expect((await client.vault.status({})).state).toBe('unlocked');
    await expect
      .poll(() => conn.prepare("select mac like 'vk_%' from guardrail_state").pluck().get())
      .toBe(1);
    return { client, conn };
  };
  return {
    open,
    anchor,
    folder(name: string) {
      const path = join(home.path, name);
      mkdirSync(path);
      return path;
    },
    close() {
      t?.close();
      home.cleanup();
      data.cleanup();
    },
  };
}

let h: ReturnType<typeof fixture>;
afterEach(() => h?.close());

const clean = { anchorUnconfirmed: null, reviewPending: false, resets: [] };

describe('L03 AC 5: rekey over the composed Core', () => {
  it('can trust a folder immediately after vault.rekey', async () => {
    h = fixture();
    const { client } = await h.open();
    await client.vault.rekey({});
    const granted = await client.folders.trust({ path: h.folder('project') });
    expect((await client.folders.list({})).items).toMatchObject([{ path: granted.value.path }]);
    expect((await client.guardrails.state({})).integrity).toEqual(clean);
  });

  it.each(['linux', 'darwin'] as const)(
    'preserves grants and narrower choices on %s across key retirement and restart',
    async (platform) => {
      h = fixture(platform);
      const { client, conn } = await h.open();
      const granted = await client.folders.trust({ path: h.folder('old') });
      await client.guardrails.setBudget({ scope: 'run', limitMicroUsd: 1_000_000 });
      await client.tools.setOverride({ name: 'read_file', enabled: false });
      const state = () => conn.prepare('select epoch, row_versions from guardrail_state').get();
      const before = state();
      const anchor = h.anchor.value;
      await client.vault.rekey({});
      expect(state()).toEqual(before);
      expect(h.anchor.value).toBe(anchor);
      const { client: reopened } = await h.open();
      await reopened.folders.trust({ path: h.folder('new') });
      expect((await reopened.guardrails.state({})).integrity).toEqual(clean);
      expect((await reopened.folders.list({})).items).toContainEqual(
        expect.objectContaining({ path: granted.value.path }),
      );
      expect(
        (await reopened.guardrails.budgets({})).find((b) => b.scope === 'run')?.limitMicroUsd,
      ).toBe(1_000_000);
      expect((await nativeDefinition(reopened, 'read_file'))?.enabled).toBe(false);
    },
  );

  it('repairs a widened permission and a modified grant before retiring the old key', async () => {
    h = fixture();
    const { client, conn } = await h.open();
    const grant = (await client.folders.trust({ path: h.folder('project') })).value.path;
    const id = (await client.guardrails.setBudget({ scope: 'run', limitMicroUsd: 1_000_000 })).value
      .id;
    conn.prepare('update budgets set limit_micro_usd=900000000 where id=?').run(id);
    conn.prepare('update trusted_folders set granted_at=1 where path=?').run(grant);
    await client.vault.rekey({});
    const report = (await client.guardrails.state({})).integrity;
    expect(report.reviewPending).toBe(true);
    expect(report.resets).toEqual(
      expect.arrayContaining([
        { table: 'budgets', id, cause: 'mac_mismatch' },
        { table: 'trusted_folders', id: grant, cause: 'mac_mismatch' },
      ]),
    );
    const { client: reopened } = await h.open();
    expect((await reopened.folders.list({})).items).toEqual([]);
    expect((await reopened.guardrails.budgets({})).find((b) => b.id === id)?.limitMicroUsd).toBe(
      1_000_000,
    );
    expect((await reopened.guardrails.state({})).integrity).toEqual(report);
  });

  it('refuses to replace the key without the external anchor', async () => {
    h = fixture('darwin');
    const { client, conn } = await h.open();
    await h.anchor.delete();
    await expect(client.vault.rekey({})).rejects.toMatchObject({ code: 'vault.locked' });
    expect(conn.prepare('select count(*) from vault_keys').pluck().get()).toBe(1);
    expect((await client.guardrails.state({})).integrity.anchorUnconfirmed).not.toBeNull();
  });
});
