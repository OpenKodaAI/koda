import type { HostJobProgress } from '@koda/contracts/entities/hosts';
import { KodaError } from '@koda/contracts/errors';
import { Journal } from '../connections/stream';
import type { MockHandlers } from '../handlers/types';
import { fail, optionalKey, result, str } from '../kernel';
import type { InputOf } from '../../procedures';
import { need, wait } from './link';
import type { MockHost, MockHosts } from './state';
import { offered } from './view';

/** Node and uv in the folder of Koda on a host (L24b §5.34). */

const STEPS = [
  ['connect', null],
  ['inspect', null],
  ['download', 0],
  ['download', 50],
  ['verify', null],
  ['unpack', null],
  ['place', null],
] as const;

type Offered = ReturnType<typeof offered>[number];

async function bring(
  hosts: MockHosts,
  host: MockHost,
  { kind, version }: Offered,
  job: Journal<HostJobProgress>,
): Promise<void> {
  let last: { step: string; pct: number | null } = { step: 'connect', pct: null };
  try {
    for (const [step, pct] of STEPS) {
      if (host.link.state !== 'online') throw new KodaError('host.offline');
      last = { step, pct };
      job.append({ ...last, done: false });
      await wait(hosts);
    }
    const others = host.managedRuntimes.filter((known) => known.kind !== kind);
    host.managedRuntimes = [...others, { kind, version, consentedAt: hosts.kernel.iso() }];
    job.append({ step: 'place', pct: 100, done: true });
  } catch (error) {
    const { code } = error instanceof KodaError ? error : { code: 'core.internal' as const };
    job.append({ ...last, done: true, error: { code } });
  } finally {
    job.finish();
    hosts.jobs.delete(`${host.id}/${kind}`);
    hosts.changed(host.id);
  }
}

export const runtimeHandlers: MockHandlers = {
  'hosts.installRuntime': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'hosts.installRuntime', async () => {
      const { hosts } = ctx.state;
      const host = hosts.requireTarget(str(input, 'id'));
      const { kind } = input as InputOf<'hosts.installRuntime'>;
      await need(ctx, host);
      const pin = offered(host).find((one) => one.kind === kind);
      if (!pin) return fail('host.unsupported_platform', host.id);
      const at = `${host.id}/${kind}`;
      let jobId = hosts.jobs.get(at);
      if (!jobId) {
        jobId = hosts.kernel.newId('job');
        const job = new Journal<HostJobProgress>();
        hosts.jobs.set(at, jobId);
        hosts.jobLogs.set(jobId, job);
        void bring(hosts, host, pin, job);
      }
      return result({ jobId }, ctx.kernel.head);
    }),
};
