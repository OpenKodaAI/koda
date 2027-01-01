import { expect, it, onTestFinished, vi } from 'vitest';
import { idSchema } from '@koda/contracts/schemas/ids';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import * as knowledge from '../../knowledge';
import { desktopFixture } from './m4-fixture';
import { awaitStatus, chunks, settled } from './m4-knowledge-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const accountId = idSchema('acc').parse('acc_01JF0000000000000000000000');
const brand = 'google-drive';
const first = { externalId: 'west', name: 'Western shore' };
const second = { externalId: 'east', name: 'Eastern shore' };

function drive() {
  const fetchFile = vi.fn<knowledge.ConnectorAccount['fetchFile']>(async (id) => ({
    bytes: Buffer.from('<p>Atlas of the ' + id + ' coast</p>'),
  }));
  const changes = vi.fn<NonNullable<knowledge.ConnectorAccount['changes']>>(
    async ([folder], cursor) => ({
      files: cursor
        ? []
        : [
            {
              externalId: folder!.externalId + '-map',
              name: 'Map',
              mime: 'application/vnd.google-apps.document',
            },
          ],
      removed: [],
      cursor: folder!.externalId + '-position',
    }),
  );
  const account: knowledge.ConnectorAccount = {
    id: accountId,
    brand,
    mode: 'native',
    changes,
    fetchFile,
    browse: async () => [first, second].map((entry) => ({ ...entry, kind: 'folder' as const })),
  };
  const create = knowledge.createKnowledge;
  const supplied = vi
    .spyOn(knowledge, 'createKnowledge')
    .mockImplementation((ports) => create({ ...ports, accounts: () => [account] }));
  onTestFinished(() => supplied.mockRestore());
  return { changes, fetchFile };
}

it('L13 AC 24: replacing a Drive folder discards its cursor and files, but an empty delta keeps the new files', async () => {
  const { changes, fetchFile } = drive();
  const t = await desktop();
  const { agent } = await t.chat();
  t.db
    .prepare(
      `INSERT INTO integration_accounts
       (id,integration_id,external_id,name,handle,auth_method,connected_at,granted_scopes)
     VALUES(?,?,'atlas','Atlas','atlas','byo-oauth',0,'https://www.googleapis.com/auth/drive.readonly')`,
    )
    .run(accountId, brand);
  const k = t.client.knowledge;
  const account = { brand, accountId } as const;
  expect((await k.sourceBrowse(account)).entries).toMatchObject([first, second]);
  const {
    value: { id },
  } = await k.connect({ agentId: agent.id, ...account, selection: [first] });
  await awaitStatus(t, id, 'indexed');
  const old = chunks(t, id);
  expect(old).toHaveLength(1);
  expect(fetchFile).toHaveBeenCalledWith('west-map', 'text/html', expect.anything());
  await k.updateSelection({ id, selection: [second] });
  expect((await settled(t, id)).status).toBe('indexed');
  expect(changes).toHaveBeenLastCalledWith([second], undefined, expect.anything());
  expect((await k.docs({ id })).items.map((d) => d.externalId)).toEqual(['east-map']);
  const current = chunks(t, id);
  expect(current).toHaveLength(1);
  expect((await k.chunk({ itemId: id, chunk: Number(current[0]) })).text).toContain('east-map');
  await t.restart();
  await t.client.knowledge.syncNow({ id });
  expect((await settled(t, id)).status).toBe('indexed');
  expect(changes).toHaveBeenLastCalledWith([second], 'east-position', expect.anything());
  expect(fetchFile).toHaveBeenCalledTimes(2);
  expect(chunks(t, id)).toEqual(current);
  expect((await t.client.knowledge.docs({ id })).items.map((d) => d.externalId)).toEqual([
    'east-map',
  ]);
  t.db.prepare('DELETE FROM integration_accounts WHERE id=?').run(accountId);
  await t.restart();
  await expect(t.client.knowledge.syncNow({ id })).rejects.toMatchObject({
    code: 'integrations.not_connected',
  });
  expect(chunks(t, id)).toEqual(current);
  expect(fetchFile).toHaveBeenCalledTimes(2);
});
