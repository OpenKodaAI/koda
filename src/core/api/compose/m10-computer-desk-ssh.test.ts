import { spawn } from 'node:child_process';
import { describe, expect, it, onTestFinished } from 'vitest';
import { AT_THE_SCREEN, deskLog, resourcesWithDesk } from '../../../../test/fixtures/fake-desk';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, turn } from './m4-fixture';
import { call, done, programOf, withHostAgent } from './m10-host-agent-fixture';

/** The screen of a host without a Core: this computer works there over SSH (L23 §5.11). */

const connected = withHostAgent(() => startFakeProviderServer([...defaultRoutes]));

/**
 * The commands of the fake host run on this computer, so its `/proc` has the programs of everybody
 * here. One of another test, or of a desktop with Wayland, is not one of the host.
 */
const onlyOf = (pid: number | undefined) => `from=$(readlink /proc/$$/fd/0)
case $from in
  /proc/${String(pid)}/environ) ;;
  /proc/*/environ) exit 0 ;;
esac
command -p tr "$@"`;

/** A host whose user is at the screen, and one of their programs. */
async function withScreen(there = true) {
  const session = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], {
    env: {
      PATH: process.env['PATH'],
      ...(there ? { DISPLAY: ':77', XAUTHORITY: '/home/ada/.X' } : {}),
    },
    stdio: 'ignore',
  });
  onTestFinished(() => void session.kill('SIGKILL'));
  const h = await connected({
    resourcesDir: resourcesWithDesk(),
    before(home) {
      programOf(home, 'who', there ? AT_THE_SCREEN.split('\n').slice(1).join('\n') : 'exit 0');
      programOf(home, 'tr', onlyOf(session.pid));
    },
  });
  await h.t.client.settings.set({ key: 'computer.desktop.enabled', value: true });
  const until = <T>(read: () => T) => expect.poll(() => (h.t.clock.advance(0), read()), POLL);
  const ops = () => deskLog(h.home).map(({ op }) => op);
  const pending = () =>
    h.t.db
      .prepare("select id, tool_name, options, details from approvals where state = 'pending'")
      .all() as { id: `apr_${string}`; tool_name: string; options: string; details: string }[];
  const answer = (yes: boolean) =>
    h.t.client.approvals.answer({
      ...{ approvalId: pending()[0]!.id, answer: yes ? 'allow-once' : 'deny' },
      clickAt: h.t.clock.now(),
    });
  const live = async () => (await h.t.client.computer.status({})).live;
  return { ...h, until, ops, pending, answer, live };
}
const look = turn([call('computer', { action: 'screenshot' })]);
const SLOWLY = { ...done, delayMs: 24 * 3_600_000 };

describe.skipIf(process.platform !== 'linux')('the screen of a host without a Core', () => {
  it('L23 §5.11: koda-desk starts in the session of its user, and the kill switch ends it', async () => {
    const h = await withScreen();
    await h.t.load([look, SLOWLY]);
    const { runId } = await h.send(await h.session(), 'Look at the screen');
    await h.until(h.pending).toHaveLength(1);
    expect(h.pending()[0]).toMatchObject({ tool_name: 'computer' });
    expect(JSON.parse(h.pending()[0]!.options)).toEqual(['allow-once', 'deny']);
    // The question names the host: the words about "this computer" would be wrong.
    expect(JSON.parse(h.pending()[0]!.details)).toEqual([
      { labelKey: 'guardrails.detail.host', value: 'studio' },
      { labelKey: 'computer.desktop.start_warning_host', value: 'true' },
    ]);
    expect(deskLog(h.home)).toEqual([
      // The way to the screen, and nothing of Koda or of the connection.
      { op: 'started', args: ['stdio'], display: ':77', authority: '/home/ada/.X', others: [] },
      { op: 'displays' },
      { op: 'show', display: 'DP-1', agent: 'Rune', locale: 'en' },
    ]);
    await h.answer(true);
    await h.until(() => h.calls(runId)).toMatchObject([{ status: 'done' }]);
    expect(await h.live()).toMatchObject([
      { hostId: h.id, kind: 'desktop', state: 'active', runId, actionCount: 1 },
    ]);
    expect(h.ops()).toContain('capture');
    await h.t.client.guardrails.engageKillSwitch({});
    await h.until(h.ops).toContain('ended');
    expect(h.ops()).toContain('releaseAll');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'paused' });
    expect(await h.live()).toEqual([]);
  });

  it('L23 §5.11: a lost connection ends the program and the session', async () => {
    const h = await withScreen();
    await h.t.load([look, SLOWLY]);
    const { runId } = await h.send(await h.session(), 'Look at the screen');
    await h.until(h.pending).toHaveLength(1);
    await h.answer(true);
    await h.until(() => h.calls(runId)).toMatchObject([{ status: 'done' }]);
    h.fake.link.cut();
    await h.until(h.ops).toContain('ended');
    await h
      .until(() => h.t.db.prepare('select state, end_reason, host_id from computer_sessions').all())
      .toEqual([{ state: 'ended', end_reason: 'failed', host_id: h.id }]);
  });

  it('L23 §5.11: a run of a host without a screen has no tool for one, and neither has this computer', async () => {
    const h = await withScreen(false);
    await h.t.load([done]);
    const { runId } = await h.send(await h.session(), 'Hello');
    await h.becomes(runId, { status: 'completed' });
    const [asked] = await h.t.calls();
    expect(JSON.stringify(asked)).toContain('"name":"browser_open"');
    expect(JSON.stringify(asked)).not.toContain('"name":"computer"');
    expect(h.ops()).toEqual([]);
  });
});
