import { it, expect, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { forgeAccounts } from './m6-forge-accounts';

function accounts() {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const { conn } = t.db;
  function add(id: string, provider: string, origin: string | null, preferred = false) {
    const accountId = t.ids.next('acc');
    conn
      .prepare(
        "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,base_url,connected_at,is_default) values(?,?,?,'User',?,'token',?,0,?)",
      )
      .run(accountId, provider, id, id, origin, Number(preferred));
    return accountId;
  }
  const personal = add('owner', 'github', null, true);
  const work = add('work', 'github', null);
  const enterprise = add('internal', 'github', 'https://git.example:8443');
  const bb = add('company', 'bitbucket', null, true);
  const directory = forgeAccounts(t);
  const repoId = t.ids.next('rep');
  const repo = {
    repoId,
    provider: 'github' as const,
    host: 'github.com',
    path: 'org/project',
    format: 'sha1' as const,
  };
  return { ...t, repo, directory, personal, work, enterprise, bb, add };
}

it('L20 §5.7: resolves a matching profile before a default at the same origin, never any account', () => {
  const { directory: d, repo, personal, enterprise, work, bb } = accounts();
  expect(d.account(work)).toMatchObject({
    provider: 'github',
    integrationId: 'github',
    handle: 'work',
    accountState: 'ok',
  });
  expect(d.resolve(repo)).toMatchObject({ ...repo, accountId: personal, handle: 'owner' });
  expect(d.resolve({ ...repo, accountId: work })).toMatchObject({
    accountId: work,
    userId: 'work',
  });
  expect(d.resolve({ ...repo, accountId: enterprise })).toMatchObject({ accountId: personal });
  expect(d.resolve({ ...repo, host: 'git.example:8443' })).toBeNull();
  expect(d.resolve({ ...repo, host: 'git.example:8443', accountId: enterprise })).toMatchObject({
    accountId: enterprise,
  });
  expect(d.resolve({ ...repo, host: 'git.example', accountId: enterprise })).toBeNull();
  expect(d.resolve({ ...repo, host: 'bitbucket.org', provider: 'bitbucket' })).toMatchObject({
    accountId: bb,
  });
  expect(d.provider('git.example:8443')).toBe('github');
  expect(d.provider('git.example')).toBeUndefined();
});
it('L20 §5.7: an expired profile does not silently switch identity, and a removed binding cannot be used', () => {
  const { db, clock, directory: d, repo, work } = accounts();
  db.conn.prepare('update integration_accounts set expires_at=? where id=?').run(clock.now(), work);
  expect(d.resolve({ ...repo, accountId: work })).toMatchObject({ expired: true, accountId: work });
  expect(d.account(work)?.accountState).toBe('expired');
  db.conn.prepare('delete from integration_accounts where id=?').run(work);
  expect(d.account(work)).toBeUndefined();
  expect(d.resolve({ ...repo, accountId: work })).toBeNull();
});
it('R4731: tells an account that needs a new sign-in from one that may recover', () => {
  const { db, clock, directory: d, repo, work } = accounts();
  const found = (status: string, reason: string | null, expiresAt: number | null = null) => {
    db.conn
      .prepare('update integration_accounts set status=?,status_reason=?,expires_at=? where id=?')
      .run(status, reason, expiresAt, work);
    const { expired = false, lost = false } = d.resolve({ ...repo, accountId: work }) ?? {};
    return { expired, lost };
  };
  expect(found('connected', null)).toEqual({ expired: false, lost: false });
  expect(found('connected', null, clock.now())).toEqual({ expired: true, lost: false });
  expect(found('error', 'unreachable')).toEqual({ expired: true, lost: false });
  expect(found('error', 'suspended')).toEqual({ expired: true, lost: true });
  expect(found('expired', 'token_rejected')).toEqual({ expired: true, lost: true });
});
it('L20 §5.7: an ambiguous enterprise host does not infer a forge or expose unrelated accounts', () => {
  const { directory: d, add } = accounts();
  add('other-vendor', 'gitlab', 'https://git.example:8443');
  const slack = add('not-git', 'slack', null);
  expect(d.provider('git.example:8443')).toBeUndefined();
  expect(d.account(slack)).toBeUndefined();
});
