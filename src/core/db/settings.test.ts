import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSettingsRepository } from './settings';
import { migratedTestDb } from './testing';

let t: ReturnType<typeof migratedTestDb>;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

describe('settings repository', () => {
  it('stores JSON values and records a settings change in the same transaction', () => {
    const settings = createSettingsRepository(t);
    expect(settings.get('confirmClose')).toBeUndefined();
    expect(settings.set('confirmClose', false, 'local-desktop')).toEqual({
      value: false,
      changeSeq: 1,
    });
    expect(settings.set('backup.keep', 7, 'system')).toEqual({ value: 7, changeSeq: 2 });
    expect(settings.get('confirmClose')).toBe(false);
    expect(settings.all()).toEqual({ 'backup.keep': 7, confirmClose: false });
    const read = t.feed.read(0);
    expect(read.type === 'items' && read.items).toEqual([
      { seq: 1, topic: 'settings', entityId: 'confirmClose', op: 'upsert' },
      { seq: 2, topic: 'settings', entityId: 'backup.keep', op: 'upsert' },
    ]);
    const row = t.db.conn
      .prepare("select updated_by from settings where key = 'backup.keep'")
      .get();
    expect(row).toEqual({ updated_by: 'system' });
  });

  it('L05 §5.10: an aborted disclosure leaves no flag and no change in the feed', () => {
    const settings = createSettingsRepository(t);
    const key = 'runtimes.codex';
    expect(() =>
      t.db.write((tx) => {
        expect(settings.setIn(tx, key, true, 'local-desktop')).toBe(1);
        tx.conn.prepare("insert into runtime_disclosures values('codex',0,0)").run();
      }),
    ).toThrow(/check/i);
    expect(settings.get(key)).toBeUndefined();
    expect(t.feed.head()).toBe(0);
    const seq = t.db.write((tx) => {
      tx.conn.prepare("insert into runtime_disclosures values('codex',1,0)").run();
      return settings.setIn(tx, key, true, 'local-desktop');
    });
    expect(seq).toBe(1);
    expect(settings.get(key)).toBe(true);
    expect(() => t.db.write((tx) => settings.setIn(tx, 'bad key', false, 'system'))).toThrow(
      expect.objectContaining({ code: 'core.internal' }),
    );
  });
  it('rejects malformed keys', () => {
    expect(() => createSettingsRepository(t).set('bad key', 1, 'system')).toThrow(
      expect.objectContaining({ code: 'core.internal' }),
    );
  });
});
