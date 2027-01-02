import { AGENT_CLI_KINDS } from '@koda/contracts/providers/agent-clis';
import { expect, it } from 'vitest';
import { acpDesktop } from './m6-acp-client-fixture';

it('L05 §3.3 counts every ACP definition against the runtime list even on a shared connection', async () => {
  const { client, db } = await acpDesktop();
  const { runtimes } = client;
  const command = process.execPath;
  const { value: first } = await runtimes.addAcpAgent({ name: 'First', command });
  const connectionId = first.connectionId;
  // The list has room for 500: the programs that Koda knows, the first agent and the last one.
  db.prepare(
    `with recursive seed(i) as (select 1 union all select i+1 from seed where i<?)
     insert into acp_agents(id,connection_id,name,command,created_at)
     select printf('acp_%026d', i), ?, 'Peer '||i, ?, 0 from seed`,
  ).run(500 - AGENT_CLI_KINDS.length - 2, connectionId, command);
  const add = (name: string) => runtimes.addAcpAgent({ name, connectionId, command });
  const { value: last } = await add('Last');
  const before = await runtimes.list({});
  expect(before).toHaveLength(500);
  expect(before.some((row) => row.acpAgent?.id === last.id)).toBe(true);
  await expect(add('Overflow')).rejects.toMatchObject({ code: 'provider.limit_reached' });
  await expect(runtimes.addAcpAgent({ command, name: 'New connection' })).rejects.toMatchObject({
    code: 'provider.limit_reached',
  });
  expect(
    db.prepare("select count(*) from provider_connections where brand='acp'").pluck().get(),
  ).toBe(1);
  expect(await runtimes.list({})).toEqual(before);
});
