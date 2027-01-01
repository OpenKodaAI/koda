import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createMediaAllowlist } from './media-allowlist';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

describe('media allow-list (L03 §5.10)', () => {
  it('matches the host exactly, https only, and the path prefix of default rows', () => {
    const list = createMediaAllowlist(t.db);
    const allows = (url: string) => list.source(new URL(url)) !== null;
    expect(allows('https://avatars.githubusercontent.com/u/1?v=4')).toBe(true);
    expect(allows('https://avatars.githubusercontent.com/other/1')).toBe(false);
    expect(allows('http://avatars.githubusercontent.com/u/1')).toBe(false);
    expect(allows('https://x.avatars.githubusercontent.com/u/1')).toBe(false);
    expect(allows('https://img.example.com/a.png')).toBe(false);
    t.db.write((tx) =>
      tx.conn
        .prepare("insert into media_allowlist (host, source, added_at) values (?, 'user', 0)")
        .run('img.example.com'),
    );
    expect(allows('https://IMG.example.com/a.png')).toBe(true);
    expect(allows('https://u:p@img.example.com/a.png')).toBe(false);
  });
});
