import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { ExecHandler } from '../../../../test/fake-ssh';
import { fakeDriver } from '../../hosts/posix/testing';
import { rootsGuard } from '../guard';
import { POSIX_STREAM_SUPERVISOR } from '../streaming/posix';
import { hostWorkspace } from './testing';

/** Which supervisor keeps the pipes of a program on a POSIX host (L24b §5.6, core5#6). */

const never = new AbortController().signal;

async function open(options: Parameters<typeof fakeDriver>[0]) {
  let sent = '';
  const spy: ExecHandler = ({ stream }) => {
    stream.on('data', (part: Buffer) => (sent += part.toString()));
    return false;
  };
  const t = await fakeDriver({ handlers: [spy], ...options });
  onTestFinished(() => t.close());
  const { home } = t.host;
  const { ws, rows } = hostWorkspace(
    t.driver,
    rootsGuard({ readRoots: [], writeRoots: [home], denylist: [] }),
  );
  const start = (argv: readonly string[]) => {
    sent = '';
    return ws.spawn(argv, {
      ...{ cwd: home, env: {}, timeoutMs: 0, signal: never },
      ...{ streaming: true, stdin: 'pipe', owner: 'mcp' },
    });
  };
  return { ...t, home, rows, start, sent: () => sent };
}
async function first(output: AsyncIterable<Uint8Array>) {
  const { value } = await output[Symbol.asyncIterator]().next();
  return Buffer.from(value as Uint8Array).toString();
}

describe.skipIf(process.platform === 'win32')('A program with pipes on a POSIX host', () => {
  it('L08 AC 40: runs under the shell supervisor where there is no build of koda-hook', async () => {
    const { driver, start, sent, rows } = await open({
      streamSupervisor: POSIX_STREAM_SUPERVISOR,
    });
    expect(await driver.traits()).toEqual({ posix: { supervisor: 'sh' } });
    const proc = await start(['cat']);
    proc.write(Buffer.from('ping'));
    expect(await first(proc.output)).toBe('ping');
    expect(sent()).toContain('watchdog()');
    expect(sent()).not.toContain('supervise');
    proc.endInput();
    await expect(proc.exited).resolves.toEqual({ exitCode: 0, signal: null });
    expect(rows.size).toBe(1);
  });

  it('L08 AC 40: runs under koda-hook where that runs, and the shell has no part in it', async () => {
    let hook = '';
    const { driver, home, start, sent } = await open({
      streamSupervisor: POSIX_STREAM_SUPERVISOR,
      helper: () => Promise.resolve(hook),
    });
    hook = join(home, 'koda-hook');
    writeFileSync(hook, '#!/bin/sh\necho "$$ 1" >&2\necho under a hook\n');
    chmodSync(hook, 0o700);
    expect(await driver.traits()).toEqual({ posix: { supervisor: 'hook' } });
    expect(await first((await start(['cat'])).output)).toBe('under a hook\n');
    expect(sent()).not.toContain('watchdog()');
  });

  it('L08 AC 40: starts nothing where neither is there', async () => {
    const { start, sent, rows, host } = await open({ streamSupervisor: undefined });
    const before = host.log.commands.length;
    await expect(start(['touch', 'started'])).rejects.toMatchObject({ code: 'tool.unavailable' });
    expect(sent()).not.toContain('started');
    expect(rows.size).toBe(0);
    // Only the clean-up of a command that did not start.
    expect(host.log.commands.length - before).toBeLessThanOrEqual(1);
  });
});
