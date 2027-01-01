import type { Migration } from './types';

export const integrationGrantKey: Migration = {
  id: '20261223000400_integration_grant_key',
  sql: `
ALTER TABLE integration_grants ADD COLUMN grant_key TEXT
  GENERATED ALWAYS AS (json_array(integration_id,agent_id)) VIRTUAL;
CREATE UNIQUE INDEX integration_grant_key ON integration_grants(grant_key);
`,
};
