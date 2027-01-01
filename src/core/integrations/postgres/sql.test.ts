import { expect, it } from 'vitest';
import { classifyPostgres } from './index';

import { rejected } from '../../../../test/fixtures/m6-postgres-statements';
it.each(rejected)('L16 AC 28 refuses %s', async (sql, reason) => {
  await expect(classifyPostgres('query', { sql })).rejects.toMatchObject({
    code: 'integrations.' + reason,
  });
});
it.each([
  'SELECT 1',
  "SELECT ';'",
  'VALUES(1)',
  'SHOW TIME ZONE',
  'EXPLAIN DELETE FROM t',
  'EXPLAIN (ANALYZE FALSE) UPDATE t SET n=1',
  'EXPLAIN ANALYZE SELECT 1',
  'WITH x AS (SELECT 1) SELECT * FROM x',
])('L16 AC 28 reads %s', async (sql) => {
  expect(await classifyPostgres('query', { sql })).toEqual(['read']);
});
it.each([
  'DELETE FROM t',
  'WITH x AS (DELETE FROM t RETURNING *) SELECT 1',
  'DROP TABLE t',
  'DO $$BEGIN NULL; END$$',
  'CALL p()',
  "COPY t FROM PROGRAM 'id'",
  'CREATE TABLE t(i int)',
  'GRANT SELECT ON t TO reader',
  'TRUNCATE t',
  'SELECT 1 INTO t',
  'SET statement_timeout = 0',
])('L16 AC 28 raises %s', async (sql) => {
  expect(await classifyPostgres('execute', { sql })).toEqual(['write', 'delete']);
});
it('L16 AC 28 classifies ordinary DML and refuses options and multi-statement explain', async () => {
  expect(await classifyPostgres('execute', { sql: 'INSERT INTO t VALUES(1)' })).toEqual(['write']);
  await expect(classifyPostgres('explain', { sql: 'SELECT 1; SELECT 2' })).rejects.toMatchObject({
    code: 'integrations.sql_multiple_statements',
  });
  await expect(classifyPostgres('query', { sql: 'SELECT 1', host: 'extra' })).rejects.toMatchObject(
    { code: 'tool.invalid_input' },
  );
});
it('L16 AC 28 explain accepts an inner SQL statement, never injected EXPLAIN options', async () => {
  await expect(
    classifyPostgres('explain', { sql: '(ANALYZE TRUE) SELECT 1' }),
  ).rejects.toMatchObject({ code: 'integrations.sql_unparsable' });
});
it('L16 AC 28 exposes all six strict schemas offline without the wire peer', async () => {
  const { definitions } = await import('./sql');
  const defs = definitions();
  expect(defs.map((d) => d.name)).toEqual([
    'list_schemas',
    'list_tables',
    'describe_table',
    'query',
    'explain',
    'execute',
  ]);
  expect(defs.filter((d) => d.scope === 'write').map((d) => d.name)).toEqual(['execute']);
  for (const d of defs) expect(d.input.safeParse({ url: 'unapproved' }).success).toBe(false);
});
