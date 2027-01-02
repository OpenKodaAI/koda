import { expect, it, vi } from 'vitest';
import { accessFixture } from '../../../../test/fixtures/m6-runtime-access';
import { resolveEffort } from '../../catalogue';
import { nativeRoutingOf } from './runner-routing';
import { runtimeAccess } from './m6-runtime-access';

async function setup() {
  const h = await accessFixture();
  const skillsSynced = vi.fn(() => true);
  const access = runtimeAccess({
    ...h,
    skillsSynced,
    modes: { allowed: (_chat, _agent, own) => own },
    policy: { pin: h.pin },
    installations: () => ({ facts: h.facts }),
    enforcement: () => policy,
  });
  const policy = h.enforcement(access.target);
  const routing = nativeRoutingOf(
    h,
    h.providers,
    { pin: h.pin, fallbacks: () => [], policy: { isCrossingHop: () => false } },
    { effort: { resolve: resolveEffort } },
  );
  return { ...h, access, skillsSynced, routing };
}
it('L05 AC 14: reevaluate skill materialization for the current runtime session', async () => {
  const { access, request, skillsSynced } = await setup();
  const target = access.authorize(request);
  expect(target.skillsSynced).toBe(true);
  expect(access.current(request, target)).toBe(true);
  expect(access.current(request, { ...target, revision: target.revision + '-old' })).toBe(false);
  expect(skillsSynced).toHaveBeenCalledOnce();
  expect(skillsSynced).toHaveBeenCalledWith({
    runtime: 'codex',
    hostId: null,
    agentId: request.agentId,
    sessionId: request.sessionId,
    external: false,
  });
  skillsSynced.mockReturnValue(false);
  expect(access.authorize(request).skillsSynced).toBe(false);
});
const blocked = expect.objectContaining({ code: 'runtime.blocked_by_policy' });
it('R4190: a session that is about to open is judged by its conversation, once', async () => {
  const { access, request, skillsSynced, db, ids } = await setup();
  const opening = { ...request, sessionId: ids.next('ses'), opensSession: true };
  const target = access.authorize(opening);
  const { skillsSynced: _, ...stored } = access.authorize(request);
  expect(target).toEqual(stored);
  expect(skillsSynced).toHaveBeenCalledOnce();
  // Nothing kept from that check stands in for a stored session.
  expect(access.current(opening, target)).toBe(false);
  expect(() => access.authorize({ ...opening, opensSession: false })).toThrow(blocked);
  const login = db.conn.prepare('update provider_credentials set status=? where id=?');
  login.run('signed-out', target.credentialId);
  expect(() => access.authorize(opening)).toThrow(
    expect.objectContaining({ code: 'provider.cli_signed_out' }),
  );
  login.run('ok', target.credentialId);
  expect(() => access.authorize({ ...opening, agentId: ids.next('agt') })).toThrow(blocked);
  expect(() => access.authorize({ ...opening, conversationId: ids.next('cnv') })).toThrow(blocked);
  const set = (sql: string) => db.conn.prepare(sql).run(request.conversationId);
  set("update conversations set permission_mode='plan' where id=?");
  expect(access.authorize(opening).mode).toBe('plan');
  set('update conversations set deleted_at=1 where id=?');
  expect(() => access.authorize(opening)).toThrow(blocked);
  set('update conversations set deleted_at=null where id=?');
  db.conn.prepare("update agents set state='archived' where id=?").run(request.agentId);
  expect(() => access.authorize(opening)).toThrow(blocked);
});
it('R4307: a thread that is about to open is judged by its agent, once', async () => {
  const { access, request, db, ids } = await setup();
  const opening = {
    ...request,
    sessionId: ids.next('ses'),
    conversationId: ids.next('cnv'),
    opensSession: true,
  };
  expect(() => access.authorize(opening)).toThrow(blocked);
  const target = access.authorize({ ...opening, opensThread: { hostId: null } });
  expect(access.current({ ...opening, opensThread: { hostId: null } }, target)).toBe(false);
  db.conn.prepare("update agents set state='archived' where id=?").run(request.agentId);
  expect(() => access.authorize({ ...opening, opensThread: { hostId: null } })).toThrow(blocked);
});
it('L05 AC 14: the selected account, disclosure and launch agree after a pin change', async () => {
  const { access, request, primary, second, pin, net } = await setup();
  const setupCalls = net.calls.slice();
  expect(setupCalls).toEqual([{ method: 'discoverLocal' }]);
  expect(access.kind(request)).toBe('codex');
  expect(access.agentCredential(request.agentId)).toBe(primary);
  expect(access.target({ sessionId: request.sessionId })).toMatchObject({
    mode: 'ask',
    targetKey: 'local',
    agentId: request.agentId,
  });
  expect(access.authorize(request)).toMatchObject({
    credentialId: primary,
    runtime: 'codex',
    mode: 'ask',
  });
  pin.mockReturnValue(second);
  expect(access.sessionCredential(request.agentId, request.sessionId)).toEqual({
    id: second,
    hostId: null,
  });
  expect(() => access.authorize({ ...request, credentialId: primary })).toThrow(blocked);
  expect(access.authorize(request).credentialId).toBe(second);
  expect(net.calls).toEqual(setupCalls);
});
it('L05 AC 23: two active channel members can use distinct accounts and removal closes access', async () => {
  const { db, ids, access, request, pin, second, primary } = await setup();
  const other = ids.next('agt'),
    { conversationId, sessionId, agentId } = request;
  db.conn
    .prepare(
      `insert into agents(id,name,name_key,role,mascot_seed,mascot_shape,mascot_hue,output_dir,sort_key,model_id,created_at,updated_at)
 values(?,'Bob','bob','Writer','s','bean','fog','/out',2,?,0,0)`,
    )
    .run(other, request.modelId);
  const otherCall = { ...request, agentId: other };
  expect(() => access.authorize(otherCall)).toThrow(blocked);
  db.conn.prepare("update conversations set kind='channel' where id=?").run(conversationId);
  const add = db.conn.prepare(
    "insert into conversation_members values(?,?,?,0,'created','system',?)",
  );
  add.run(conversationId, agentId, 'lead', 0);
  add.run(conversationId, other, 'member', 1);
  pin.mockImplementation((id) => (id === other ? second : null));
  expect(access.authorize(request).credentialId).toBe(primary);
  expect(access.authorize(otherCall).credentialId).toBe(second);
  expect(access.sessionCredential(other, sessionId)?.id).toBe(second);
  db.conn.prepare("update agents set state='archived' where id=?").run(other);
  expect(() => access.authorize(otherCall)).toThrow(blocked);
  db.conn.prepare("update agents set state='active' where id=?").run(other);
  db.conn.prepare('delete from conversation_members where agent_id=?').run(other);
  expect(() => access.authorize(otherCall)).toThrow(blocked);
  expect(access.authorize(request).credentialId).toBe(primary);
});
it('L05 AC 14: a closed or superseded session cannot borrow another account or host', async () => {
  const { access, request, db, facts, actual } = await setup();
  const { sessionId, conversationId } = request;
  expect(() => access.authorize({ ...request, conversationId: sessionId })).toThrow(blocked);
  facts.mockReturnValueOnce({ ...actual, hostId: 'elsewhere' });
  expect(() => access.authorize(request)).toThrow(blocked);
  facts.mockReturnValueOnce({ ...actual, runtime: 'acp' });
  expect(() => access.authorize(request)).toThrow(blocked);
  db.conn.prepare('update conversations set active_session_id=null where id=?').run(conversationId);
  expect(() => access.authorize(request)).toThrow(blocked);
  db.conn
    .prepare('update conversations set active_session_id=? where id=?')
    .run(sessionId, conversationId);
  db.conn.prepare("update sessions set status='closed' where id=?").run(sessionId);
  expect(() => access.authorize(request)).toThrow(blocked);
});
it('L05 AC 14: eligibility for future rotation cannot keep an old CLI pin active', async () => {
  const { providers, access, request, routing, pin, primary, second, facts, clock } = await setup();
  const desktop = { principal: 'local-desktop' as const };
  providers.facade.updateCredential({ id: primary, rotateOnLimit: true }, desktop);
  const run = { ...request, effort: 'high' as const };
  pin.mockReturnValue(primary);
  const before = routing.select(run);
  if (!before) throw new Error('Missing primary route');
  expect(access.authorize({ ...request, ...before })).toMatchObject({ credentialId: primary });
  facts.mockClear();
  pin.mockReturnValue(second);
  expect(() => access.authorize({ ...request, ...before })).toThrow(blocked);
  expect(facts).not.toHaveBeenCalled();
  expect(access.authorize(request).credentialId).toBe(second);
  providers.cooldowns.note(request.modelId, second, clock.now() + 60_000, true);
  const rotated = routing.select(run);
  expect(rotated).toMatchObject({ credentialId: primary, cooldownUntil: null });
  if (!rotated) throw new Error('Missing alternate route');
  const attempt = { ...request, ...rotated };
  const target = access.authorize(attempt);
  expect(target.credentialId).toBe(primary);
  clock.advance(60_000);
  expect(routing.select(run)?.credentialId).toBe(second);
  expect(access.current(attempt, target)).toBe(true);
  pin.mockReturnValue(primary);
  expect(access.current(attempt, target)).toBe(false);
  pin.mockReturnValue(second);
  providers.facade.updateCredential({ id: primary, rotateOnLimit: false }, desktop);
  expect(access.current(attempt, target)).toBe(false);
  expect(() => access.authorize(attempt)).toThrow(blocked);
});

