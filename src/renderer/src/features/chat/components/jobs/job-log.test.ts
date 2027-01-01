import { expect, it } from 'vitest';
import { applyJobFrame, emptyJobLog, jobLines } from './job-log';

const chunk = (offset: number, text: string) => ({
  type: 'items' as const,
  items: [{ kind: 'chunk', offset, text }],
  cursor: null,
});

it('adds what is new, counts bytes and passes over a part that came twice', () => {
  let log = applyJobFrame(emptyJobLog, chunk(0, 'olá\n'));
  expect(log.next).toBe(5);
  log = applyJobFrame(log, chunk(0, 'olá\n'));
  log = applyJobFrame(log, chunk(5, 'fim'));
  expect(log).toMatchObject({ text: 'olá\nfim', clipped: false, done: false });
  expect(applyJobFrame(log, { type: 'end', reason: 'completed' })).toMatchObject({
    done: true,
    failed: false,
  });
  expect(applyJobFrame(log, { type: 'end', reason: 'failed' }).failed).toBe(true);
  expect(applyJobFrame(log, { type: 'resync', head: 0 })).toEqual(emptyJobLog);
});

it('says when the start is missing: dropped by the Core, or longer than the view keeps', () => {
  expect(applyJobFrame(emptyJobLog, chunk(900, 'late')).clipped).toBe(true);
  const long = applyJobFrame(emptyJobLog, chunk(0, 'line of text\n'.repeat(40_000)));
  expect(long.clipped).toBe(true);
  expect(long.text.length).toBeLessThanOrEqual(256 * 1024);
  expect(long.text.startsWith('line of text')).toBe(true);
});

it('shows lines as a terminal leaves them', () => {
  const esc = String.fromCharCode(27);
  expect(jobLines(`${esc}[32mready${esc}[0m\r\n10%\r100%\n`)).toEqual(['ready', '100%']);
});
