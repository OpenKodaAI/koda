import { describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { contract } from '@koda/contracts/rpc';
import { testKernel } from '../kernel/testing';
import { createCallInterceptor, type CallInterceptor } from './interceptor';
import { passThroughGuards } from './port-defaults';

type CallOptions = Parameters<CallInterceptor>[0];

function setup() {
  const kernel = testKernel();
  const timed: [procedure: string, ms: number][] = [];
  const guards = {
    ...passThroughGuards(),
    timed: (procedure: string, ms: number) => void timed.push([procedure, ms]),
  };
  const intercept = createCallInterceptor({ ...kernel, guards });
  /** Calls `path` through the interceptor with `next` standing in for oRPC and the handler. */
  function call(
    path: string[],
    procedure: unknown,
    input: unknown,
    next: (signal: AbortSignal | undefined) => Promise<unknown>,
  ): Promise<unknown> {
    const options = {
      path,
      procedure,
      input,
      context: { principal: 'local-desktop', clientId: 'test' },
      errors: {},
      signal: undefined,
      lastEventId: undefined,
    } as unknown as CallOptions;
    return intercept({ ...options, next: (o) => next(o?.signal) });
  }
  return { ...kernel, call, timed };
}

async function failure(call: Promise<unknown>) {
  try {
    await call;
  } catch (error) {
    return toKodaError(error);
  }
  throw new Error('expected the call to fail');
}

describe('timeoutMs (L01 §3.2)', () => {
  it('fails a query with rpc.timeout at its deadline and aborts the handler', async () => {
    const t = setup();
    let seen: AbortSignal | undefined;
    const pending = failure(
      t.call(['system', 'boot'], contract.system.boot, {}, (signal) => {
        seen = signal;
        return new Promise(() => undefined);
      }),
    );
    t.clock.advance(29_999);
    expect(seen?.aborted).toBe(false);
    t.clock.advance(1);
    expect((await pending).code).toBe('rpc.timeout');
    expect(seen?.aborted).toBe(true);
  });

  it('cancels the deadline timer when the call settles', async () => {
    const t = setup();
    await t.call(['system', 'ping'], contract.system.ping, {}, () => Promise.resolve({ ok: true }));
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('puts no deadline on streams', async () => {
    const t = setup();
    await t.call(['feed', 'changes'], contract.feed.changes, { after: 0 }, () =>
      Promise.resolve('iterator'),
    );
    expect(t.clock.pendingTimers()).toBe(0);
  });
});

describe('the time of a call (L27 §2)', () => {
  it('is told for a query and a command, also when it fails', async () => {
    const t = setup();
    const slow = (answer: Promise<unknown>) => {
      t.clock.advance(120);
      return answer;
    };
    await t.call(['system', 'boot'], contract.system.boot, {}, () => slow(Promise.resolve({})));
    await failure(
      t.call(['system', 'info'], contract.system.info, {}, () => slow(Promise.reject(new Error()))),
    );
    expect(t.timed).toEqual([
      ['system.boot', 120],
      ['system.info', 120],
    ]);
  });

  it('counts with the clock that nobody sets', async () => {
    const t = setup();
    await t.call(['system', 'ping'], contract.system.ping, {}, () => {
      t.clock.setWall(t.clock.now() + 3_600_000);
      return Promise.resolve({ ok: true });
    });
    expect(t.timed).toEqual([['system.ping', 0]]);
  });

  it('is not told for a stream, a dialog or a name that is no procedure', async () => {
    const t = setup();
    const answer = () => Promise.resolve('x');
    await t.call(['feed', 'changes'], contract.feed.changes, { after: 0 }, answer);
    await t.call(['app', 'exportDiagnostics'], contract.app.exportDiagnostics, {}, answer);
    await failure(t.call(['app', 'KODA-CANARY'], {}, {}, answer));
    expect(t.timed).toEqual([]);
  });
});

describe('sensitive procedures (L01 §3.2, §5.10)', () => {
  const secret = 'hunter2-correct-horse';

  it('drop the error text on the wire and in the log, keeping the code', async () => {
    const t = setup();
    const error = await failure(
      t.call(['vault', 'unlock'], contract.vault.unlock, { passphrase: secret }, () =>
        Promise.reject(new Error(`could not use ${secret}`)),
      ),
    );
    expect(error.code).toBe('core.internal');
    expect(error.detail).toBeUndefined();
    expect(JSON.stringify(t.sink.records)).not.toContain(secret);
    expect(t.sink.records.some((r) => r.msg === 'rpc call failed')).toBe(true);
  });

  it('keep the developer text of ordinary procedures', async () => {
    const t = setup();
    const error = await failure(
      t.call(['system', 'ping'], contract.system.ping, {}, () => Promise.reject(new Error('boom'))),
    );
    expect(error).toMatchObject({ code: 'core.internal', detail: 'boom' });
  });

  it('never log the input of any call', async () => {
    const t = setup();
    await t.call(['vault', 'unlock'], contract.vault.unlock, { passphrase: secret }, () =>
      Promise.resolve({ value: { ok: true }, changeSeq: 0 }),
    );
    expect(t.sink.records).toHaveLength(1);
    expect(t.sink.records[0]).toMatchObject({ msg: 'rpc call' });
    expect(JSON.stringify(t.sink.records)).not.toContain(secret);
  });
});

describe('unknown procedures', () => {
  it('answer rpc.not_found', async () => {
    const t = setup();
    const error = await failure(
      t.call(['nope'], contract.system.ping, {}, () => Promise.resolve()),
    );
    expect(error.code).toBe('rpc.not_found');
  });
});
