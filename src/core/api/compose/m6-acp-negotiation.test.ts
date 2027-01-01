import { expect, it } from 'vitest';
import { acpDesktop, closeSession, connect, register, retired } from './m6-acp-client-fixture';

it.each(['idle exit', 'restart'])(
  'L05 AC 16 resumes ACP after %s with the negotiated model and effort',
  async (condition) => {
    const app = await acpDesktop();
    const { child, kind, connectionId } = await register(app, 'Amber', { mode: 'resumable' });
    const chat = await connect(app, child, kind, connectionId);
    const { target, credentialId, send } = chat;
    const { providers, runtimes } = app.client;
    const models = await providers.models({ connectionId });
    expect(models.find((m) => m.id === chat.modelId)?.efforts).toEqual(['low', 'high']);
    expect((await runtimes.capabilities({ credentialId })).resume).toBe(true);
    const other = await register(app, 'Indigo', { alreadyEnabled: true });
    const login = (await runtimes.addLogin({ runtime: other.kind, isolated: true })).value;
    expect((await runtimes.capabilities(login)).resume).toBe(false);
    expect((await runtimes.capabilities(target)).resume).toBe(true);

    const run = async (prompt: string) => {
      const {
        value: { runId },
      } = await send(prompt);
      await app.waitForRun(runId);
      const pid = Number(child.lines().at(-1)?.split(' ').at(-1));
      expect(pid).toBeGreaterThan(0);
      expect(
        app.db
          .prepare("select effective_effort from steps where run_id=? and kind='model'")
          .pluck()
          .get(runId),
      ).toBe('high');
      return pid;
    };
    const first = await run('first');
    const session = () =>
      app.db
        .prepare(
          'select state, external_id, resumable from runtime_sessions where session_id=? and agent_id=?',
        )
        .get(target.sessionId, target.agentId);
    expect(session()).toMatchObject({ state: 'live', external_id: 'session-Amber', resumable: 1 });
    app.clock.advance(10 * 60_000);
    await retired(chat, first);
    expect(session()).toMatchObject({ state: 'idle', external_id: 'session-Amber', resumable: 1 });
    if (condition === 'restart') {
      await app.restart();
      await app.client.runtimes.detect({ kind });
    }
    const second = await run('second');
    expect(session()).toMatchObject({ state: 'live', external_id: 'session-Amber', resumable: 1 });
    const init = 'initialize ' + credentialId;
    expect(child.lines()).toEqual([
      init,
      'probe',
      init,
      'session koda',
      'selected',
      'high',
      'prompt first ' + first,
      ...(condition === 'restart' ? [init, 'probe'] : []),
      init,
      'load session-Amber',
      'selected',
      'high',
      'prompt second ' + second,
    ]);
    expect(await app.calls(connectionId)).toHaveLength(0);
    await closeSession(chat, second);
  },
);
