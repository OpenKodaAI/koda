import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { realClock, KodaError } from '../../kernel';
import { createPostgres } from '../index';
import { rejected, statements } from '../../../../test/fixtures/m6-postgres-statements';
import { connection } from './endpoint';
import type { AccountContext } from '../accounts/ports';

// Only in the disposable Linux namespace prepared with the L16 fixture (ADR 0147).
it.skipIf(process.env.KODA_ISOLATED_POSTGRES !== '1')(
  'L16 AC 28 isolated TLS peer, verified identity, refusal before dispatch, rollback, deadlines and revocation',
  async () => {
    const ca = readFileSync('/tmp/data/server.crt', 'utf8');
    const deps = { clock: realClock, kodaPorts: { list: () => [] } };
    const pg = createPostgres({ ...deps, ca });
    const untrusted = createPostgres(deps);
    let write = true;
    function context(user = 'fixture', host = 'localhost', verified = true): AccountContext {
      const tls = verified ? 'verify-full' : 'require';
      const risk = verified ? undefined : { host, port: 5432, tls: 'require' as const };
      return {
        accountId: user,
        integrationId: 'postgres',
        methodIndex: 0,
        postgres: {
          connection: connection('postgresql://' + user + '@' + host + '/postgres', {
            tls,
            risk,
            timeoutSeconds: 1,
          }),
          generation: user,
          authorize(scope) {
            if (scope === 'write' && !write) throw new KodaError('guardrail.denied');
          },
          redact: (v) => v,
        },
      };
    }
    const ctx = context();
    const query = (sql: string) => pg.execute(ctx, 'query', { sql }, () => {});
    try {
      await expect(untrusted.identity(ctx)).rejects.toMatchObject({
        code: 'integrations.host_not_allowed',
      });
      await expect(pg.identity(context('fixture', '127.0.0.1'))).rejects.toMatchObject({
        code: 'integrations.host_not_allowed',
      });
      expect(await untrusted.identity(context('fixture', 'localhost', false))).toMatchObject({
        roleCanWrite: true,
      });
      await expect(untrusted.identity(ctx)).rejects.toMatchObject({
        code: 'integrations.host_not_allowed',
      });
      expect(await pg.identity(ctx)).toMatchObject({ roleCanWrite: true });
      expect(await pg.identity(context('reader'))).toMatchObject({ roleCanWrite: false });
      const before = statements().length;
      for (const [sql, reason] of rejected)
        await expect(query(sql)).rejects.toMatchObject({ code: 'integrations.' + reason });
      expect(statements()).toHaveLength(before);
      await expect(query('SELECT f()')).rejects.toMatchObject({
        code: 'integrations.sql_not_read_only',
        detail: '25006',
      });
      await expect(query('SELECT pg_sleep(60)')).rejects.toMatchObject({
        code: 'tool.timeout',
        detail: '57014',
      });
      expect(await query('SELECT count(*) FROM t')).toMatchObject({ data: { rows: [['0']] } });
      const insert = () =>
        pg.execute(ctx, 'execute', { sql: 'INSERT INTO t VALUES(7) RETURNING n' }, () => {});
      write = false;
      await expect(insert()).rejects.toMatchObject({ code: 'guardrail.denied' });
      write = true;
      expect(await insert()).toMatchObject({ data: { rows: [['7']], rowCount: 1 } });
      expect(await query('SELECT count(*) FROM t')).toMatchObject({ data: { rows: [['1']] } });
      expect(await query('SELECT generate_series(1,1003)')).toMatchObject({ data: { omitted: 3 } });
      expect(await query("SELECT repeat('x',1048576)")).toMatchObject({
        data: { rows: [], omitted: 1 },
      });
      for (const [name, args] of [
        ['list_schemas', {}],
        ['list_tables', { schema: 'public' }],
        ['describe_table', { schema: 'public', table: 't' }],
        ['explain', { sql: 'SELECT * FROM t' }],
      ] as const)
        expect(await pg.execute(ctx, name, args, () => {})).toMatchObject({
          data: { rows: expect.any(Array) },
        });
      expect(statements().some((line) => line.includes('execute '))).toBe(true);
      expect(statements().filter((line) => line.includes('statement:'))).toHaveLength(0);
    } finally {
      pg.close();
      untrusted.close();
    }
  },
);
