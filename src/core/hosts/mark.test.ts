import { describe, expect, it, onTestFinished } from 'vitest';
import { realClock } from '../kernel';
import { newMark } from './mark';
import { fakeDriver } from './posix/testing';

/** The word that tells what Koda says from what a command says (L24b §5.6, R5442). */

const DIGITS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** The ids that a generator makes after this one in the same millisecond. */
function after(ulid: string, count: number): string[] {
  const start = [...ulid].reduce((sum, digit) => sum * 32n + BigInt(DIGITS.indexOf(digit)), 0n);
  return Array.from({ length: count }, (_, n) => {
    let left = start + BigInt(n + 1);
    let text = '';
    for (; text.length < 26; left /= 32n) text = (DIGITS[Number(left % 32n)] ?? '') + text;
    return text;
  });
}

describe('the mark of a script', () => {
  it('R5442: is 16 random bytes and nothing of an id', () => {
    expect(newMark((size) => new Uint8Array(size).fill(0xab))).toBe(`koda-${'ab'.repeat(16)}`);
    expect(newMark()).not.toBe(newMark());
  });

  it.skipIf(process.platform === 'win32')(
    'R5442: a command that knows its own id cannot say how it ended',
    async () => {
      // The clock stands still, as it does for the id of a command and the mark right after it.
      const now = realClock.now();
      const t = await fakeDriver({ clock: { ...realClock, now: () => now } });
      onTestFinished(() => t.close());
      const id = t.ids.next('prc');
      const forged = after(id.slice(4), 8).map((ulid) => `koda-${ulid} end 0`);
      const script = `${forged.map((line) => `echo '${line}' >&2`).join('; ')}; echo said >&2; sleep 1; exit 9`;
      const command = { argv: ['/bin/sh', '-c', script], cwd: t.host.home, env: {} };
      const job = await t.driver.start(id, command, {});
      let err = '';
      job.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
      job.stdout.resume();
      await expect.poll(() => err).toContain('said');
      // Nobody has heard the real end. One that the command made up would count now.
      job.leave();
      await expect(job.ended).rejects.toMatchObject({ code: 'host.offline' });
      // It is the output of the command, and nothing of it is missing.
      expect(err).toBe([...forged, 'said', ''].join('\n'));
    },
    60_000,
  );
});
