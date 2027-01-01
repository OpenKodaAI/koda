import { watchFrames } from './frames';
import { Socket, isIP } from 'node:net';
import pg from 'pg';
import * as z from 'zod';
import { KodaError, isKodaError } from '../../kernel';
import { BoundedCursor, drain } from './rows';
import type { PgRequest, PostgresConnection, PostgresDeps } from './ports';

function rejectedCommit(error: unknown, severity?: string) {
  // FATAL and PANIC end the session, perhaps after the commit record. A connection exception or an explicit statement_completion_unknown is not a verdict.
  return (
    error instanceof pg.DatabaseError &&
    (severity ?? error.severity) === 'ERROR' &&
    !!error.code &&
    !error.code.startsWith('08') &&
    error.code !== '40003'
  );
}
export function failure(error: unknown, phase: 'open' | 'query' | 'commit', severity?: string) {
  if (phase === 'commit' && !rejectedCommit(error, severity))
    return new KodaError('run.outcome_unknown', { detail: 'commit_outcome_unknown' });
  if (isKodaError(error)) return error;
  const code = z.object({ code: z.string() }).safeParse(error).data?.code;
  if (code === '28P01' || code === '28000') return new KodaError('integrations.account_expired');
  if (code === '25006') return new KodaError('integrations.sql_not_read_only', { detail: code });
  if (code === '57014') return new KodaError('tool.timeout', { detail: code, retryable: false });
  if (code === '42601') return new KodaError('integrations.sql_unparsable');
  if (phase === 'open') {
    if (code && /^(E(?:CONN|HOST|NET|TIME)|57P)/.test(code))
      return new KodaError('net.unreachable');
    return new KodaError('integrations.host_not_allowed');
  }
  return new KodaError('tool.terminated');
}
export function driver(deps: PostgresDeps, c: PostgresConnection, address: string) {
  const socket = new Socket();
  const ssl =
    c.tls === 'disable'
      ? false
      : {
          rejectUnauthorized: c.tls === 'verify-full',
          ...(isIP(c.host) ? {} : { servername: c.host }),
          ...(deps.ca ? { ca: deps.ca } : {}),
        };
  // Never let the driver consult a local password file or interpret URI options.
  const config = {
    stream: () => socket,
    host: address,
    port: c.port,
    user: c.user,
    database: c.database,
    password: () => c.password,
    ssl,
    sslnegotiation: 'postgres' as const,
    application_name: 'koda',
    replication: 'false',
    options:
      '-c default_transaction_read_only=on -c client_encoding=UTF8 -c standard_conforming_strings=on',
    statement_timeout: c.timeoutSeconds * 1000,
    connectionTimeoutMillis: 0,
  };
  const client = new pg.Client(config);
  const close = () => {
    socket.destroy();
  };
  client.on('error', close);
  async function extended(text: string) {
    const query = { text, queryMode: 'extended', rowMode: 'array' as const };
    return client.query(query);
  }
  let committing = false;
  let severity: () => string | undefined = () => undefined;
  async function run<T>(req: PgRequest<T>) {
    const { write } = req.command;
    req.guard();
    await extended(write ? 'BEGIN READ WRITE' : 'BEGIN READ ONLY');

    let result: T;
    try {
      req.guard();
      const cursor = new BoundedCursor(req.command);
      client.query(cursor);
      result = await drain(cursor, req);
      req.guard();
      if (!write) {
        await extended('ROLLBACK');
        await extended('DISCARD ALL');
      }
    } catch (error) {
      if (!socket.destroyed) await extended('ROLLBACK').catch(close);
      throw failure(error, 'query');
    }
    if (write) {
      committing = true;
      const response = await extended('COMMIT').catch((error: unknown) => {
        throw failure(error, 'commit', severity());
      });
      committing = false;
      if (response.command !== 'COMMIT') throw new KodaError('tool.terminated');
    }
    return result;
  }
  return {
    run,
    open: async () => {
      await client.connect();
      severity = watchFrames(client.connection.stream);
    },
    close,
    alive: () => !socket.destroyed,
    committing: () => committing,
  };
}
