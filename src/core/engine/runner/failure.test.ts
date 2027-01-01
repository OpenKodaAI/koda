import { describe, expect, it } from 'vitest';
import { KodaError } from '../../kernel';
import type { RunEventName, RunTransitions, TransitionFacts } from '../runs/ports';
import { createFailures } from './failure';

/** How a failure leaves `running` (L06 rows 26, 27, 31; §4.2, §6.3; adv-m3 engine #5, #12). */

function harness(failFirst = 0, code: 'storage.disk_full' | 'db.busy' = 'storage.disk_full') {
  const applied: { event: RunEventName; facts: TransitionFacts }[] = [];
  let failures = failFirst;
  const commits = new Set<() => void>();
  const transitions: RunTransitions = {
    apply(runId, event, _principal, facts = {}) {
      if (failures > 0) {
        failures -= 1;
        throw new KodaError(code);
      }
      applied.push({ event, facts });
      return { runId, from: 'running', to: 'held', row: '31' };
    },
  };
  const f = createFailures({
    transitions,
    commits: {
      onCommit(listener) {
        commits.add(listener);
        return () => commits.delete(listener);
      },
    },
    resetAt: () => 42,
  });
  return { f, applied, commit: () => commits.forEach((l) => l()) };
}

const finish = () => undefined;

describe('run failures (failure.ts)', () => {
  it('row 27: a rate limit stores the hint, else L04`s reset', () => {
    const h = harness();
    h.f.record('run_1', new KodaError('provider.rate_limited'), 7, finish);
    h.f.record('run_1', new KodaError('provider.usage_limit'), null, finish);
    expect(h.applied).toEqual([
      { event: 'usage_limit', facts: { holdUntil: 7 } },
      { event: 'usage_limit', facts: { holdUntil: 42 } },
    ]);
  });

  it('row 31: vault, network and disk failures hold; anything else fails with its params', () => {
    const h = harness();
    h.f.record('run_1', new KodaError('vault.locked'), null, finish);
    h.f.record('run_1', new KodaError('provider.unreachable'), null, finish);
    h.f.record('run_1', new KodaError('limit.reached', { params: { limit: 'x' } }), null, finish);
    expect(h.applied).toEqual([
      { event: 'condition', facts: { holdReason: 'credentials' } },
      { event: 'condition', facts: { holdReason: 'offline' } },
      { event: 'error', facts: { errorCode: 'limit.reached', errorParams: { limit: 'x' } } },
    ]);
  });

  it('row 31, L24b §4.2: a run whose host is away is held offline, and one that nobody reaches too', () => {
    const h = harness();
    h.f.record('run_1', new KodaError('host.offline'), null, finish);
    h.f.record('run_1', new KodaError('host.unreachable'), null, finish);
    const offline = { event: 'condition', facts: { holdReason: 'offline' } };
    expect(h.applied).toEqual([offline, offline]);
  });

  it('#12: a disk-full write becomes held(storage); one that cannot be written waits for the next commit', () => {
    const once = harness(1);
    once.f.record('run_1', new KodaError('provider.auth_failed'), null, finish);
    expect(once.applied).toEqual([{ event: 'condition', facts: { holdReason: 'storage' } }]);
    const twice = harness(2);
    twice.f.record('run_2', new KodaError('provider.auth_failed'), null, finish);
    expect(twice.applied).toEqual([]);
    twice.commit();
    expect(twice.applied).toEqual([{ event: 'condition', facts: { holdReason: 'storage' } }]);
    twice.commit();
    expect(twice.applied).toHaveLength(1);
  });

  it('#12 / L06 §6.3: another write error fails the run with db.write_failed', () => {
    const h = harness(1, 'db.busy');
    h.f.record('run_1', new KodaError('provider.auth_failed'), null, finish);
    expect(h.applied).toEqual([{ event: 'error', facts: { errorCode: 'db.write_failed' } }]);
  });
});
