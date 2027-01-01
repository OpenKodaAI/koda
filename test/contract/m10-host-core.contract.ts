import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import WebSocket from 'ws';
import { hostServesContract } from '@koda/contracts/link';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { MIGRATIONS } from '../../src/core/db';
import { EXIT_CODES, realClock } from '../../src/core/kernel';
import { tempDir } from '../../src/core/kernel/testing';
import {
  challengeHost,
  compatibilityOf,
  linkClient,
  openChannel,
  WIRE_BYTES,
  wireOf,
} from '../../src/core/link';
import { CORE_CLI } from './real-core';
import { REAL_CORE_LEG } from './transport';

/** The program that an SSH host starts, as its own process (L24b §5.13). */

const NAMESPACE = '01J00000000000000000000H0T';

function fixture() {
  const dir = tempDir('koda-host-core-');
  onTestFinished(dir.cleanup);
  const space = join(dir.path, '.koda/n', NAMESPACE);
  for (const folder of ['data', 'run'])
    mkdirSync(join(space, folder), { recursive: true, mode: 0o700 });
  const key = randomBytes(32);
  writeFileSync(join(space, 'data/link.key'), key, { mode: 0o600 });
  const files = {
    socket: join(space, 'run/core.sock'),
    pid: join(space, 'run/core.pid'),
    clock: join(dir.path, 'clock.sock'),
  };
  const pid = () => Number(readFileSync(files.pid, 'utf8').split(' ')[0]);
  onTestFinished(() => {
    if (existsSync(files.pid)) process.kill(pid(), 'SIGKILL');
  });
  /** As the start script does it: the exit code is the whole answer. */
  function start(...more: string[]): Promise<number | null> {
    const args = ['serve', '--data-dir', join(space, 'data'), '--socket', files.socket, ...more];
    const child = spawn(process.execPath, [CORE_CLI, ...args, '--detach'], {
      stdio: 'ignore',
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: dir.path,
        TMPDIR: dir.path,
        KODA_TEST_HOOKS: '1',
        KODA_TEST_CLOCK: files.clock,
      },
    });
    return new Promise((resolve) => child.once('exit', resolve));
  }
  async function desktop() {
    const ws = new WebSocket(`ws+unix://${files.socket}:/`, { maxPayload: WIRE_BYTES });
    onTestFinished(() => ws.terminate());
    const wire = wireOf(ws, realClock);
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
    await challengeHost(wire, {
      ...{ clock: realClock, key, namespace: NAMESPACE, random: (size) => randomBytes(size) },
      meta: {
        contractMajor: compatibilityOf(CONTRACT_VERSION),
        schemaVersion: MIGRATIONS.at(-1)?.id ?? '',
      },
    });
    const channel = openChannel(wire, realClock);
    return {
      ws,
      call: linkClient(channel, hostServesContract, { clock: realClock, gone: 'host.offline' }),
    };
  }
  /** Time goes on in the other process. */
  async function sleep(ms: number): Promise<void> {
    const socket = connect(files.clock);
    onTestFinished(() => void socket.destroy());
    await new Promise((resolve, reject) => {
      socket.once('data', resolve).once('error', reject);
      socket.write(`${ms}\n`);
    });
  }
  return { ...files, start, desktop, sleep, runs: () => existsSync(files.pid), process: pid };
}

describe.skipIf(!REAL_CORE_LEG || process.platform === 'win32')('the Core of a host', () => {
  it('L24b §5.13: outlives the one that started it, serves its desktop and ends when asked', async () => {
    const host = fixture();
    expect(await host.start()).toBe(EXIT_CODES.clean);
    expect(existsSync(host.socket)).toBe(true);
    // A second start finds the lock of the first and says so.
    expect(await host.start()).toBe(EXIT_CODES.datadirLocked);
    const { call } = await host.desktop();
    const hello = await call.hostlink.hello({
      ...{ contractVersion: CONTRACT_VERSION, desktopVersion: '1.0.0' },
      ...{ maxOfflineMs: 3_600_000, idleExitMs: 3_600_000, closedSessionRetentionMs: 86_400_000 },
    });
    expect(hello).toMatchObject({ killSwitch: false, vault: 'none', quiesced: false });
    await call.hostlink.shutdown({ drain: true });
    await vi.waitFor(() => expect(host.runs()).toBe(false), { timeout: 10_000 });
    expect(existsSync(host.socket)).toBe(false);
  }, 60_000);

  it('L24b §5.13: ends by itself after the time that the desktop gave it', async () => {
    const host = fixture();
    expect(await host.start()).toBe(EXIT_CODES.clean);
    const { ws, call } = await host.desktop();
    await call.hostlink.hello({
      ...{ contractVersion: CONTRACT_VERSION, desktopVersion: '1.0.0' },
      ...{ maxOfflineMs: 3_600_000, idleExitMs: 7_200_000, closedSessionRetentionMs: 86_400_000 },
    });
    ws.close();
    await new Promise((resolve) => ws.once('close', resolve));
    await host.sleep(3_600_000);
    expect(host.runs()).toBe(true);
    await vi.waitFor(
      async () => {
        if (host.runs()) await host.sleep(3_600_000);
        expect(host.runs()).toBe(false);
      },
      { timeout: 20_000, interval: 500 },
    );
  }, 60_000);

  it('L24b §5.13: says that it could not start', async () => {
    const host = fixture();
    writeFileSync(join(host.socket, '../../data/koda.db'), 'not a database');
    const code = await host.start();
    expect(code).not.toBe(EXIT_CODES.clean);
    expect(host.runs()).toBe(false);
  }, 60_000);
});
