import { expect, it, onTestFinished, vi } from 'vitest';
import * as engine from '../../engine';
import { acpDesktop, connect, register, twoTurns } from './m6-acp-client-fixture';

it('R3920: the desktop preserves the original session when a CLI role changes at the deadline', async () => {
  // The registry currently disables CLI one-shot calls. Simulate only that capability and delay.
  const setup = vi.spyOn(engine, 'createCliEngine');
  onTestFinished(() => {
    setup.mockRestore();
  });
  const app = await acpDesktop();
  const { child, kind, connectionId } = await register(app, 'Amber');
  const chat = await connect(app, child, kind, connectionId);
  await twoTurns(chat);
  const deps = setup.mock.calls[0]?.[1];
  const cli = setup.mock.results[0];
  if (!deps || cli?.type !== 'return') throw new Error('Missing runtime engine');
  const policy = deps.role;
  const transfer = vi.spyOn(cli.value, 'transfer');
  const oneShot = deps.oneShot;
  const started = vi.fn();
  const finished = vi.fn();
  const delayed = vi.spyOn(deps, 'oneShot').mockImplementation((request, scope) => {
    if (request.purpose !== 'handoff') return oneShot(request, scope);
    started();
    return new Promise((_, reject) => {
      request.signal.addEventListener(
        'abort',
        () => {
          finished();
          reject(request.signal.reason);
        },
        { once: true },
      );
    });
  });
  const resolve = policy.resolveRole.bind(policy);
  let revision = 'initial';
  const changed = vi.spyOn(policy, 'resolveRole').mockImplementation((role, options) => {
    if (role !== 'title' || options?.forModelId !== chat.modelId) return resolve(role, options);
    return {
      modelId: chat.modelId,
      runtime: 'acp',
      cli: { credentialId: chat.credentialId, installation: kind, revision },
    };
  });
  onTestFinished(() => {
    changed.mockRestore();
    delayed.mockRestore();
    transfer.mockRestore();
  });
  const current = () =>
    app.db
      .prepare('select active_session_id,model_id from conversations where id=?')
      .get(chat.conversationId);
  const before = current();
  const job = app.client.conversations.switchModel({
    id: chat.conversationId,
    providerConnectionId: app.model.providerId,
    modelId: app.model.modelId,
  });
  await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
  const operation = transfer.mock.results[0];
  if (operation?.type !== 'return') throw new Error('Missing handoff');
  revision = 'replacement';
  app.clock.advance(60_000);
  // The RPC can time out first. Its handler must still reject the stale write.
  await expect(job).rejects.toMatchObject({ code: 'rpc.timeout' });
  await expect(operation.value).rejects.toMatchObject({ code: 'handoff.failed' });
  expect(finished).toHaveBeenCalledOnce();
  expect(current()).toEqual(before);
  expect(
    app.db
      .prepare('select id from sessions where predecessor_session_id=?')
      .all(chat.target.sessionId),
  ).toEqual([]);
  expect(await app.calls()).toEqual([]);
});
