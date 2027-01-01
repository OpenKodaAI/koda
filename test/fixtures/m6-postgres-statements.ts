import { readFileSync } from 'node:fs';

export const statements = () =>
  readFileSync('/tmp/koda-pg.log', 'utf8')
    .split('\n')
    .filter((line) => /\b(?:statement:|execute [^:]+:)/.test(line));

export const rejected = [
  ['INSERT INTO t VALUES(1)', 'sql_not_read_only'],
  ['COMMIT; DELETE FROM t', 'sql_multiple_statements'],
  ['SET TRANSACTION READ WRITE; DELETE FROM t', 'sql_multiple_statements'],
  ['WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x', 'sql_not_read_only'],
  ["COPY t TO PROGRAM 'id'", 'sql_not_read_only'],
  ['SELECT * FROM t FOR UPDATE', 'sql_not_read_only'],
  ['not sql', 'sql_unparsable'],
  ['SELECT * INTO u FROM t', 'sql_not_read_only'],
  ['WITH x AS (SELECT * FROM t FOR SHARE) SELECT * FROM x', 'sql_not_read_only'],
  ['EXPLAIN ANALYZE INSERT INTO t VALUES(2)', 'sql_not_read_only'],
  ['EXPLAIN (ANALYZE ON) DELETE FROM t', 'sql_not_read_only'],
  ['COPY t TO STDOUT', 'sql_not_read_only'],
  ['SELECT 1\0; SELECT 2', 'sql_unparsable'],
  [';', 'sql_unparsable'],
] as const;
