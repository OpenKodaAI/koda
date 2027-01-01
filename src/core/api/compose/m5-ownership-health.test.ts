import { expect, it, vi, onTestFinished } from 'vitest';
import * as integrations from '../../integrations';
import { knowledgeDesktop, local } from './m5-knowledge-fixture';
import { transientContent } from './restore';

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture() {
  const hook = vi.spyOn(integrations, 'createIntegrationAccounts');
  onTestFinished(() => hook.mockRestore());
  const f = await knowledgeDesktop();
  const deps = hook.mock.calls.find(([d]) => d.native === f.state.native)?.[0];
  if (!deps) throw new Error('Missing account dependencies');
  return { ...f, deps };
}

async function forge(id: 'github' | 'gitlab', avatar?: unknown) {
  const f = await fixture();
  const { state, send, deps } = f;
  const { accounts, secrets } = state;
  const fetchImage = vi.spyOn(deps.media, 'fetchImage').mockResolvedValue({
    status: 'ok',
    contentType: 'image/png',
    data: new Uint8Array(30),
  });
  send.mockImplementation(async (req) => {
    const path = new URL(req.url).pathname;
    if (path === '/user/repos')
      return new Response(null, {
        status: 403,
        headers: { 'X-GitHub-SSO': 'required; url=https://github.com/orgs/example/sso' },
      });
    if (path.endsWith('/personal_access_tokens/self'))
      return Response.json({ user_id: 77, active: true, revoked: false, scopes: [] });
    if (!path.endsWith('/user')) return new Response(null, { status: 404 });
    return Response.json({ id: 77, login: 'ada', username: 'ada', avatar_url: avatar });
  });
  const {
    value: { requestId },
  } = await secrets.api.createForm(
    {
      purposeKey: 'integrations.connect',
      target: { kind: 'integration-connect', id },
      fields: [
        { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'api-key' },
      ],
    },
    local.principal,
  );
  await secrets.api.submitForm({ requestId, value: state.k.ids.ulid() }, local.principal);
  const { value } = await accounts.startConnect(
    { id, method: 'token', mode: { kind: 'add' }, input: { secretFormId: requestId } },
    local,
  );
  for await (const frame of await accounts.connectFlow(value, local)) {
    if (frame.type !== 'items') continue;
    for (const event of frame.items) {
      if (event.state === 'failed') throw new Error(event.error.code);
      if (event.state === 'completed')
        return { ...f, accounts, fetchImage, accountId: event.accountId, id };
    }
  }
  throw new Error('Missing connection');
}

it('L16 AC 9 and L16 AC 24: a scope change keeps restored OAuth accounts detached until reconnect', async () => {
  const { add, state, deps, send } = await fixture();
  const id = 'slack';
  const accountId = add(id, []);
  state.k.db.write((tx) => transientContent.sanitize(tx.conn));

  const change = await state.policy.setScopeEnabled(
    { id, scopeId: 'chat:write', enabled: true },
    local,
  );
  expect(change.value.reconsent).toEqual([accountId]);
  const result = await state.accounts.checkAccount({ id, accountId }, local);
  expect(result.value).toMatchObject({
    status: 'expired',
    statusReason: { key: 'integrations.secrets_unreadable' },
  });
  expect(deps.mcp.test).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('L02 AC 22 and L16 AC 24: a detached account stays expired on check until reconnect', async () => {
  const { accounts, id, accountId, state, send } = await forge('github');
  state.k.db.write((tx) => transientContent.sanitize(tx.conn));
  const result = await accounts.checkAccount({ id, accountId }, local);
  expect(result.value).toMatchObject({
    status: 'expired',
    statusReason: { key: 'integrations.secrets_unreadable' },
  });
  expect(send).toHaveBeenCalledOnce();
  const value = await accounts.connectMethods(
    { id, mode: { kind: 'reconnect', accountId } },
    local,
  );
  expect(value.some((m) => m.type === 'token' && m.available)).toBe(true);
});

it('L16 AC 37: repository SSO survives a successful identity probe until checkAccount', async () => {
  const { accounts, id, accountId, k, notify, send } = await forge('github');
  await expect(k.sourceBrowse({ brand: 'github', accountId })).rejects.toBeDefined();
  expect(accounts.account(id, accountId)).toMatchObject({
    status: 'error',
    statusReason: { key: 'integrations.sso_required' },
  });
  expect(send.mock.calls.map(([r]) => new URL(r.url).pathname)).toEqual([
    '/user',
    '/user/repos',
    '/user',
  ]);
  expect(notify).toHaveBeenCalledWith(expect.anything(), {
    integrationId: id,
    accountId,
    reason: 'sso_required',
  });
  expect((await accounts.checkAccount({ id, accountId }, local)).value.status).toBe('connected');
});

it.each(['github', 'gitlab'] as const)(
  'L16 AC 3: %s native identity stores only an allowed avatar blob',
  async (id) => {
    const url =
      id === 'github'
        ? 'https://avatars.githubusercontent.com/u/77'
        : 'https://gitlab.com/uploads/77.png';
    const { accounts, fetchImage, accountId } = await forge(id, url + '?private=drop#fragment');
    expect(fetchImage).toHaveBeenCalledWith({ url });
    await vi.waitFor(() => expect(accounts.account(id, accountId).avatarBlobId).toMatch(/^blb_/));
    expect(fetchImage).toHaveBeenCalledOnce();
    expect(JSON.stringify(accounts.view(id))).not.toContain(url);
  },
);

it('L16 AC 3: malformed avatar metadata cannot prevent adoption', async () => {
  const { accounts, fetchImage, accountId, id } = await forge('github', { url: 'invalid' });
  expect(accounts.account(id, accountId).status).toBe('connected');
  expect(fetchImage).not.toHaveBeenCalled();
});

it('L13 AC 16 and L13 AC 29: Notion REST stops before disconnect finishes even with a late page', async () => {
  const { add, k, send, tokenForm, probeApi, state, deps } = await fixture();
  const id = 'notion';
  const accountId = add(id, ['notion-search']);
  const { requestId } = await tokenForm(id);
  probeApi.mockResolvedValue({
    externalId: accountId,
    scopes: ['read_content'],
    allowedOrigins: ['https://api.notion.com'],
  });
  await state.policy.setApiCredential({ id, accountId, secretFormId: requestId }, local);
  const request = deferred<AbortSignal>();
  const late = deferred<Response>();
  send
    .mockImplementationOnce(async (req) => {
      request.resolve(req.signal);
      return late.promise;
    })
    .mockResolvedValueOnce(Response.json({ results: [], has_more: false }));
  const stop = deferred<void>();
  const stopping = deferred<void>();
  vi.spyOn(deps.mcp, 'stop').mockImplementation(async () => {
    stopping.resolve();
    await stop.promise;
  });
  const browsing = k.sourceBrowse({ brand: id, accountId }).then(
    () => true,
    () => false,
  );
  const signal = await request.promise;
  const removal = state.accounts.disconnectAccount({ id, accountId }, local);
  await stopping.promise;
  const aborted = signal.aborted;
  late.resolve(Response.json({ results: [], has_more: true, next_cursor: 'second' }));
  const completed = await browsing;
  stop.resolve();
  await removal;
  expect(aborted).toBe(true);
  expect(completed).toBe(false);
  expect(send).toHaveBeenCalledOnce();
});
