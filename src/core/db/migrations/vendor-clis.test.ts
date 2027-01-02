import { expect, it } from 'vitest';
import { MIGRATIONS } from '.';
import { runtimesVendorClis } from './20270102010000_runtimes_vendor_clis';
import { provider, schemaFixture } from './m6-schema-fixture';

const before = MIGRATIONS.filter((migration) => migration.id < runtimesVendorClis.id);

it('L05 §2.1, §2.6 R5912: keeps what was found, and takes one own login of each vendor CLI', () => {
  const { t, upgrade, exec, scalar } = schemaFixture();
  upgrade(before);
  exec(provider);
  const found = t.db.conn.prepare(
    `insert into runtime_installs(host_id,kind,path,path_source,version,supported,features_json,platform,detected_at)
     values('hst_local',?,'/bin/x','user','1.2.3',1,'{"installed":true}','darwin',7)`,
  );
  const signedIn = t.db.conn.prepare(
    `insert into provider_credentials(id,connection_id,label,kind,runtime,installation,host_id,created_at,updated_at)
     values(?,'p',?,'cli','acp',?,?,0,0)`,
  );
  found.run('grok');
  signedIn.run('crd_grok', 'Grok', 'grok', null);
  expect(() => found.run('kimi')).toThrow(/CHECK/);
  expect(() => signedIn.run('crd_kimi', 'Kimi', 'kimi', null)).toThrow(/unique/i);

  const row = () => t.db.conn.prepare("select * from runtime_installs where kind='grok'").get();
  const old = row();
  expect(upgrade([...before, runtimesVendorClis]).applied).toEqual([runtimesVendorClis.id]);

  expect(row()).toEqual(old);
  found.run('kimi');
  found.run('acp:acp_01J0000000000000000000000A');
  for (const kind of ['', 'Kimi', 'acp:', 'a b']) expect(() => found.run(kind)).toThrow(/CHECK/);
  signedIn.run('crd_kimi', 'Kimi', 'kimi', null);
  signedIn.run('crd_there', 'There', 'kimi', 'hst_a');
  expect(() => signedIn.run('crd_again', 'Again', 'kimi', null)).toThrow(/unique/i);
  expect(scalar('select count(*) from provider_credentials')).toBe(3);
});
