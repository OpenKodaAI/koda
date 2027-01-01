import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi, onTestFinished } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { writeZip } from '../../storage';
import { knowledgeDesktop, local } from './m5-knowledge-fixture';
import { POLL } from './m4-fixture';
import { chunks, settled } from './m4-knowledge-fixture';

it('L13 AC 24: Drive delivery, exact read scope, scoped replacement, empty delta, failure and revoked downloads', async () => {
  const { t, k, agentId, add, state, send } = await knowledgeDesktop();
  const brand = 'google-drive';
  const accountId = add(brand, []);
  const scope = 'https://www.googleapis.com/auth/drive.readonly';
  const token = state.k.ids.ulid();
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const methodIndex = state.catalogue.get(brand).auth.findIndex((m) => m.type === 'byo-oauth');
  t.db
    .prepare("update integration_accounts set auth_method='byo-oauth',granted_scopes=? where id=?")
    .run(scope, accountId);
  const tile = async () => (await k.sources({})).find((x) => x.brand === brand);
  expect(await tile()).toMatchObject({ connected: false });
  const view = state.accounts.view;
  vi.spyOn(state.accounts, 'view').mockImplementation((id) => ({ ...view(id), available: true }));
  const context = vi
    .spyOn(state.accounts, 'nativeContext')
    .mockImplementation(async (id, signal) => ({
      integrationId: brand,
      accountId: id,
      methodIndex,
      token,
      signal,
    }));
  t.db.prepare('update integration_accounts set granted_scopes=?').run(scope + '-extra');
  expect(await tile()).toMatchObject({ connected: false });
  expect(context).not.toHaveBeenCalled();
  t.db.prepare('update integration_accounts set granted_scopes=?').run(scope);
  expect(await tile()).toMatchObject({ connected: true, accountIds: [accountId] });
  let exports = 0;
  let incomplete = false;
  let changed = false;
  let starts = 0;
  send.mockImplementation(async (req) => {
    const url = new URL(req.url);
    if (
      url.origin !== 'https://www.googleapis.com' ||
      req.headers.get('authorization') !== 'Bearer ' + token
    )
      return new Response(null, { status: 401 });
    if (url.pathname.endsWith('/changes/startPageToken'))
      return Response.json({ startPageToken: 'position' + ++starts });
    if (url.pathname.endsWith('/changes'))
      return Response.json({
        changes: changed ? [{ fileId: 'east' }] : [],
        newStartPageToken: 'fresh',
      });
    if (url.pathname.endsWith('/files')) {
      const id = url.searchParams.get('q')?.includes("'east'") ? 'east' : 'west';
      return Response.json({
        incompleteSearch: incomplete,
        files: [{ id, name: id, mimeType: 'application/vnd.google-apps.document' }],
      });
    }
    if (url.pathname.endsWith('/export')) {
      const path = join(dir.path, String(++exports) + '.zip');
      await writeZip(path, [
        { name: 'doc.html', bytes: Buffer.from('<p>Postal history ' + exports + '</p>') },
      ]);
      return new Response(new Uint8Array(await readFile(path)));
    }
    return new Response(null, { status: 404 });
  });
  const {
    value: { id },
  } = await k.connect({
    agentId,
    brand,
    accountId,
    selection: [{ name: 'West', externalId: 'west' }],
  });
  expect((await settled(t, id)).status).toBe('indexed');
  const initial = chunks(t, id);
  await k.syncNow({ id });
  await settled(t, id);
  expect(chunks(t, id)).toEqual(initial);
  expect(exports).toBe(1);
  const selection = [{ name: 'East', externalId: 'east' }];
  incomplete = true;
  await k.updateSelection({ id, selection });
  // Incomplete pages use the scheduler's bounded retry policy.
  await expect
    .poll(async () => {
      t.clock.advance(20_000);
      return (await k.get({ id })).warnings.map((w) => w.key);
    }, POLL)
    .toContain('knowledge.sync_failed');
  expect(chunks(t, id)).toEqual(initial);
  incomplete = false;
  await k.syncNow({ id });
  await settled(t, id);
  expect((await k.docs({ id })).items.map((x) => x.externalId)).toEqual(['east']);
  expect(starts).toBe(7);
  changed = true;
  await k.syncNow({ id });
  await settled(t, id);
  expect(exports).toBe(3);
  expect((await k.chunk({ itemId: id, chunk: Number(chunks(t, id)[0]) })).text).toContain(
    'history 3',
  );
  const previous = chunks(t, id);
  let active: AbortSignal | undefined;
  send.mockImplementationOnce(
    async (req) =>
      new Promise((_resolve, reject) => {
        active = req.signal;
        req.signal.addEventListener('abort', () => reject(new Error('fixture cancelled')), {
          once: true,
        });
      }),
  );
  await k.syncNow({ id });
  await expect
    .poll(() => {
      t.clock.advance(0);
      return !!active;
    })
    .toBe(true);
  t.db.prepare('delete from integration_accounts where id=?').run(accountId);
  state.k.domainBus.emit('integration.account_removed', {
    accountId,
    integrationId: brand,
    actor: local.principal,
  });
  expect(active?.aborted).toBe(true);
  expect(chunks(t, id)).toEqual(previous);
  expect(await k.get({ id })).toMatchObject({ needs: 'connect', nextSyncAt: null });
});
