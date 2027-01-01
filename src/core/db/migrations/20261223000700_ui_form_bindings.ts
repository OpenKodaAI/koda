import type { Migration } from './types';

export const uiFormBindings: Migration = {
  id: '20261223000700_ui_form_bindings',
  sql: `
ALTER TABLE secure_forms ADD COLUMN ui_client_id TEXT
  CHECK(ui_client_id IS NULL OR (origin='ui' AND length(ui_client_id)>0));
ALTER TABLE secure_forms ADD COLUMN ui_target_kind TEXT
  CHECK(ui_target_kind IS NULL OR (ui_client_id IS NOT NULL AND ui_target_kind IN
    ('provider-credential','integration-connect','mcp','host','automation','remote')));
ALTER TABLE secure_forms ADD COLUMN ui_target_id TEXT
  CHECK(ui_target_id IS NULL OR (ui_target_kind IS NOT NULL AND length(ui_target_id) BETWEEN 1 AND 128));
`,
};
