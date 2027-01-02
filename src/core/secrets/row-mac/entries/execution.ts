import { grantEntry } from './helpers';

export const runtimeAcksEntry = grantEntry({
  table: 'runtime_full_access_acks',
  owner: 'L05 §2.5',
  key: ['id'],
  columns: [
    'id',
    'runtime',
    'target_key',
    'rows_json',
    'ack_version',
    'accepted_at',
    'accepted_by',
    'revoked_at',
  ],
  narrower: (_column, a) => a,
});

export const runtimeInstallEntry = grantEntry({
  table: 'runtime_authorizations',
  owner: 'L05 §2.4',
  key: ['id'],
  columns: ['id', 'digest'],
  narrower: (_column, a) => a,
});

export const postgresEntry = grantEntry({
  table: 'integration_postgres',
  owner: 'L16 §5.12',
  key: ['account_id'],
  columns: [
    'account_id',
    'secret_ref',
    'host',
    'port',
    'tls',
    'risk_accepted_at',
    'timeout_seconds',
    'role_can_write',
  ],
  narrower: (_column, a) => a,
});

/** What a person allowed an agent in one chat, above the mode of the agent (L09 §5.1). */
export const chatModesEntry = grantEntry({
  table: 'chat_mode_grants',
  owner: 'L09 §5.1',
  key: ['id'],
  columns: ['id', 'conversation_id', 'agent_id', 'mode', 'own_mode'],
  narrower: (_column, a) => a,
});
