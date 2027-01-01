import type { SubscriptionScheme, SubscriptionState } from '@koda/contracts/entities/event-sources';
import type { WriteTx } from '../../db';

/** The rows of L18 §2.3 as SQLite holds them. */

export type Conn = Pick<WriteTx['conn'], 'prepare'>;

export interface PollRow {
  source: string;
  account_id: string;
  resource: string;
  cursor: string | null;
  mode: 'primary' | 'reconcile';
  interval_s: number;
  next_poll_at: number;
  failures: number;
  last_error: string | null;
}

export interface SubscriptionRow {
  id: string;
  source: string;
  account_id: string;
  resource: string;
  receiver: string;
  token: string;
  secret_ref: string | null;
  scheme: SubscriptionScheme;
  registration: 'koda' | 'manual';
  vendor_hook_id: string | null;
  state: SubscriptionState;
  reachability: 'tunnel' | 'relay' | 'host';
  last_delivery_at: number | null;
  last_verified_at: number | null;
  last_throttled_at: number | null;
  last_error: string | null;
  created_at: number;
}

export interface VendorWriteRow {
  vendor_id: string;
  run_id: string;
  automation_id: string | null;
  chain_depth: number;
  at: number;
  actor_id: string | null;
}

export const resourceOf = (row: Pick<PollRow, 'source' | 'account_id' | 'resource'>) => ({
  source: row.source,
  accountId: row.account_id,
  resource: row.resource,
});

export const resourceKey = (row: { source: string; accountId: string; resource: string }) =>
  JSON.stringify([row.source, row.accountId, row.resource]);
