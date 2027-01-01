import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import { claudeDesktop, connectClaude, kind } from './m6-cli-fixture';
import { acpDesktop, connect, register } from './m6-acp-client-fixture';

const desktop = claudeDesktop(startVisionProvider);

it.each(['an explicit detection', 'the background pass after boot'])(
  'L05 §5.3 R4060: %s keeps the authority of a turn that waits for approval',
  { timeout: 60_000 },
  async (trigger) => {
    const app = await acpDesktop();
    const amber = await register(app, 'Amber');
    const chat = await connect(app, amber.child, amber.kind, amber.connectionId);
    const { runId } = (await chat.send('permission')).value;
    await app.waitForRun(runId, 'waiting_approval');
    const pending = async () => (await app.client.approvals.list({ state: 'pending' })).items;
    const [approval] = await pending();
    if (!approval) throw new Error('Missing approval');
    const detected = () =>
      app.db
        .prepare("select count(*) from events where name='runtime.detected' and payload like ?")
        .pluck()
        .get('%' + amber.kind + '%') as number;
    const before = detected();
    if (trigger.startsWith('an explicit')) await app.client.runtimes.detect({ kind: amber.kind });
    else app.clock.advance(5000);
    await expect.poll(detected, { timeout: 15_000 }).toBeGreaterThan(before);

    expect(await pending()).toHaveLength(1);
    await app.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
    await app.waitForRun(runId);
    expect(amber.child.lines().at(-1)).toBe('permission once');
  },
);

it.skipIf(process.platform === 'win32').each(['the same boot', 'a restart'])(
  'L05 §4.2 R4062: an agent works again after its CLI was missing during one detection (%s)',
  { timeout: 60_000 },
  async (when) => {
    const app = await desktop();
    const { client, conversationId } = await connectClaude(app);
    const bin = join(app.home, 'claude');
    const body = readFileSync(bin);
    const send = () =>
      app.client.sessions.send({ conversationId, text: 'hello', delivery: 'queue', uploadIds: [] });
    unlinkSync(bin);
    expect((await client.runtimes.detect({ kind })).value[0]).toMatchObject({
      installed: false,
      credentials: [{ status: 'error' }],
    });
    await expect(send()).rejects.toMatchObject({ code: 'agent.no_model' });
    writeFileSync(bin, body, { mode: 0o700 });
    if (when === 'the same boot')
      expect((await client.runtimes.detect({ kind })).value[0]).toMatchObject({
        installed: true,
        credentials: [{ status: 'ok' }],
      });
    else {
      await app.restart();
      app.clock.advance(5000);
      await expect
        .poll(
          async () =>
            (await app.client.runtimes.list({})).find((r) => r.kind === kind)?.credentials[0]
              ?.status,
          { timeout: 15_000 },
        )
        .toBe('ok');
    }
    await app.waitForRun((await send()).value.runId);
  },
);
