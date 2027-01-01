import { BlobIdSchema, blobUrl } from '@koda/contracts/entities/storage';
import { ProfileEmailSchema, ProfileNameSchema, type User } from '@koda/contracts/entities/profile';
import { KodaError, type Clock } from '../kernel';
import type { Db, WriteTx } from '../db';
import type { GitConfig, OsUserInfo } from './ports';

/** The local profile (L26 §2.3, §5.3): exactly one row, `usr_local`. */

export interface ProfileRow {
  name: string;
  email: string | null;
  avatarBlob: string | null;
}

export interface ProfileStore {
  get(): ProfileRow | undefined;
  insert(tx: WriteTx, row: { name: string; email: string | null }): void;
  update(tx: WriteTx, row: ProfileRow): void;
}

export function createProfileStore({ db, clock }: { db: Db; clock: Clock }): ProfileStore {
  const getStmt = db.conn.prepare(
    "select name, email, avatar_blob as avatarBlob from profile where id = 'usr_local'",
  );
  const insertStmt = db.conn.prepare(
    `insert into profile (id, name, email, created_at, updated_at)
     values ('usr_local', ?, ?, ?, ?) on conflict (id) do nothing`,
  );
  const updateStmt = db.conn.prepare(
    "update profile set name = ?, email = ?, avatar_blob = ?, updated_at = ? where id = 'usr_local'",
  );
  return {
    get: () => getStmt.get() as ProfileRow | undefined,
    insert(_tx, row) {
      const now = clock.now();
      insertStmt.run(row.name, row.email, now, now);
    },
    update(_tx, row) {
      updateStmt.run(row.name, row.email, row.avatarBlob, clock.now());
    },
  };
}

/** §2.3: first letters of the first and last words; one word → its first two; empty → `?`. */
export function initialsOf(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  const first = words[0] ?? '';
  const last = words.length > 1 ? (words[words.length - 1] ?? '') : '';
  const letters = last
    ? [...first].slice(0, 1).concat([...last].slice(0, 1))
    : [...first].slice(0, 2);
  return letters.join('').toUpperCase() || '?';
}

export function toUser(row: ProfileRow): User {
  const image = BlobIdSchema.safeParse(row.avatarBlob);
  return {
    id: 'usr_local',
    name: row.name,
    email: row.email,
    initials: initialsOf(row.name),
    ...(image.success ? { avatarUrl: blobUrl(image.data) } : {}),
  };
}

function cleanName(value: string | null | undefined): string | null {
  const parsed = ProfileNameSchema.safeParse((value ?? '').slice(0, 200).trim().slice(0, 80));
  return parsed.success ? parsed.data : null;
}

/**
 * The first-boot profile (§5.3): `name` from `git config --global user.name`, else the OS full
 * name, else the OS user name; `email` from `git config --global user.email` when it has the
 * `local@domain` shape. A failing git lookup counts as unset.
 */
export async function initialProfile(
  git: GitConfig,
  os: OsUserInfo,
): Promise<{ name: string; email: string | null }> {
  const fromGit = await git.globalUser().catch(() => ({ name: null, email: null }));
  const name = cleanName(fromGit.name) ?? cleanName(os.fullName) ?? cleanName(os.username) ?? '?';
  const email = ProfileEmailSchema.safeParse(fromGit.email?.trim());
  return { name, email: email.success ? email.data : null };
}

/** `profile.update` input checks (§3): name 1–80 after trimming, email `local@domain` or null. */
export function checkedProfilePatch(
  current: ProfileRow,
  patch: { name?: string | undefined; email?: string | null | undefined },
): ProfileRow {
  let { name, email } = current;
  if (patch.name !== undefined) {
    const parsed = ProfileNameSchema.safeParse(patch.name);
    if (!parsed.success) throw new KodaError('profile.invalid_name');
    name = parsed.data;
  }
  if (patch.email !== undefined) {
    if (patch.email === null) email = null;
    else {
      const parsed = ProfileEmailSchema.safeParse(patch.email.trim());
      if (!parsed.success) throw new KodaError('profile.invalid_email');
      email = parsed.data;
    }
  }
  return { ...current, name, email };
}
