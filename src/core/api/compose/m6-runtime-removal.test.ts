import { existsSync } from 'node:fs';
import { expect, it } from 'vitest';
import { POLL } from './m4-fixture';
import { acpDesktop, connect, register, twoTurns } from './m6-acp-client-fixture';

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function session() {
  const app = await acpDesktop();
  const amber = await register(app, 'Amber');
  const chat = await connect(app, amber.child, amber.kind, amber.connectionId);
  const dir = app.db
    .prepare('select config_dir from provider_credentials where id=?')
    .pluck()
    .get(chat.credentialId) as string;
  expect(existsSync(dir)).toBe(true);
  return { app, chat, dir };
}

it.each(['credential', 'connection'])(
  'L05 §5.5 R4063: removing a CLI %s stops its idle process before deleting its directory',
  { timeout: 60_000 },
  async (target) => {
    const { app, chat, dir } = await session();
    const pid = await twoTurns(chat);
    const { providers } = app.client;
    if (target === 'credential')
      await providers.removeCredential({ id: chat.credentialId, force: true });
    else await providers.removeConnection({ id: chat.connectionId, force: true });
    await expect.poll(() => existsSync(dir), POLL).toBe(false);
    expect(alive(pid)).toBe(false);
    expect(
      app.db
        .prepare("select ended_at is not null from processes where owner='runtime' and pid=?")
        .pluck()
        .get(pid),
    ).toBe(1);
    expect(
      app.db
        .prepare('select state,external_id from runtime_sessions where session_id=?')
        .get(chat.target.sessionId),
    ).toEqual({ state: 'lost', external_id: null });
  },
);

it(
  'L05 §5.5 R4063: removing a CLI login holds the turn that uses it',
  { timeout: 60_000 },
  async () => {
    const { app, chat, dir } = await session();
    const { runId } = (await chat.send('permission')).value;
    await app.waitForRun(runId, 'waiting_approval');
    await app.client.providers.removeCredential({ id: chat.credentialId, force: true });
    await app.waitForRun(runId, 'held');
    expect((await app.client.approvals.list({ state: 'pending' })).items).toEqual([]);
    await expect.poll(() => existsSync(dir), POLL).toBe(false);
  },
);
