import { externalId } from './endpoint';
export { classifyPostgres } from './sql';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { postgresPool } from '../../provider-net';
import type { AccountContext } from '../accounts/ports';
import type { PostgresDeps, PostgresConnector } from './ports';
import { definitions, operation } from './sql';
import { Results } from './results';
export type { PostgresConnector, PostgresDeps } from './ports';

const identitySql = `SELECT current_user, current_database(),
 EXISTS(SELECT FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE c.relkind IN ('r','v','p','f') AND n.nspname NOT IN ('pg_catalog','information_schema')
 AND pg_catalog.has_table_privilege(c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE'))`;
function credentials(ctx: AccountContext) {
  if (ctx.integrationId !== 'postgres' || !ctx.postgres)
    throw new KodaError('integrations.not_connected');
  return ctx.postgres;
}
export function createPostgres(deps: PostgresDeps): PostgresConnector {
  const pool = postgresPool(deps);
  return {
    definitions,
    retire: pool.retire,
    close: pool.close,
    async identity(ctx) {
      const { connection, generation, authorize } = credentials(ctx);
      const data = await pool.run({
        accountId: ctx.accountId,
        connection,
        generation,
        signal: ctx.signal,
        guard: () => authorize('identity'),
        fresh: true,
        command: { text: identitySql, values: [], write: false },
        sink: new Results((v) => v),
      });
      const { user, database, host, port } = connection;
      const result = z
        .tuple([z.literal(user), z.literal(database), z.enum(['t', 'f']).nullable()])
        .safeParse(data.rows[0]);
      if (!result.success || data.rows.length !== 1)
        throw new KodaError('integrations.account_mismatch');
      const role = result.data[2];
      return {
        externalId: externalId(connection),
        name: database,
        handle: user + '@' + host + ':' + port,
        roleCanWrite: role === null ? null : role === 't',
      };
    },
    async execute(ctx, name, args, guard) {
      const command = await operation(name, args);
      if (!command.supported) throw new KodaError('tool.invalid_input');
      const { connection, generation, authorize, redact } = credentials(ctx);
      const data = await pool.run({
        accountId: ctx.accountId,
        signal: ctx.signal,
        connection,
        generation,
        command,
        guard() {
          authorize(command.write ? 'write' : 'select');
          guard();
        },
        sink: new Results((value) =>
          redact(connection.password ? value.replaceAll(connection.password, '[redacted]') : value),
        ),
      });
      return { data };
    },
  };
}
