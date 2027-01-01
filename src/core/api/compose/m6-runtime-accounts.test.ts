import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import { claudeDesktop, connectClaude, kind } from './m6-cli-fixture';

const desktop = claudeDesktop(startVisionProvider);

async function connected() {
  const app = await desktop();
  const { client, conversationId } = await connectClaude(app);
  const { providers, runtimes } = client;
  const connection = async () => (await providers.list({})).find((p) => p.brand === 'anthropic');
  const login = (await connection())?.credentials.find((c) => c.isDefault);
  if (!login) throw new Error('Missing default Claude login');
  expect(login).toMatchObject({ kind: 'cli', status: 'ok' });
  return { app, providers, runtimes, conversationId, connection, credentialId: login.id };
}

it.skipIf(process.platform === 'win32')(
  'L05 §4.2 removing a local CLI invalidates its logins and keeps consent for a later reinstall',
  async () => {
    const { app, providers, runtimes, connection, credentialId } = await connected();
    const second = (await runtimes.addLogin({ runtime: kind, isolated: true })).value.credentialId;
    expect(await connection()).toMatchObject({ status: 'connected' });
    await unlink(join(app.home, 'claude'));
    const [entry] = (await runtimes.detect({ kind })).value;
    expect(entry).toMatchObject({ installed: false, flagEnabled: true, disclosureAccepted: true });
    expect(entry?.credentials.map((row) => row.status)).toEqual(['error', 'error']);
    const after = await connection();
    expect(after?.status).toBe('error');
    for (const id of [credentialId, second])
      expect(after?.credentials.find((c) => c.id === id)).toMatchObject({
        status: 'error',
        lastError: 'runtime.not_installed',
      });
    expect(await providers.subscriptionOptions({})).toContainEqual(
      expect.objectContaining({ runtime: kind, installed: false, signedIn: false }),
    );
    expect(await app.calls()).toEqual([]);
  },
);

it.skipIf(process.platform === 'win32')(
  'L05 §5.4 a confirmed Claude authentication failure holds the run and signs out its login',
  async () => {
    const { app, runtimes, conversationId, connection, credentialId } = await connected();
    const {
      value: { runId },
    } = await app.client.sessions.send({
      conversationId,
      text: 'Report expired login',
      delivery: 'queue',
      uploadIds: [],
    });
    await app.waitForRun(runId, 'held');
    expect(
      app.db.prepare('select hold_reason, error_code from runs where id=?').get(runId),
    ).toMatchObject({ hold_reason: 'runtime-unavailable', error_code: 'provider.cli_signed_out' });
    expect(await connection()).toMatchObject({
      status: 'error',
      credentials: [
        { id: credentialId, status: 'signed-out', lastError: 'provider.cli_signed_out' },
      ],
    });
    expect((await runtimes.list({})).find((r) => r.kind === kind)?.credentials).toMatchObject([
      { id: credentialId, status: 'signed-out' },
    ]);
    expect(await app.calls()).toEqual([]);
  },
);
