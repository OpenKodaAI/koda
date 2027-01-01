import type { WriteTx } from '../db';

type Conn = WriteTx['conn'];

/**
 * The skills contribution to `import.sanitize` (L02 §5.10): no script of an archive runs before the
 * person trusts it here. The skills of the release get their trust back at the next start, when
 * their files are compared with the ones of the app (`builtins.ts`).
 */
export const skillsImportSanitizer = {
  name: 'skills',
  importOnly: true as const,
  sanitize(conn: Conn): { kind: string; id: string; labelKey: string }[] {
    if (!conn.prepare("select 1 from sqlite_schema where type = 'table' and name = 'skills'").get())
      return [];
    const ids = conn
      .prepare(
        "select id from skills where scripts_trusted = 1 and source <> 'built-in' order by id",
      )
      .pluck()
      .all() as string[];
    conn.prepare('update skills set scripts_trusted = 0').run();
    return ids.map((id) => ({
      kind: 'skills',
      id: id.slice(0, 256) || '-',
      labelKey: 'storage.import.skill_scripts_untrusted',
    }));
  },
};
