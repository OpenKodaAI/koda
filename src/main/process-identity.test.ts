import { describe, expect, it } from 'vitest';
import { isHeadlessCoreHolder, psProbe, type ProcessProbe } from './process-identity';

const LOCK_AT = Date.parse('2026-12-11T10:00:00.500Z');
const holder = { pid: 4242, startedAt: '2026-12-11T10:00:00.500Z', kind: 'headless' };

function probe(started: number | undefined, command: string | undefined): ProcessProbe {
  return {
    startTime: () => Promise.resolve(started),
    commandLine: () => Promise.resolve(command),
  };
}

describe('Stop koda-core identity check (L01 §5.1)', () => {
  it('accepts the headless Core that wrote the lock', async () => {
    const started = Date.parse('2026-12-11T10:00:00.000Z');
    for (const command of [
      '/usr/bin/node /opt/koda/out/main/core-cli.js serve --dev-attach',
      '/usr/local/bin/koda-core serve',
    ]) {
      expect(await isHeadlessCoreHolder(holder, 4242, probe(started, command))).toBe(true);
    }
  });

  it('L01 AC 34: sends no signal when the pid now belongs to a process with another start time', async () => {
    const command = 'node out/main/core-cli.js serve';
    // The pid was reused by a process started after the lock was written…
    expect(await isHeadlessCoreHolder(holder, 4242, probe(LOCK_AT + 60_000, command))).toBe(false);
    // …or long before it (it cannot be the Core that wrote it).
    expect(await isHeadlessCoreHolder(holder, 4242, probe(LOCK_AT - 3_600_000, command))).toBe(
      false,
    );
  });

  it('refuses another program, an unknown process, another pid or kind, or a bad lock', async () => {
    const started = LOCK_AT - 500;
    expect(await isHeadlessCoreHolder(holder, 4242, probe(started, '/usr/bin/vim notes'))).toBe(
      false,
    );
    expect(await isHeadlessCoreHolder(holder, 4242, probe(undefined, 'koda-core'))).toBe(false);
    expect(await isHeadlessCoreHolder(holder, 4242, probe(started, undefined))).toBe(false);
    const ok = probe(started, 'koda-core serve');
    expect(await isHeadlessCoreHolder(holder, 4243, ok)).toBe(false);
    expect(await isHeadlessCoreHolder({ ...holder, kind: 'desktop' }, 4242, ok)).toBe(false);
    expect(await isHeadlessCoreHolder({ ...holder, startedAt: 'never' }, 4242, ok)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'the ps probe reads this process’s start time and command line',
    async () => {
      const real = psProbe();
      const started = await real.startTime(process.pid);
      expect(started).toBeDefined();
      expect(started).toBeLessThanOrEqual(Date.now());
      expect(started).toBeGreaterThan(Date.now() - 24 * 60 * 60 * 1_000);
      expect(await real.commandLine(process.pid)).toMatch(/node/);
      expect(await real.startTime(2 ** 22 + 12_345)).toBeUndefined();
    },
  );
});
