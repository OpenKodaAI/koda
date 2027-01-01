import type { Migration } from './types';

export const mcpDependencyCount: Migration = {
  id: '20261223000900_mcp_dependency_count',
  sql: `
ALTER TABLE mcp_servers ADD COLUMN lock_dependency_count INTEGER
 CHECK(lock_dependency_count IS NULL OR
       (transport='stdio' AND launch_kind IN ('npm','pypi')
        AND lock_hash IS NOT NULL AND lock_dependency_count>=0));
`,
};
