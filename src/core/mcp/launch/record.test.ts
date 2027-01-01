import { expect, it } from 'vitest';
import { launchVault } from '../../../../test/fixtures/mcp-launch/vault-testing';
import { serverRecord, saveServer, readServer, serverDetails, acceptServer } from './records';
import { prepareFields, privateValues } from './fields';

it('L15 AC 4 recomputes consent, including script text and excluding env values', async ({
  onTestFinished,
}) => {
  const t = await launchVault();
  onTestFinished(t.close);
  const draft = {
    name: 'demo',
    transport: 'stdio',
    scope: { kind: 'workspace' },
    launch: { kind: 'binary', command: '/bin/bash' },
    args: ['-c', 'true'],
  } as const;
  const id = t.ids.next('mcp');
  const make = async (text: string, token: string) => {
    const fields = await prepareFields(
      t,
      { ...draft, args: ['-c', text], env: [{ key: 'API_KEY' }] },
      { env: { API_KEY: token } },
    );
    return serverRecord(id, fields, { integrity: '1'.repeat(64), files: [] });
  };
  const original = await make('true', 'fixture-test-first');
  saveServer(t, original);
  expect(serverDetails(t, readServer(t, id)).consentSummary?.statements).toContainEqual({
    key: 'mcp.consent.runs_shell',
  });
  expect(() => acceptServer(t, id, 'a'.repeat(64))).toThrow('mcp.hash_stale');
  acceptServer(t, id, original.hash);
  saveServer(t, await make('true', 'fixture-test-next'), readServer(t, id));
  expect(readServer(t, id).accepted).toBe(original.hash);
  saveServer(t, await make('false', 'fixture-test-other'), readServer(t, id));
  expect(readServer(t, id).accepted).toBeNull();
  t.db.conn.prepare("UPDATE mcp_servers SET args_json='[]'").run();
  expect(() => readServer(t, id)).toThrow('mcp.hash_stale');
});
it('L15 AC 37 stores only owned refs for private args, static headers and URLs', async ({
  onTestFinished,
}) => {
  const t = await launchVault();
  onTestFinished(t.close);
  const arg = 'postgres://u:CANARY@db/x';
  const url = 'https://example.test/mcp?key=CANARY2';
  for (const transport of ['stdio', 'http'] as const) {
    const fields = await prepareFields(
      t,
      {
        name: transport,
        transport,
        scope: { kind: 'workspace' },
        ...(transport === 'http'
          ? { url, headers: [{ name: 'Authorization' }] }
          : { launch: { kind: 'binary', command: '/bin/node' }, args: [arg] }),
      },
      { headers: { Authorization: 'CANARY-test-value' } },
    );
    const id = t.ids.next('mcp');
    saveServer(t, serverRecord(id, fields, { files: [] }));
    const row = readServer(t, id);
    const details = serverDetails(t, row);
    expect(JSON.stringify(details)).not.toMatch(/CANARY|secret:\/\//);
    expect(JSON.stringify(t.db.conn.prepare('select * from mcp_servers').all())).not.toContain(
      'CANARY',
    );
    const resolved = privateValues(t, row);
    if (transport === 'http') {
      expect(resolved.url).toBe(url);
      expect(resolved.headers.get('Authorization')).toBe('CANARY-test-value');
    } else expect(resolved.args).toEqual([arg]);
  }
});
