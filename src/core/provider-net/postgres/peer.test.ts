import { afterEach, expect, it, vi } from 'vitest';
import { createServer, type Socket } from 'node:net';
import { FakeClock, KodaError } from '../../kernel';
import { createPostgres, type AccountContext } from '../../integrations';
import { once } from 'node:events';

function number(value: number) {
  const data = Buffer.alloc(4);
  data.writeInt32BE(value);
  return data;
}
function packet(type: string, ...parts: Buffer[]) {
  const data = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(type), number(data.length + 4), data]);
}
const column = packet(
  'T',
  Buffer.from([0, 1]),
  Buffer.from('value\0'),
  Buffer.alloc(6),
  number(25),
  Buffer.alloc(8),
);
const value = Buffer.from('fake-fixture');
const row = packet('D', Buffer.from([0, 1]), number(value.length), value);
const ready = packet('Z', Buffer.from('I'));
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});
/** The answer to COMMIT: a SQLSTATE, a rolled back tag, or the fields of a localized error. */
type Commit = '23503' | 'ROLLBACK' | '40003' | '08007' | { localized: string };
async function fixture(commit?: Commit) {
  const statements: string[] = [];
  const frames: string[] = [];
  const sockets = new Set<Socket>();
  let connects = 0;
  let executes = 0;
  let onExecute: (text: string) => void = () => {};
  const server = createServer((socket) => {
    sockets.add(socket);
    connects++;
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    let pending = Buffer.alloc(0);
    let startup = true;
    let sql = '';
    let left: number | undefined;
    socket.on('data', (data) => {
      pending = Buffer.concat([pending, Buffer.from(data)]);
      while (pending.length >= 5) {
        const offset = startup ? 0 : 1;
        const length = pending.readUInt32BE(offset) + offset;
        if (pending.length < length) return;
        const body = pending.subarray(offset + 4, length);
        const type = pending.toString('ascii', 0, 1);
        pending = pending.subarray(length);
        if (startup) {
          startup = false;
          socket.write(Buffer.concat([packet('R', number(0)), ready]));
          continue;
        }
        frames.push(type);
        if (type === 'P') {
          sql = body.toString().split('\0')[1] ?? '';
          statements.push(sql);
          left = undefined;
          socket.write(packet('1'));
        }
        if (type === 'B') socket.write(packet('2'));
        if (type === 'D') socket.write(/^SELECT|RETURNING/.test(sql) ? column : packet('n'));
        if (type === 'E') {
          onExecute(sql);
          if (sql === 'COMMIT' && commit) {
            socket.write(
              commit === 'ROLLBACK'
                ? packet('C', Buffer.from('ROLLBACK\0'))
                : packet(
                    'E',
                    Buffer.from(
                      typeof commit === 'string'
                        ? 'SERROR\0C' + commit + '\0Mfake-fixture\0\0'
                        : commit.localized + '\0Mfake-fixture\0\0',
                    ),
                  ),
            );
            continue;
          }
          if (sql === 'SELECT 404') continue;
          if (sql === 'SELECT 413') {
            socket.write(Buffer.concat([Buffer.from('D'), number(9000000)]));
            continue;
          }
          if (sql === 'SELECT 403') {
            socket.write(packet('E', Buffer.from('SERROR\0C28P01\0Mfake-fixture\0\0')));
            continue;
          }
          // `<count> AS many, <size> AS size` answers with that many rows of that many bytes.
          const many = /(\d+) AS many, (\d+) AS size/.exec(sql);
          if (many) {
            executes++;
            left ??= Number(many[1]);
            const n = Math.min(body.readInt32BE(body.length - 4) || Infinity, left);
            left -= n;
            const cell = Buffer.alloc(Number(many[2]), 'x');
            const data = packet('D', Buffer.from([0, 1]), number(cell.length), cell);
            for (let i = 0; i < n; i++) socket.write(data);
            const tag = sql.startsWith('SELECT') ? 'SELECT ' : 'INSERT 0 ';
            socket.write(left ? packet('s') : packet('C', Buffer.from(tag + many[1] + '\0')));
            continue;
          }
          if (sql.startsWith('SELECT')) socket.write(row);
          socket.write(
            packet('C', Buffer.from(sql.startsWith('SELECT') ? 'SELECT 1\0' : sql + '\0')),
          );
        }
        if (type === 'C') socket.write(packet('3'));
        if (type === 'S') socket.write(ready);
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing test listener');
  const clock = new FakeClock();
  const pg = createPostgres({ clock, kodaPorts: { list: () => [] } });
  cleanups.push(() => {
    pg.close();
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const ctx: AccountContext = {
    integrationId: 'postgres',
    accountId: 'a',
    methodIndex: 0,
    postgres: {
      connection: {
        host: '127.0.0.1',
        port: address.port,
        database: 'fixture',
        user: 'fixture',
        password: 'fake-fixture',
        tls: 'disable',
        timeoutSeconds: 1,
      },
      generation: 'first',
      authorize: () => {},
      redact: (v) => v,
    },
  };
  const query = (sql: string, context = ctx) => pg.execute(context, 'query', { sql }, () => {});
  return {
    pg,
    ctx,
    query,
    clock,
    sockets,
    statements,
    frames,
    connects: () => connects,
    executes: () => executes,
    on(fn: (text: string) => void) {
      onExecute = fn;
    },
  };
}
it('L16 AC 28 refuses before checkout, uses extended frames only, resets and expires sessions', async () => {
  const f = await fixture();
  await expect(f.query('INSERT INTO t VALUES(1)')).rejects.toMatchObject({
    code: 'integrations.sql_not_read_only',
  });
  expect(f.connects()).toBe(0);
  const result = await f.query('SELECT 1');
  expect(result.data).toMatchObject({ rows: [['[redacted]']] });
  expect(f.statements).toEqual(['BEGIN READ ONLY', 'SELECT 1', 'ROLLBACK', 'DISCARD ALL']);
  expect(f.frames).not.toContain('Q');
  expect(f.frames).toContain('C');
  await f.query('SELECT 2');
  expect(f.connects()).toBe(1);
  f.clock.advance(300001);
  await f.query('SELECT 3');
  expect(f.connects()).toBe(2);
});
it('L16 AC 28 guards the commit, isolates accounts and never retries an ambiguous outcome', async () => {
  const f = await fixture();
  let enabled = true;
  const insert = () =>
    f.pg.execute(f.ctx, 'execute', { sql: 'INSERT INTO t VALUES(4)' }, () => {
      if (!enabled) throw new KodaError('guardrail.denied');
    });
  f.on((text) => {
    if (text.startsWith('INSERT')) enabled = false;
  });
  await expect(insert()).rejects.toMatchObject({ code: 'guardrail.denied' });
  expect(f.statements.at(-1)).toBe('ROLLBACK');
  enabled = true;
  f.on((text) => {
    if (text === 'COMMIT') for (const socket of f.sockets) socket.destroy();
  });
  await expect(insert()).rejects.toMatchObject({
    code: 'run.outcome_unknown',
    retryable: false,
    detail: 'commit_outcome_unknown',
  });
  expect(f.statements.filter((s) => s === 'COMMIT')).toHaveLength(1);
  await f.query('SELECT 1', { ...f.ctx, accountId: 'b' });
  await f.query('SELECT 2');
  expect(f.connects()).toBe(4);
});
it.each([
  ['23503', 'tool.terminated'],
  ['ROLLBACK', 'tool.terminated'],
  ['40003', 'run.outcome_unknown'],
  ['08007', 'run.outcome_unknown'],
] as const)('R4027: classify COMMIT response %s as %s', async (commit, code) => {
  const f = await fixture(commit);
  const result = await f.pg
    .execute(f.ctx, 'execute', { sql: 'INSERT INTO t VALUES(4)' }, () => {})
    .catch((e: unknown) => e);
  expect(result).toMatchObject({ code, retryable: false });
  expect(f.statements.filter((s) => s === 'COMMIT')).toHaveLength(1);
  expect(JSON.stringify(result)).not.toContain('fake-fixture');
});
it('L16 AC 28 drops canceled queue entries, closes the active peer and maps authentication rejection', async () => {
  const f = await fixture();
  const ctl = new AbortController();
  const active = f.query('SELECT 404', { ...f.ctx, signal: ctl.signal });
  await vi.waitFor(() => expect(f.statements).toContain('SELECT 404'));
  const second = new AbortController();
  const queued = f.query('SELECT 2', { ...f.ctx, signal: second.signal });
  second.abort();
  await expect(queued).rejects.toMatchObject({ code: 'rpc.cancelled' });
  ctl.abort();
  await expect(active).rejects.toMatchObject({ code: 'rpc.cancelled' });
  expect(f.statements).not.toContain('SELECT 2');
  const expired = await f.query('SELECT 403').catch((e: unknown) => e);
  expect(expired).toMatchObject({ code: 'integrations.account_expired' });
  expect(JSON.stringify(expired)).not.toContain('fake-fixture');
});
it('L16 AC 28 enforces a client deadline even for a silent peer, then recovers', async () => {
  const f = await fixture();
  const result = f.query('SELECT 404');
  await vi.waitFor(() => expect(f.statements).toContain('SELECT 404'));
  f.clock.advance(11001);
  await expect(result).rejects.toMatchObject({ code: 'tool.timeout', retryable: false });
  await f.query('SELECT 1');
  expect(f.connects()).toBe(2);
});

it('L16 §5 / R4072: a read fetches growing batches and stops at the row cap', async () => {
  const f = await fixture();
  const big = await f.query('SELECT 10000 AS many, 1 AS size');
  expect(big.data).toMatchObject({ rowCount: null, omitted: null, more: true });
  expect(big.data).toHaveProperty('rows.length', 1000);
  expect(f.executes()).toBeLessThanOrEqual(10);
  // The portal is closed, then the transaction rolls back and the session is reset.
  expect(f.statements.slice(-2)).toEqual(['ROLLBACK', 'DISCARD ALL']);
  // The end was reached, so the total is known.
  const small = await f.query('SELECT 1003 AS many, 1 AS size');
  expect(small.data).toMatchObject({ rowCount: 1003, omitted: 3 });
  expect(small.data).not.toHaveProperty('more');
  expect(f.connects()).toBe(1);
});
it('L16 §5 / R4072: a read stops soon after the byte cap', async () => {
  const f = await fixture();
  const wide = await f.query('SELECT 10000 AS many, 300000 AS size');
  expect(wide.data).toMatchObject({ rowCount: null, omitted: null, more: true });
  expect(wide.data).toHaveProperty('rows.length', 3);
  expect(f.executes()).toBe(1);
});
it('L16 §5 / R4072: a write reads every returned row, so its effect and counts are complete', async () => {
  const f = await fixture();
  const sql = 'INSERT INTO t SELECT 1 RETURNING 10000 AS many, 1 AS size';
  const result = await f.pg.execute(f.ctx, 'execute', { sql }, () => {});
  expect(result.data).toMatchObject({ rowCount: 10000, omitted: 9000 });
  expect(f.executes()).toBeLessThanOrEqual(40);
  expect(f.statements.at(-1)).toBe('COMMIT');
});
it('L16 AC 28 rejects a giant field at its frame header without buffering the body', async () => {
  const f = await fixture();
  await expect(f.query('SELECT 413')).rejects.toMatchObject({ code: 'net.too_large' });
  await f.query('SELECT 1');
  expect(f.connects()).toBe(2);
});
it('L16 AC 28 checks authority after an async address lookup and blocks unsupported protocol controls', async () => {
  const f = await fixture();
  const guard = vi
    .fn()
    .mockImplementationOnce(() => {})
    .mockImplementation(() => {
      throw new KodaError('guardrail.denied');
    });
  await expect(f.pg.execute(f.ctx, 'query', { sql: 'SELECT 1' }, guard)).rejects.toMatchObject({
    code: 'guardrail.denied',
  });
  for (const sql of ['COMMIT', 'COPY t FROM STDIN', 'COPY t TO STDOUT'])
    await expect(f.pg.execute(f.ctx, 'execute', { sql }, () => {})).rejects.toMatchObject({
      code: 'tool.invalid_input',
    });
  expect(f.connects()).toBe(0);
});
it.each([
  // `S` is translated by `lc_messages`; `V` never is.
  ['SERRO\0VERROR\0C23503', 'tool.terminated'],
  ['SFATAL\0VFATAL\0C57P01', 'run.outcome_unknown'],
  ['SPÂNICO\0VPANIC\0CXX000', 'run.outcome_unknown'],
  ['SERRO\0VERROR\0C40003', 'run.outcome_unknown'],
  // A server without `V` whose severity Koda cannot read gives no verdict.
  ['SERRO\0C23503', 'run.outcome_unknown'],
] as const)('L16 §5 / R4076: a localized COMMIT error %j gives %s', async (localized, code) => {
  const f = await fixture({ localized });
  await expect(
    f.pg.execute(f.ctx, 'execute', { sql: 'INSERT INTO t VALUES(1)' }, () => {}),
  ).rejects.toMatchObject({ code });
});
