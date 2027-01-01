import type { Migration } from './types';

export const runtimeAuthority: Migration = {
  id: '20261224000700_runtime_authority',
  sql: `
ALTER TABLE provider_credentials ADD COLUMN host_id TEXT CHECK (host_id IS NULL OR (kind='cli' AND host_id GLOB 'hst_?*' AND host_id<>'hst_local'));
ALTER TABLE provider_credentials ADD COLUMN account TEXT CHECK (account IS NULL OR kind='cli');
ALTER TABLE provider_credentials ADD COLUMN installation TEXT CHECK (installation IS NULL OR kind='cli');

-- NULL names this computer. The FK to the host registry belongs to its creating migration.
DROP INDEX provider_credentials_system_login;
CREATE UNIQUE INDEX provider_credentials_system_login ON provider_credentials(runtime, IFNULL(host_id,''))
  WHERE kind='cli' AND config_dir IS NULL;

CREATE TABLE runtime_authorizations (
 id TEXT NOT NULL PRIMARY KEY,
 digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
 mac TEXT NOT NULL DEFAULT 'unsigned'
) STRICT;
`,
};
