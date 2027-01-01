import { describe, expect, it } from 'vitest';
import { KodaError } from '../../kernel';
import type { HostCommand } from '../../hosts';
import { hostAround, type HostAroundDeps, type HostRoom } from './m10-host-around';

/** What goes around one command on a host, step by step, against parts that only take notes. */

const COMMAND: HostCommand = {
  argv: ['/bin/sh', '-c', 'curl x.test'],
  cwd: '/home/ada/w',
  env: {},
};
const PROXY = 'http://koda:token@127.0.0.1:4100';
const room: HostRoom = {
  read: [],
  write: ['/home/ada/w'],
  denylist: ['/home/ada/.koda'],
  run: { runId: 'run_1', agentId: 'agt_1', tempDir: '/tmp/koda-run_1' },
};

function rig({
  relays = true,
  bridge = true,
  forwarding = true,
  free = false,
  connected = false,
  said = { refused: false, failed: false, blocked: false },
} = {}) {
  const log: string[] = [];
  const note = (line: string) => void log.push(line);
  const deps: HostAroundDeps = {
    egress: {
      open: () =>
        Promise.resolve({
          port: 4_100,
          proxyUrl: PROXY,
          connected: () => connected,
          blockedHosts: () => ['other.test'],
          close: () => Promise.resolve(note('listener closed')),
        }) as never,
    },
    taint: { connected: () => note('tainted') } as never,
    network: { take: () => free, missed: () => note('asked for the network') },
    homeOf: () => '/home/ada',
    relays: () => relays,
    found: (_, what) => note(`found ${what}`),
    changed: async (_, files) => note(`changed ${(await files()).length}`),
  };
  const driver = {
    boxes: {
      relay: () => Promise.resolve(bridge),
      door: () => {
        if (!forwarding) return Promise.reject(new KodaError('host.forwarding_denied'));
        note('door opened');
        return Promise.resolve({ close: () => Promise.resolve(note('door closed')) });
      },
      confined: (_: string, command: HostCommand, { way }: { way: string }) => {
        note(
          `confined ${typeof way === 'object' ? 'door' : way} ${command.env['HTTP_PROXY'] ? 'with a proxy' : ''}`.trim(),
        );
        return Promise.resolve(command);
      },
      noted: (_: string, command: HostCommand) => {
        note('noted');
        return command;
      },
      said: () => Promise.resolve(said),
      changed: () => Promise.resolve([]),
    },
  } as never;
  const start = (sandboxed: boolean, opts: object = {}) =>
    hostAround(
      deps,
      'hst_1',
      room,
    )({
      id: 'prc_1',
      command: COMMAND,
      opts: { owner: 'tool', runId: 'run_1', stepId: 'stp_1', sandboxed, ...opts } as never,
      driver,
    });
  return { log, driver, start };
}

describe('what goes around a command on a host', () => {
  it('L24b AC 21: opens the door first and closes it before anything else is looked at', async () => {
    const { log, driver, start } = rig({ connected: true });
    const around = await start(true);
    expect(log).toEqual(['door opened', 'confined door with a proxy']);
    expect(around?.egress?.blockedHosts()).toEqual(['other.test']);
    await around?.after(driver, 0);
    expect(log.slice(2)).toEqual(['door closed', 'listener closed', 'tainted', 'changed 0']);
    // The end is told once more after a lost link.
    await around?.after(null, null);
    expect(log).toHaveLength(6);
  });

  it('L24b AC 66: goes on without a network where the host lets no door open', async () => {
    const { log, driver, start } = rig({
      forwarding: false,
      said: { refused: false, failed: false, blocked: true },
    });
    const around = await start(true);
    expect(log).toEqual(['listener closed', 'found no_relay', 'confined none']);
    expect(around?.egress?.blockedHosts()).toEqual([]);
    await around?.after(driver, 6);
    expect(around?.egress?.blockedHosts()).toEqual(['*']);
    expect(log.slice(3)).toEqual(['asked for the network', 'changed 0']);
  });

  it('L24b AC 66: does without the door where the program for it cannot run', async () => {
    const { log, start } = rig({ bridge: false });
    await start(true);
    expect(log).toEqual(['found no_relay', 'confined none']);
  });

  it('L09 AC 81: gives the network of the host only to the command that has a yes', async () => {
    const { log, driver, start } = rig({ relays: false, free: true });
    const around = await start(true);
    expect(log).toEqual(['confined host']);
    await around?.after(driver, 0);
    expect(log.slice(1)).toEqual(['tainted', 'changed 0']);
  });

  it('L09 AC 48: a sandbox that does not start denies the command and is remembered', async () => {
    const { log, driver, start } = rig({
      relays: false,
      said: { refused: true, failed: true, blocked: false },
    });
    const around = await start(true);
    await expect(around?.after(driver, 125)).rejects.toMatchObject({
      code: 'guardrail.denied',
      messageRef: { params: { reason: 'sandbox_unavailable' } },
    });
    expect(log).toEqual(['confined none', 'found no_sandbox']);
    // The command itself may end with that number.
    const own = rig({ relays: false });
    const other = await own.start(true);
    await other?.after(own.driver, 125);
    expect(own.log).toEqual(['confined none', 'changed 0']);
  });

  it('looks after a command without a sandbox, and leaves other work alone', async () => {
    const { log, driver, start } = rig();
    const around = await start(false);
    await around?.after(null, null);
    await around?.after(driver, 0);
    expect(log).toEqual(['noted', 'tainted', 'changed 0']);
    expect(await start(false, { owner: 'git' })).toBeNull();
  });
});
