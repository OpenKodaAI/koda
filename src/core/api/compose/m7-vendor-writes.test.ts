import { expect, it, vi } from 'vitest';
import { createIntegrationCatalogue } from '../../integrations';
import { KodaError } from '../../kernel';
import { vendorCalls, type VendorToolCall } from './m7-vendor-writes';

function setup(watched = true) {
  const writes = { started: vi.fn(), created: vi.fn(), failed: vi.fn() };
  const calls = vendorCalls({
    catalogue: createIntegrationCatalogue(),
    watched: () => watched,
    writes: () => writes,
  });
  const call = (patch: Partial<VendorToolCall> = {}): VendorToolCall => ({
    stepId: 'stp_1',
    runId: 'run_1',
    integrationId: 'linear',
    accountId: 'acc_1',
    tool: 'create_comment',
    classes: ['write', 'network'],
    timeoutMs: 1_000,
    ...patch,
  });
  return { writes, calls, call };
}

it('L18 AC 68: only a call that can make something leaves a trace, and before its request', async () => {
  const { writes, calls, call } = setup();
  const work = vi.fn(() => {
    expect(writes.started).toHaveBeenCalledOnce();
    return Promise.resolve('c1');
  });
  await calls.run(call(), work, (id) => id);
  expect(writes.created).toHaveBeenCalledWith('stp_1', 'c1');
  writes.started.mockClear();
  const quiet = () => Promise.resolve('x');
  await calls.run(call({ classes: ['read', 'network'] }), quiet, (id) => id);
  await calls.run(call({ tool: 'update_issue' }), quiet, (id) => id);
  expect(writes.started).not.toHaveBeenCalled();
  const other = setup(false);
  await other.calls.run(call(), quiet, (id) => id);
  expect(other.writes.started).not.toHaveBeenCalled();
});

it('L18 AC 68: a lost answer keeps the trace, and a refusal before the vendor takes it back', async () => {
  const { writes, calls, call } = setup();
  const fails = (code: 'net.timeout' | 'integrations.scope_missing') =>
    expect(
      calls.run(
        call(),
        () => Promise.reject(new KodaError(code)),
        () => null,
      ),
    ).rejects.toMatchObject({ code });
  await fails('net.timeout');
  await fails('integrations.scope_missing');
  // The tool said itself that it failed.
  await calls.run(
    call(),
    () => Promise.resolve(null),
    () => undefined,
  );
  expect(writes.failed.mock.calls).toEqual([
    ['stp_1', true],
    ['stp_1', false],
    ['stp_1', false],
  ]);
});

it('L16 AC 40: the id is read where the catalogue says, and never guessed', () => {
  const { calls } = setup();
  const read = (answer: unknown, tool = 'create_comment') =>
    calls.createdId({ integrationId: 'linear', tool }, answer);
  expect(read({ id: 'c1' })).toBe('c1');
  expect(read([{ type: 'text', text: '{"id":"c2"}' }])).toBe('c2');
  expect(read([{ type: 'text', text: 'Made c3' }])).toBeNull();
  expect(read({ comment: { id: 'c4' } })).toBeNull();
  expect(read({ id: 'c5' }, 'some_other_tool')).toBeNull();
});
