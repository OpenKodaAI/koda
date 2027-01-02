import type { Migration } from './types';

/**
 * An account names its sign-in by the place of the method in the catalogue (L16 §4.1). Hugging Face
 * got a browser sign-in before its token, PagerDuty an own app before its token, and the own app of
 * Intercom went away (ADR 0218). The accounts that were connected with a token follow their method.
 */
export const integrationMethodOrder: Migration = {
  id: '20270102000100_integration_method_order',
  sql: `
UPDATE integration_connection_details SET method_index = 1
  WHERE account_id IN (SELECT id FROM integration_accounts
    WHERE integration_id = 'hugging-face' AND auth_method = 'token');
UPDATE integration_connection_details SET method_index = 2
  WHERE account_id IN (SELECT id FROM integration_accounts
    WHERE integration_id = 'pagerduty' AND auth_method = 'token');
UPDATE integration_connection_details SET method_index = 1
  WHERE account_id IN (SELECT id FROM integration_accounts
    WHERE integration_id = 'intercom' AND auth_method = 'token');
`,
};
