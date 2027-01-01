import type { Migration } from './types';

export const mcpReviewFields: Migration = {
  id: '20261223000500_mcp_review_fields',
  sql: `
ALTER TABLE mcp_servers ADD COLUMN url_missing INTEGER NOT NULL DEFAULT 0
  CHECK(url_missing=0 OR (url_missing=1 AND transport='http' AND enabled=0 AND url_ref IS NULL));
ALTER TABLE mcp_oauth_grants ADD COLUMN endpoint_metadata_ref TEXT
  CHECK(endpoint_metadata_ref GLOB 'secret://sec_?*');
ALTER TABLE mcp_tools ADD COLUMN ui_json TEXT
  CHECK(ui_json IS NULL OR (json_valid(ui_json) AND json_type(ui_json)='object'));
ALTER TABLE mcp_tools ADD COLUMN token_estimate INTEGER NOT NULL DEFAULT 0 CHECK(token_estimate>=0);
`,
};
