import { mkdirSync, mkdtempSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { newId, timeOf } from './files';
import { createOutbox, OUTBOX_MAX_FILES, REPORT_MAX_AGE_MS } from './outbox';

const NOW = 1_760_000_000_000;
export const envelope = (id = 'a'.repeat(32), event: object = {}) => {
  const text = JSON.stringify({ event_id: id, ...event });
  return `{"event_id":"${id}"}\n{"type":"event","length":${text.length}}\n${text}\n`;
};
const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'koda-outbox-'));
  const dir = join(root, 'crash', 'outbox');
  return { root, dir, box: createOutbox(dir) };
};

describe('crash outbox', () => {
  it('L29 §2: holds a report that only this person reads, and gives it back', async () => {
    const { dir, box } = setup();
    const id = newId(NOW);
    expect([id.length, timeOf(id)]).toEqual([26, NOW]);
    expect(await box.add(id, envelope(), NOW)).toBe(true);
    expect(await box.list(NOW)).toEqual([id]);
    expect(await box.read(id)).toBe(envelope());
    expect(readdirSync(dir)).toEqual([`${id}.json`]);
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, `${id}.json`)).mode & 0o777).toBe(0o600);
    }
    await box.remove(id);
    expect(await box.list(NOW)).toEqual([]);
  });

  it('L29 §2: takes 50 reports, and drops each after 30 days', async () => {
    const { box } = setup();
    for (let index = 0; index < OUTBOX_MAX_FILES; index += 1)
      expect(await box.add(newId(NOW + index), envelope(), NOW)).toBe(true);
    expect(await box.add(newId(NOW + 99), envelope(), NOW)).toBe(false);
    expect(await box.list(NOW + REPORT_MAX_AGE_MS)).toHaveLength(OUTBOX_MAX_FILES);
    expect(await box.list(NOW + REPORT_MAX_AGE_MS + 10)).toHaveLength(OUTBOX_MAX_FILES - 10);
  });

  it('L29 §5.9.2: a file that the builder did not write is never read out', async () => {
    const { root, dir, box } = setup();
    mkdirSync(dir, { recursive: true });
    const secret = join(root, 'secret.json');
    writeFileSync(secret, envelope());
    const put = (text: string) => {
      const id = newId(NOW);
      writeFileSync(join(dir, `${id}.json`), text);
      return id;
    };
    const bad = [
      put('{"password":"x"}'),
      put(`${envelope()}{"type":"attachment"}\nmore\n`),
      put(envelope().replace('"length":', '"length":1')),
      put(envelope('a'.repeat(32), { note: 'x'.repeat(70_000) })),
      put(''),
    ];
    const link = newId(NOW);
    if (process.platform !== 'win32') symlinkSync(secret, join(dir, `${link}.json`));
    writeFileSync(join(dir, 'notes.txt'), 'x');
    writeFileSync(join(dir, `${newId(NOW)}.json.tmp`), envelope());
    for (const id of [...bad, link]) expect(await box.read(id)).toBeUndefined();
    expect(await box.list(NOW)).toEqual([]);
    expect(statSync(secret).isFile()).toBe(true);
    await box.clear();
    expect(readdirSync(join(root, 'crash'))).toEqual([]);
  });
});
