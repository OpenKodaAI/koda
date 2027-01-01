import { expect, it, onTestFinished, vi } from 'vitest';
import { fillGitCredential as fill } from '../../../../test/fixtures/git';
import { knowledgeDesktop } from './m5-knowledge-fixture';
import { projectHelper } from './m5-knowledge-helper';
async function projectAccount(
  id: 'github' | 'gitlab' | 'bitbucket',
  scopes: string,
  origin?: string,
) {
  const { state, t, tokenForm, add } = await knowledgeDesktop();
  const accountId = add(id, []);
  const methodIndex = state.catalogue.get(id).auth.findIndex((m) => m.type === 'token');
  const { requestId, synthetic } = await tokenForm(id);
  const accountOrigin =
    origin ??
    (id === 'gitlab'
      ? 'https://gitlab.com'
      : id === 'bitbucket'
        ? 'https://api.bitbucket.org'
        : 'https://api.github.com');
  state.k.db.write((tx) => {
    const refs = state.secrets.store.claimForm(
      tx,
      requestId,
      { ownerKind: 'account', ownerId: accountId },
      { allowedOrigins: [accountOrigin] },
    );
    tx.conn
      .prepare(
        "update integration_accounts set auth_method='token',secret_ref=?,base_url=?,granted_scopes=? where id=?",
      )
      .run(refs.token, origin ?? null, scopes, accountId);
    tx.conn
      .prepare(
        'update integration_connection_details set fields_json=?,method_index=? where account_id=?',
      )
      .run(JSON.stringify(refs), methodIndex, accountId);
  });
  const url = new URL(
    '/org/project.git',
    origin ?? (id === 'bitbucket' ? 'https://bitbucket.org' : 'https://' + id + '.com'),
  );
  const args = { ...state, db: state.k.db, clock: state.k.clock };
  const ctl = new AbortController();
  onTestFinished(() => ctl.abort());
  const recheck = vi.fn(async () => {
    ctl.signal.throwIfAborted();
  });
  const credential = async (direction: 'push' | 'fetch', dest = url) => {
    const grant = await projectHelper(args, accountId, dest, direction, ctl.signal, recheck);
    onTestFinished(() => grant.dispose());
    return grant.helperPath;
  };
  return { accountId, t, state, ctl, credential, synthetic, recheck };
}
it('L20 AC 45: the project helper checks the port, path and current account on every request', async () => {
  const { credential, accountId, t, synthetic, state, recheck } = await projectAccount(
    'github',
    'repo',
    'https://code.corp.test:8443',
  );
  await expect(
    credential('push', new URL('https://code.corp.test/org/project.git')),
  ).rejects.toMatchObject({ code: 'git.credential_host_mismatch' });
  const request = new URL('https://code.corp.test:8443/org/project.git');
  const path = await credential('push', request);
  request.pathname = '/org/other.git';
  const host = 'code.corp.test:8443',
    repo = 'org/project.git';
  const read = vi.spyOn(state.accounts, 'getForgeCredential');
  expect(await fill(path, 'code.corp.test', repo)).toBe('');
  expect(await fill(path, host, 'org/other.git')).toBe('');
  expect(read).not.toHaveBeenCalled();
  const answer = await fill(path, host, repo);
  expect(answer.includes('password=' + synthetic)).toBe(true);
  expect((await fill(path, host, repo)).includes('password=' + synthetic)).toBe(true);
  recheck.mockRejectedValueOnce(new Error('review changed'));
  expect(await fill(path, host, repo)).toBe('');
  t.db.prepare("update integration_accounts set external_id='peer' where id=?").run(accountId);
  expect(await fill(path, host, repo)).toBe('');
  expect(read).toHaveBeenCalledTimes(2);
});
it('L20 AC 21: Bitbucket Git is bound to its native account and Git origin', async () => {
  const { credential, accountId, t, synthetic } = await projectAccount(
    'bitbucket',
    'read:repository:bitbucket',
  );
  await expect(credential('push')).rejects.toMatchObject({ code: 'integrations.scope_missing' });
  const path = await credential('fetch');
  const repo = 'org/project.git';
  expect(await fill(path, 'api.bitbucket.org', repo)).toBe('');
  const answer = await fill(path, 'bitbucket.org', repo);
  expect(answer.includes('username=x-bitbucket-api-token-auth')).toBe(true);
  expect(answer.includes('password=' + synthetic)).toBe(true);
  expect(answer).not.toContain('forge@example.invalid');
  t.db.prepare("update integration_accounts set auth_method='oauth-mcp' where id=?").run(accountId);
  expect(await fill(path, 'bitbucket.org', repo)).toBe('');
});
it('L20 AC 21, L16 AC 27: a Bitbucket push needs both repository scopes and a complete account', async () => {
  const { credential, t, accountId, synthetic } = await projectAccount(
    'bitbucket',
    'write:repository:bitbucket',
  );
  await expect(credential('push')).rejects.toMatchObject({ code: 'integrations.scope_missing' });
  t.db
    .prepare(
      "update integration_accounts set granted_scopes='read:repository:bitbucket write:repository:bitbucket' where id=?",
    )
    .run(accountId);
  const path = await credential('push');
  const destination = ['bitbucket.org', 'org/project.git'] as const;
  expect((await fill(path, ...destination)).includes('password=' + synthetic)).toBe(true);
  t.db
    .prepare(
      "update integration_connection_details set fields_json=json_remove(fields_json,'$.email') where account_id=?",
    )
    .run(accountId);
  expect(await fill(path, ...destination)).toBe('');
});
it('L20 AC 7: GitLab credentials cannot change from read to push, or outlive a withdrawn scope', async () => {
  const { credential, accountId, t, state, synthetic } = await projectAccount(
    'gitlab',
    'read_repository',
  );
  const target = ['gitlab.com', 'org/project.git'] as const;
  const read = await credential('fetch');
  expect((await fill(read, ...target)).includes('password=' + synthetic)).toBe(true);
  await expect(credential('push')).rejects.toMatchObject({ code: 'integrations.scope_missing' });
  t.db
    .prepare("update integration_accounts set granted_scopes='write_repository' where id=?")
    .run(accountId);
  const push = await credential('push');
  expect((await fill(push, ...target)).includes('password=' + synthetic)).toBe(true);
  const original = state.accounts.getForgeCredential.bind(state.accounts);
  vi.spyOn(state.accounts, 'getForgeCredential').mockImplementationOnce(async (req) => {
    const token = await original(req);
    t.db
      .prepare("update integration_accounts set granted_scopes='read_repository' where id=?")
      .run(accountId);
    return token;
  });
  expect(await fill(push, ...target)).toBe('');
});

