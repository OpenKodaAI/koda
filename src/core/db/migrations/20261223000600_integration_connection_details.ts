import type { Migration } from './types';

const guard = (op: 'INSERT' | 'UPDATE') => `
CREATE TRIGGER connection_fields_${op} BEFORE ${op} ON integration_connection_details
WHEN EXISTS (
  SELECT 1 FROM json_each(NEW.fields_json) AS f
  WHERE f.type <> 'text' OR f.key = '' OR f.value NOT GLOB 'secret://sec_?*'
) OR EXISTS (
  SELECT 1 FROM json_each(NEW.fields_json) GROUP BY key HAVING count(*) > 1
)
BEGIN
  SELECT RAISE(ABORT, 'invalid connection fields');
END;
`;

export const integrationConnectionDetails: Migration = {
  id: '20261223000600_integration_connection_details',
  sql: `
CREATE TABLE integration_connection_details (
  account_id TEXT PRIMARY KEY REFERENCES integration_accounts(id) ON DELETE CASCADE,
  method_index INTEGER NOT NULL CHECK(method_index >= 0),
  fields_json TEXT NOT NULL CHECK(json_valid(fields_json) AND json_type(fields_json) = 'object')
) STRICT;
${guard('INSERT')}
${guard('UPDATE')}
`,
};
