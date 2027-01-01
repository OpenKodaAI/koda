import { BRIDGE_LIMITS, type WhatsappTemplate } from '@koda/contracts/entities/chat-bridge';
import type { Db, WriteTx } from '../../db';

/** The row of `bridge_settings`, or the defaults while nobody changed anything. */

export interface SettingsRow {
  transcribe_voice: number;
  transcribe_ack_at: number | null;
  /** The model the person agreed to. Another one needs a new yes (L14 §5.11). */
  transcribe_model: string | null;
  sender_hourly_limit: number;
  sender_queue_limit: number;
  template_name: string | null;
  template_language: string | null;
}

const DEFAULTS: SettingsRow = {
  transcribe_voice: 0,
  transcribe_ack_at: null,
  transcribe_model: null,
  sender_hourly_limit: BRIDGE_LIMITS.hourly.default,
  sender_queue_limit: BRIDGE_LIMITS.queue.default,
  template_name: null,
  template_language: null,
};

export const readSettings = (conn: Db['conn'], accountId: string): SettingsRow =>
  conn
    .prepare<[string], SettingsRow>('select * from bridge_settings where account_id = ?')
    .get(accountId) ?? DEFAULTS;

export function writeSettings(tx: WriteTx, accountId: string, patch: Partial<SettingsRow>): void {
  tx.conn
    .prepare(
      `insert into bridge_settings (account_id, transcribe_voice, transcribe_ack_at, transcribe_model,
         sender_hourly_limit, sender_queue_limit, template_name, template_language)
       values (@account_id, @transcribe_voice, @transcribe_ack_at, @transcribe_model,
         @sender_hourly_limit, @sender_queue_limit, @template_name, @template_language)
       on conflict do update set transcribe_voice = excluded.transcribe_voice,
         transcribe_ack_at = excluded.transcribe_ack_at,
         transcribe_model = excluded.transcribe_model,
         sender_hourly_limit = excluded.sender_hourly_limit,
         sender_queue_limit = excluded.sender_queue_limit,
         template_name = excluded.template_name, template_language = excluded.template_language`,
    )
    .run({ ...readSettings(tx.conn, accountId), ...patch, account_id: accountId });
}

export const templateOf = (row: SettingsRow): WhatsappTemplate | null =>
  row.template_name === null || row.template_language === null
    ? null
    : { name: row.template_name, language: row.template_language };
