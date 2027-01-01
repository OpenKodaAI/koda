import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EFFORT_LEVELS } from '@koda/contracts/entities/common';
import { PROFILE_SOURCES } from '@koda/contracts/entities/model';
import { CREDENTIAL_KINDS, CREDENTIAL_STATUSES } from '@koda/contracts/entities/provider';
import {
  COST_SOURCES,
  ESTIMATE_REASONS,
  USAGE_PURPOSES,
  USAGE_RUNTIMES,
  USAGE_SOURCES,
  USAGE_STATUSES,
} from '@koda/contracts/entities/usage';
import { migratedTestDb, type MigratedTestDb } from '../testing';

/** M2 constraints (L04 §2, L21 §2.1): both FKs of the mutual pair, CHECKs equal to the contract. */

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

const PRV = 'prv_01J0000000000000000000000A';
const CRD = 'crd_01J0000000000000000000000A';

function run(sql: string, params: Record<string, unknown> = {}): void {
  t.db.write(() => t.db.conn.prepare(sql).run(params));
}

function connection(id = PRV, name = 'Anthropic'): void {
  run(
    `insert into provider_connections (id, brand, name, created_at, updated_at)
     values (@id, 'anthropic', @name, 0, 0)`,
    { id, name },
  );
}

function credential(fields: Record<string, unknown> = {}): void {
  const row = { id: CRD, connection_id: PRV, kind: 'api-key', label: 'Work key', ...fields };
  const cols = Object.keys(row);
  run(
    `insert into provider_credentials (${cols.join(', ')}, created_at, updated_at)
     values (${cols.map((c) => `@${c}`).join(', ')}, 0, 0)`,
    row,
  );
}

function usage(fields: Record<string, unknown> = {}): void {
  const row = {
    id: 'use_1',
    at: 1,
    started_at: 0,
    idempotency_key: 'k1',
    purpose: 'connection-test',
    runtime: 'native',
    source: 'api',
    provider_brand: 'anthropic',
    provider_label: 'Anthropic',
    model_id: `${PRV}:m`,
    model_slug: 'm',
    model_label: 'M',
    cost_source: 'computed',
    status: 'ok',
    local_bucket: '2026-01-01T00',
    local_weekday: 3,
    ...fields,
  };
  const cols = Object.keys(row);
  run(
    `insert into usage_events (${cols.join(', ')}) values (${cols.map((c) => `@${c}`).join(', ')})`,
    row,
  );
}

const fails = (fn: () => void) => expect(fn).toThrow();

describe('provider_connections ⇄ provider_credentials', () => {
  it('cascades credentials, windows and models when a connection is deleted', () => {
    connection();
    credential();
    run(
      `insert into usage_windows (credential_id, window_key, label, source) values (@c, 'credits', 'Credits', 'provider-api')`,
      { c: CRD },
    );
    run(
      `insert into models (id, connection_id, slug, profile_json, profile_source, synced_at)
       values (@id, @p, 'm', '{}', 'inferred', 0)`,
      { id: `${PRV}:m`, p: PRV },
    );
    run('delete from provider_connections where id = @p', { p: PRV });
    for (const table of ['provider_credentials', 'usage_windows', 'models'])
      expect(t.db.conn.prepare(`select count(*) from ${table}`).pluck().get(), table).toBe(0);
  });

  it('sets default_credential_id to null when the default credential is deleted', () => {
    connection();
    credential();
    run('update provider_connections set default_credential_id = @c', { c: CRD });
    run('delete from provider_credentials where id = @c', { c: CRD });
    expect(
      t.db.conn.prepare('select default_credential_id from provider_connections').pluck().get(),
    ).toBeNull();
  });

  it('refuses a default credential or a credential that points nowhere', () => {
    connection();
    fails(() => run("update provider_connections set default_credential_id = 'crd_missing'"));
    fails(() => credential({ connection_id: 'prv_missing' }));
  });

  it('names are unique case-insensitively; labels per connection', () => {
    connection();
    fails(() => connection('prv_01J0000000000000000000000B', 'ANTHROPIC'));
    credential();
    fails(() => credential({ id: 'crd_2', label: 'work KEY' }));
  });

  it('bounds the connection limits and plan price (L04 §5.12)', () => {
    connection();
    fails(() => run('update provider_connections set max_in_flight = 33'));
    fails(() => run('update provider_connections set max_concurrent_runs = 0'));
    fails(() => credential({ plan_monthly_micro: 10_000_000_001 }));
  });
});

describe('CHECK lists equal the contract enums', () => {
  it('credential kind and status', () => {
    connection();
    CREDENTIAL_KINDS.forEach((kind, i) => credential({ id: `crd_k${i}`, kind, label: kind }));
    CREDENTIAL_STATUSES.forEach((status, i) =>
      credential({ id: `crd_s${i}`, status, label: status }),
    );
    fails(() => credential({ id: 'crd_x', kind: 'token', label: 'x' }));
  });

  it('model profile source and the effort ladder', () => {
    connection();
    PROFILE_SOURCES.forEach((source, i) =>
      run(
        `insert into models (id, connection_id, slug, profile_json, profile_source, synced_at)
         values (@id, @p, @slug, '{}', @source, 0)`,
        { id: `${PRV}:m${i}`, p: PRV, slug: `m${i}`, source },
      ),
    );
    for (const effort of EFFORT_LEVELS)
      run('update model_defaults set effort = @effort', { effort });
    fails(() => run("update model_defaults set effort = 'turbo'"));
    fails(() => run('insert into model_defaults (id) values (2)'));
  });

  it('every ledger enum', () => {
    let n = 0;
    const each = (column: string, values: readonly string[]) => {
      for (const value of values) {
        n += 1;
        usage({ id: `use_${n}`, idempotency_key: `k${n}`, [column]: value });
      }
      fails(() => usage({ id: 'use_bad', idempotency_key: 'bad', [column]: 'nope' }));
    };
    each('purpose', USAGE_PURPOSES);
    each('runtime', USAGE_RUNTIMES);
    each('source', USAGE_SOURCES);
    each('cost_source', COST_SOURCES);
    each('status', USAGE_STATUSES);
    each('estimate_reason', ESTIMATE_REASONS);
  });
});

describe('usage_events', () => {
  it('generates tokens_total, billed and equivalent cost by source; null stays unpriced', () => {
    usage({ input_tokens: 10, cache_read_tokens: 5, output_tokens: 7, cost_micro: 300 });
    usage({ id: 'use_2', idempotency_key: 'k2', source: 'subscription', cost_micro: 50 });
    usage({ id: 'use_3', idempotency_key: 'k3', cost_micro: null });
    const rows = t.db.conn
      .prepare('select tokens_total, billed_micro, equivalent_micro from usage_events order by id')
      .all();
    expect(rows).toEqual([
      { tokens_total: 22, billed_micro: 300, equivalent_micro: 0 },
      { tokens_total: 0, billed_micro: 0, equivalent_micro: 50 },
      { tokens_total: 0, billed_micro: null, equivalent_micro: 0 },
    ]);
  });

  it('refuses a replayed idempotency key and negative counts', () => {
    usage();
    fails(() => usage({ id: 'use_2' }));
    fails(() => usage({ id: 'use_3', idempotency_key: 'k3', output_tokens: -1 }));
  });
});
