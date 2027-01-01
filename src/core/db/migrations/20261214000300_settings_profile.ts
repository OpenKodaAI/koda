import type { Migration } from './types';

/**
 * The local user's profile (L26 §2.3): exactly one row, id `usr_local`, created on first boot by
 * the settings module. `settings` and `device_settings` live in the kernel migrations.
 *
 * Omitted for later milestones (R98, L02 §5.4): none. `avatar_blob` holds a `blb_` id with an
 * `avatar` blob ref (L02 §2.2) and no foreign key, as L26 §2.3 declares it.
 */
export const settingsProfile: Migration = {
  id: '20261214000300_settings_profile',
  sql: `
CREATE TABLE profile (
  id          TEXT    NOT NULL PRIMARY KEY DEFAULT 'usr_local' CHECK (id = 'usr_local'),
  name        TEXT    NOT NULL,
  email       TEXT,
  avatar_blob TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) STRICT;
`,
};
