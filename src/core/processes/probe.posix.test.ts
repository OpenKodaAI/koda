import { expect, it } from 'vitest';
import { createProbeRunner, type ProbeEnvironment } from './probe';

/** A short command of the system, and what ends it. */

const run = (script: string, ms = 5_000, enough?: (text: string) => boolean) =>
  createProbeRunner(process.env).run(process.execPath, ['-e', script], ms, undefined, enough);

it('ends a program at its limit, also one that does not listen to SIGTERM', async () => {
  const stays = `process.on('SIGTERM', () => {}); process.stdout.write('on'); setInterval(() => {}, 1e3)`;
  expect(await run(stays, 1_000)).toMatchObject({ exitCode: 1, notFound: false, timedOut: true });
});

it('ends a program that said enough, and that is no limit', async () => {
  const waits = `process.stdout.write('the link\\n'); setInterval(() => {}, 1e3)`;
  const result = await run(waits, 60_000, (text) => text.includes('link'));
  expect(result).toMatchObject({ stdout: 'the link\n', notFound: false });
  expect(result.timedOut).toBeUndefined();
});

it('gives a program only what it was asked to', async () => {
  const source = { PATH: process.env['PATH'], HOME: '/home/x', SECRET: 'x' };
  // macOS adds one name to each program, and Windows those that a program cannot start without.
  const names = `process.stdout.write(Object.keys(process.env).sort().join())`;
  const added =
    /^(__CF_USER_TEXT_ENCODING|HOMEDRIVE|HOMEPATH|LOGONSERVER|SYSTEM(DRIVE|ROOT)|TEMP|USER(DOMAIN|NAME|PROFILE)|WINDIR)$/;
  const said = async (more?: ProbeEnvironment) =>
    (await createProbeRunner(source, more).run(process.execPath, ['-e', names], 5_000)).stdout
      .split(',')
      .filter((name) => !added.test(name))
      .join();
  expect(await said()).toBe('LC_ALL,PATH');
  expect(await said({ keep: ['HOME', 'NOT_THERE'], set: { TERM: 'dumb' } })).toBe(
    'HOME,LC_ALL,PATH,TERM',
  );
});