it('L05 AC 14: disabled and disconnected logins cannot authorize a turn', async () => {
  const { access, request, db, primary } = await setup();
  db.conn.prepare("update provider_credentials set status='signed-out' where id=?").run(primary);
  expect(() => access.authorize({ ...request, credentialId: primary })).toThrow(
    expect.objectContaining({ code: 'provider.cli_signed_out' }),
  );
  db.conn.prepare("update provider_credentials set status='ok' where id=?").run(primary);
  db.conn.prepare('update provider_connections set enabled=0 where id=?').run(request.connectionId);
  expect(() => access.authorize(request)).toThrow(blocked);
});

it('L05 AC 5: a signed-out pin reaches the login hold without authorizing any work', async () => {
  const { db, routing, request, primary, second, access, pin, facts } = await setup();
  const run = { ...request, effort: 'high' as const };
  expect(routing.select(run)).toMatchObject({
    runtime: 'codex',
    credentialId: primary,
    effort: 'high',
  });
  pin.mockReturnValue(second);
  db.conn.prepare("update provider_credentials set status='signed-out' where id=?").run(second);
  expect(routing.select(run)).toMatchObject({ runtime: 'codex', credentialId: second });
  expect(routing.select(run, new Set([second]))).toBeNull();
  expect(() => access.authorize(run)).toThrow(
    expect.objectContaining({ code: 'provider.cli_signed_out' }),
  );
  expect(facts).not.toHaveBeenCalled();
  expect(() => access.authorize({ ...run, credentialId: primary })).toThrow(blocked);
  db.conn.prepare("update provider_credentials set status='ok' where id=?").run(second);
  expect(access.authorize(run)).toMatchObject({ credentialId: second });
});
