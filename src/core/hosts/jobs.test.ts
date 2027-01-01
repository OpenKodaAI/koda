import { describe, expect, it } from 'vitest';
import type { HostJobProgress } from '@koda/contracts/entities/hosts';
import { createTestIdGenerator, FakeClock, KodaError } from '../kernel';
import { createHostJobs, type OnStep } from './jobs';

/** What a person sees of an install (`hosts.job`, L24b §3.1). */

function rig() {
  const clock = new FakeClock(1_000_000);
  const jobs = createHostJobs({ clock, ids: createTestIdGenerator(clock) });
  const read = async (id: string, cursor?: number, signal?: AbortSignal) => {
    const items: HostJobProgress[] = [];
    for await (const frame of jobs.watch(id, cursor, signal))
      if (frame.type === 'items') items.push(...frame.items);
    return items;
  };
  return { jobs, read };
}
const steps = async (onStep: OnStep) => {
  onStep('download', 10);
  onStep('download', 10);
  onStep('download', 60);
  onStep('start', null);
};

describe('jobs on a host', () => {
  it('tells each step once and the end, also to who asks late', async () => {
    const { jobs, read } = rig();
    const job = jobs.begin('hst_a', 'core', steps);
    expect(jobs.running('hst_a', 'core')?.id).toBe(job.id);
    const all = [
      { step: 'connect', pct: null, done: false },
      { step: 'download', pct: 10, done: false },
      { step: 'download', pct: 60, done: false },
      { step: 'start', pct: null, done: false },
      { step: 'start', pct: 100, done: true },
    ];
    expect(await read(job.id)).toEqual(all);
    expect(await read(job.id)).toEqual(all);
    expect(await read(job.id, 3)).toEqual(all.slice(3));
    expect(jobs.running('hst_a', 'core')).toBeUndefined();
  });

  it('ends with the reason, and with nothing that is only for the log', async () => {
    const { jobs, read } = rig();
    const failing = jobs.begin('hst_a', 'core', async (onStep) => {
      onStep('verify', null);
      throw new KodaError('host.install_failed', {
        params: { step: 'verify', reason: 'digest' },
        detail: 'secret words',
      });
    });
    expect((await read(failing.id)).at(-1)).toEqual({
      ...{ step: 'verify', pct: null, done: true },
      error: { code: 'host.install_failed', params: { step: 'verify', reason: 'digest' } },
    });
    const odd = jobs.begin('hst_a', 'core', async () => {
      throw new Error('no such file /home/somebody');
    });
    expect((await read(odd.id)).at(-1)).toEqual({
      ...{ step: 'connect', pct: null, done: true, error: { code: 'core.internal' } },
    });
  });

  it('are one of a kind for each host, and end when Koda leaves it', async () => {
    const { jobs, read } = rig();
    const until = (_: OnStep, signal: AbortSignal) =>
      new Promise<void>((_done, reject) =>
        signal.addEventListener('abort', () => reject(new Error('stopped'))),
      );
    const core = jobs.begin('hst_a', 'core', until);
    const node = jobs.begin('hst_a', 'node', until);
    const other = jobs.begin('hst_b', 'core', until);
    expect(jobs.running('hst_a', 'node')?.id).toBe(node.id);
    await jobs.cancel('hst_a');
    for (const { id } of [core, node])
      expect((await read(id)).at(-1)).toMatchObject({ error: { code: 'rpc.cancelled' } });
    expect(jobs.running('hst_b', 'core')?.id).toBe(other.id);
    await jobs.cancel();
    expect(jobs.running('hst_b', 'core')).toBeUndefined();
  });

  it('knows no other job, and who stops reading stops nothing', async () => {
    const { jobs, read } = rig();
    expect(() => jobs.watch('job_unknown', undefined, undefined)).toThrow(
      expect.objectContaining({ code: 'rpc.not_found' }),
    );
    let end = () => undefined as void;
    const job = jobs.begin('hst_a', 'core', () => new Promise<void>((done) => (end = done)));
    const gone = new AbortController();
    const reading = read(job.id, undefined, gone.signal);
    gone.abort();
    await reading;
    expect(jobs.running('hst_a', 'core')?.id).toBe(job.id);
    end();
    expect((await read(job.id)).at(-1)).toMatchObject({ done: true });
  });
});