it('L20 AC 21: native OAuth uses the Bitbucket access-token username and the same grant cannot pass for a static token', async () => {
  const { credential, accountId, state, synthetic } = await projectAccount(
    'bitbucket',
    'repository:write',
  );
  state.k.db.write(({ conn }) => {
    conn
      .prepare(
        "insert into mcp_oauth_clients(id,issuer,method,client_id,redirect_uris_json,created_at) values('oac_test','https://bitbucket.org','cimd','fixture','[]',0)",
      )
      .run();
    conn
      .prepare(
        "insert into mcp_oauth_grants(id,integration_account_id,client_id,resource,issuer,access_token_ref,token_type,status,updated_at) values('ogr_test',?,'oac_test','https://api.bitbucket.org/','https://bitbucket.org','secret://sec_test','Bearer','valid',0)",
      )
      .run(accountId);
    conn
      .prepare(
        "update integration_accounts set auth_method='byo-oauth',grant_id='ogr_test',client_id='oac_test',secret_ref=NULL where id=?",
      )
      .run(accountId);
  });
  const read = vi.spyOn(state.accounts, 'getForgeCredential').mockResolvedValue(synthetic);
  const path = await credential('push');
  const answer = await fill(path, 'bitbucket.org', 'org/project.git');
  expect(answer.includes('username=x-token-auth')).toBe(true);
  expect(answer.includes('password=' + synthetic)).toBe(true);
  state.k.db.write(({ conn }) =>
    conn.prepare("update integration_accounts set auth_method='token' where id=?").run(accountId),
  );
  await expect(credential('fetch')).rejects.toMatchObject({ code: 'git.credential_host_mismatch' });
  expect(read).toHaveBeenCalledOnce();
});
