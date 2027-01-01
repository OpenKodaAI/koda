import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished } from 'vitest';
import { shortFolder } from '../../../../test/fixtures/short-folder';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import type { Link } from '../../../../test/fake-ssh/link';
import type { FakeSshOptions, TestKey } from '../../../../test/fake-ssh';
import { desktopFixture, POLL, turn, type DesktopOptions } from './m4-fixture';
import { hostsOf } from './m10-hosts-fixture';

/** An agent with full access and an SSH host that it may work on, in the composed Core. */

export const call = (name: string, args: object) => ({ toolCall: { name, args } });
export const shell = (command: string) => turn([call('shell', { command })]);
export const done = turn([{ text: 'Done.' }]);

/** The server of the host. Without one it is a fake whose commands run on this computer. */
interface Server {
  host: string;
  port: number;
  username?: string;
  hostKey: { fingerprint: string };
  link: Link;
  home: string;
  /** What this computer calls that folder, when the host has another name for it. */
  here?: string;
}

interface Options extends DesktopOptions {
  /**
   * What the fake host has of a sandbox. `none` keeps the tests of other things away from what this
   * computer can do. `real` is the one of this computer.
   */
  sandbox?: 'none' | 'real';
  /** Whether a person already said yes to commands without a sandbox. They did by default. */
  accepted?: boolean;
  /** Puts something into the home folder of the fake host before anybody connects. */
  before?: (home: string) => void;
  /** What else the fake server is told. */
  ssh?: Partial<FakeSshOptions>;
  /** A home folder whose name leaves no room for a socket. */
  deepHome?: boolean;
}

export const withHostAgent = (
  start: Parameters<typeof desktopFixture>[0],
  there?: () => { server: Server; key: TestKey },
  runtimeHost?: Parameters<typeof desktopFixture>[3],
) => {
  return ({ sandbox = 'none', accepted = true, before, ssh, deepHome, ...options }: Options = {}) =>
    agentWithHost(
      desktopFixture(start, undefined, undefined, runtimeHost, () => options),
      { sandbox, accepted, before, ssh, deepHome },
      there?.(),
    );
};

/** A program of this name in front of the one of this computer. */
export function programOf(home: string, name: string, script: string): void {
  mkdirSync(join(home, 'bin'), { recursive: true });
  writeFileSync(join(home, 'bin', name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

async function agentWithHost(
  desktop: ReturnType<typeof desktopFixture>,
  {
    sandbox,
    accepted,
    before,
    ssh,
    deepHome,
  }: Required<Pick<Options, 'sandbox' | 'accepted'>> & {
    [K in 'before' | 'ssh' | 'deepHome']: Options[K] | undefined;
  },
  there?: { server: Server; key: TestKey },
) {
  const t = await desktop();
  const hosts = hostsOf(t, there?.key);
  const root = shortFolder('koda-host-');
  const temp = deepHome
    ? join(root, 'a-user-with-a-long-name-on-a-big-computer-of-a-company')
    : root;
  mkdirSync(temp, { recursive: true });
  // On macOS the login shell puts the folders of the system before everything that it was given.
  if (!there) writeFileSync(join(temp, '.profile'), 'PATH="$HOME/bin:$PATH"\n');
  const fake: Server = there?.server ?? {
    ...(await hosts.server({
      home: temp,
      env: { PATH: `${temp}/bin:${process.env['PATH'] ?? '/usr/bin:/bin'}` },
      ...ssh,
    })),
    home: temp,
  };
  if (sandbox === 'none')
    for (const name of ['bwrap', 'sandbox-exec']) programOf(temp, name, 'exit 1');
  before?.(temp);
  const { home } = fake;
  const id = await hosts.add('studio', fake);
  onTestFinished(() => {
    for (const run of t.db.prepare('select id from runs').pluck().all() as string[])
      rmSync(join(tmpdir(), `koda-${run}`), { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });
  await hosts.trust(id, fake);
  // The first look at the host begins when it is online.
  await expect
    .poll(async () => {
      t.clock.advance(0);
      return (await t.client.hosts.get({ id })).capabilities?.folders?.home;
    }, POLL)
    .toBe(home);
  if (accepted)
    await t.client.guardrails.setAllowUnsandboxed({ hostId: id, value: true, acknowledge: true });
  const form = tableForm(t.model.providerId, {
    name: 'Rune',
    modelId: t.model.modelId,
    permissions: {
      mode: 'full-access',
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: true,
      canPublish: false,
      audience: 'only-me',
    },
  });
  const { value: agent } = await t.client.agents.create({ form });
  const { here = home } = fake;
  const folder = join(here, 'koda', 'agents', `rune-${agent.id.slice(-6).toLowerCase()}`);
  const session = async () =>
    (
      await t.client.conversations.create({
        kind: 'session',
        title: 'Work there',
        agentIds: [agent.id],
        hostId: id,
      })
    ).value.id;
  const send = async (conversationId: `cnv_${string}`, text: string) =>
    (await t.client.sessions.send({ conversationId, text, uploadIds: [], delivery: 'queue' }))
      .value;
  const run = (runId: string) =>
    t.db.prepare('select status, hold_reason from runs where id = ?').get(runId);
  /** The clock of the desktop goes on while the test waits. */
  const becomes = (runId: string, wanted: object) =>
    expect
      .poll(() => {
        t.clock.advance(0);
        return run(runId);
      }, POLL)
      .toMatchObject(wanted);
  /** A link that was lost is tried again after a while. */
  const reconnects = (runId: string) =>
    expect
      .poll(async () => {
        if ((await hosts.state(id)) === 'backoff') t.clock.advance(5_000);
        t.clock.advance(0);
        return run(runId);
      }, POLL)
      .toMatchObject({ status: 'completed' });
  const calls = (runId: string) =>
    t.db
      .prepare(
        `select tool_name, status, error_code from tool_calls where run_id = ? order by rowid`,
      )
      .all(runId);
  const results = () => t.calls().then((made) => JSON.stringify(made).replaceAll('\\n', '\n'));
  const audit = () =>
    (
      t.db
        .prepare("select principal, payload from events where name = 'host.exec' order by rowid")
        .all() as { principal: string; payload: string }[]
    ).map(({ principal, payload }) => ({ principal, ...(JSON.parse(payload) as object) }));
  return {
    t,
    folder,
    reconnects,
    hosts,
    home,
    fake,
    id,
    agent,
    session,
    send,
    run,
    becomes,
    calls,
    results,
    audit,
  };
}
