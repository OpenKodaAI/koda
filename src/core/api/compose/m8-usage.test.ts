import { afterEach, expect, it } from 'vitest';
import { createInProcessClient, openTestCore } from '../testing';

/** The upkeep of the ledger in a composed Core (L21 §5.6, §5.7). */

let t: ReturnType<typeof openTestCore> | undefined;
afterEach(() => {
  t?.close();
  t = undefined;
});

const zone = () =>
  t?.core.db.conn.prepare('select zone, target_zone from usage_projection_state').get();
const event = (id: number) =>
  t?.core.db.conn
    .prepare(
      `insert into usage_events (id, at, started_at, purpose, runtime, source, provider_id,
         provider_brand, provider_label, model_id, model_slug, model_label, input_tokens,
         output_tokens, cost_source, status, idempotency_key, local_bucket, local_weekday)
       values (?, 0, 0, 'chat', 'native', 'api', 'prv_1', 'openai', 'Work', 'prv_1:m', 'm', 'M', 1,
         1, 'none', 'ok', ?, '1970-01-01T00', 3)`,
    )
    .run(`use_${id}`, `key-${id}`);

it('L21 §5.6: a new time zone setting and a zone found after sleep both move the buckets', async () => {
  t = openTestCore();
  t.clock.setZone('UTC');
  t.clock.advance(0);
  expect(zone()).toEqual({ zone: 'UTC', target_zone: null });
  event(1);
  const client = createInProcessClient(t.core);
  await client.settings.set({ key: 'timezone', value: 'Asia/Tokyo' });
  expect(zone()).toEqual({ zone: 'UTC', target_zone: 'Asia/Tokyo' });
  t.clock.advance(0);
  t.clock.advance(0);
  expect(zone()).toEqual({ zone: 'Asia/Tokyo', target_zone: null });
  await client.settings.set({ key: 'timezone', value: 'auto' });
  t.clock.advance(0);
  t.clock.advance(0);
  expect(zone()).toEqual({ zone: 'UTC', target_zone: null });
  t.clock.setZone('America/New_York');
  t.core.bus.emit('power.resumed', { at: '2026-01-01T00:00:00.000Z' });
  t.clock.advance(0);
  t.clock.advance(0);
  expect(zone()).toEqual({ zone: 'America/New_York', target_zone: null });
});

it('L21 §5.6: safe mode does no background work on the ledger', () => {
  t = openTestCore({ safeMode: true });
  t.clock.advance(60_000);
  expect(zone()).toBeUndefined();
});

it('L21 §5.7: a person who never set how long the detail stays has 400 days of it', () => {
  t = openTestCore();
  t.clock.setZone('UTC');
  t.clock.advance(0);
  event(1);
  const rows = () => t?.core.db.conn.prepare('select count(*) from usage_events').pluck().get();
  for (let minute = 0; minute < 16; minute += 1) t.clock.advance(60_000);
  expect(t.sink.records.filter(({ msg }) => msg === 'usage background job failed')).toEqual([]);
  expect(rows()).toBe(0);
});
