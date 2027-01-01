import * as z from 'zod';
import type { WriteTx } from '../../db';
import type { SyncCtx } from './context';

/**
 * What an account still has to read, kept until it was read (R4282). The event of the intake only
 * leaves a note in its own transaction: the whole issue is read after it.
 */

const LIMIT = 1_000;

const NoteSchema = z.object({ id: z.string(), scope: z.string(), created: z.number().nullable() });
export type Note = z.infer<typeof NoteSchema>;
const NotesSchema = z.object({
  issues: z.array(NoteSchema),
  /** Links that read every task again. */
  links: z.array(z.string()),
  /** Tasks without a link that are read again. */
  single: z.boolean().default(false),
});
export type Notes = z.infer<typeof NotesSchema>;

export function createNotes({ meta, links }: Pick<SyncCtx, 'meta' | 'links'>) {
  const keyOf = (accountId: string) => `task-sync.due:${accountId}`;
  function of(accountId: string): Notes {
    const parsed = NotesSchema.safeParse(meta.get(keyOf(accountId)));
    return parsed.success ? parsed.data : { issues: [], links: [], single: false };
  }
  const keep = (tx: WriteTx, accountId: string, notes: Notes) => {
    meta.set(tx, keyOf(accountId), notes);
  };
  return {
    of,
    issue(tx: WriteTx, accountId: string, note: Note): void {
      const notes = of(accountId);
      const issues = [...notes.issues.filter(({ id }) => id !== note.id), note];
      if (issues.length <= LIMIT) keep(tx, accountId, { ...notes, issues });
      // Too many to name one by one: every task is read again, and the newest issues.
      else this.all(tx, accountId);
    },
    readAgain(tx: WriteTx, accountId: string, linkIds: readonly string[], single = false): void {
      const notes = of(accountId);
      keep(tx, accountId, {
        ...notes,
        links: [...new Set([...notes.links, ...linkIds])],
        single: notes.single || single,
      });
    },
    all(tx: WriteTx, accountId: string): void {
      const own = links.all().filter((link) => link.account_id === accountId);
      keep(tx, accountId, { issues: [], links: own.map(({ id }) => id), single: true });
    },
    /** `read` is what was read. A change that came meanwhile stays noted. */
    done(tx: WriteTx, accountId: string, read: Note): void {
      const notes = of(accountId);
      const same = (note: Note) => JSON.stringify(note) === JSON.stringify(read);
      keep(tx, accountId, { ...notes, issues: notes.issues.filter((note) => !same(note)) });
    },
    readLink(tx: WriteTx, accountId: string, linkId: string | null): void {
      const notes = of(accountId);
      keep(tx, accountId, {
        ...notes,
        ...(linkId === null
          ? { single: false }
          : { links: notes.links.filter((id) => id !== linkId) }),
      });
    },
  };
}
export type NoteStore = ReturnType<typeof createNotes>;
