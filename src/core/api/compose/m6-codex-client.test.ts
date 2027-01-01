import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL } from './m4-fixture';
import { connectSubscription, noLauncher, twoTurns, withLauncher } from './m6-codex-client-fixture';

const server = () => startFakeProviderServer([...defaultRoutes]);

async function reopened() {
  const peer = await connectSubscription('codex', server);
  await peer.complete('Check the café', 1);
  await peer.app.restart();
  peer.closed(1);
  await peer.detect();
  return peer;
}

it.runIf(process.platform === 'win32').each(['codex', 'copilot'] as const)(
  'L05 §5.3: %s discovery on Windows refuses a bare POSIX launcher',
  async (kind) => {
    const { client } = await withLauncher(kind, server);
    expect((await client.runtimes.detect({ kind })).value).toMatchObject([
      { kind, installed: false, supported: false, flagEnabled: false },
    ]);
    await expect(
      client.runtimes.setFlag({ kind, enabled: true, disclosureVersion: 1 }),
    ).rejects.toMatchObject({
      code: 'runtime.version_unsupported',
    });
  },
);

it.skipIf(noLauncher)(
  'L05 AC 9, L05 AC 13, L05 AC 14: Codex receives two distinct queued prompts and refuses a disabled third turn',
  () => twoTurns('codex', server),
);

it.skipIf(noLauncher)(
  'L05 §5.6: a reopened Core resumes the stored Codex thread with the same policy',
  async () => {
    const { app, complete, trace, closed } = await reopened();
    await complete('Continue with résumé', 2);
    expect(trace()).toEqual([
      'account',
      'models',
      'thread/start',
      'turn-1',
      'account',
      'models',
      'thread/resume',
      'turn-2',
    ]);
    await app.restart();
    closed(2);
  },
);

it.skipIf(noLauncher).each([
  ['start', 'approval', false],
  ['start', 'sandbox', false],
  ['resume', 'approval', false],
  ['resume', 'sandbox', false],
  ['resume', 'sandbox', true],
] as const)(
  'L05 AC 9, R3762: thread/%s refuses a mismatched Codex %s before dispatch (root replaced: %s)',
  async (method, field, replaced) => {
    const resume = method === 'resume';
    const { app, send, trace, closed, noNative } = await (resume
      ? reopened()
      : connectSubscription('codex', server));
    writeFileSync(join(app.home, 'change-' + field), '');
    if (replaced) writeFileSync(join(app.home, 'replace-root'), '');
    const runId = await send('Continue with résumé');
    await app.waitForRun(runId, resume ? 'failed' : 'held');
    expect(trace()).toEqual([
      'account',
      'models',
      'thread/start',
      ...(resume ? ['turn-1', 'account', 'models', 'thread/resume'] : []),
      ...(replaced ? ['root-replaced'] : []),
    ]);
    expect(app.db.prepare('select id from usage_events where run_id=?').all(runId)).toEqual([]);
    closed(resume ? 2 : 1);
    if (resume)
      expect(
        app.db
          .prepare('select state,external_id,resumable,permission_mode from runtime_sessions')
          .all(),
      ).toEqual([{ state: 'lost', external_id: null, resumable: 0, permission_mode: 'plan' }]);
    const failure = replaced
      ? { error_code: 'guardrail.scope_race', pending: 1 }
      : { error_code: 'runtime.blocked_by_policy', pending: 0 };
    const result = app.db.prepare(`
      select hold_reason,error_code,
        (select count(*) from sandbox_commands where run_id=runs.id and scan_complete=0) pending
      from runs where id=?
    `);
    // A hold is published before the lease finishes scanning the working directory.
    await expect
      .poll(() => result.get(runId), POLL)
      .toEqual({
        hold_reason: resume ? null : 'runtime-unavailable',
        ...failure,
      });
    await noNative();
  },
);

it.skipIf(noLauncher).each(['codex', 'copilot'] as const)(
  'L05 §5.4 R4065: a %s login that ends during a session holds the run and is signed out',
  async (kind) => {
    const { app, complete, send } = await connectSubscription(kind, server);
    await complete('Check the café', 1);
    writeFileSync(join(app.home, 'sign-out'), '');
    const runId = await send('Continue with résumé');
    await app.waitForRun(runId, 'held');
    expect(app.db.prepare('select hold_reason,error_code from runs where id=?').get(runId)).toEqual(
      { hold_reason: 'runtime-unavailable', error_code: 'provider.cli_signed_out' },
    );
    expect(
      app.db.prepare("select status,last_error from provider_credentials where kind='cli'").all(),
    ).toEqual([{ status: 'signed-out', last_error: 'provider.cli_signed_out' }]);
  },
);
