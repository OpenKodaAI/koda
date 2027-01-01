import { KodaError, type KodaErrorCode } from '@koda/contracts/errors';
import type { HostJobProgress } from '@koda/contracts/entities/hosts';
import type { HostCoreState } from '@koda/contracts/views/hosts';
import { Journal } from '../connections/stream';
import { MOCK_CORE_VERSION } from '../handlers/system';
import type { MockHandler, MockHandlers } from '../handlers/types';
import { fail, optionalKey, result, str } from '../kernel';
import { PORTABLE_ACK_VERSION } from '../../limits';
import type { InputOf } from '../../procedures';
import { need, wait } from './link';
import { peerOf } from './way';
import type { MockHost, MockHosts } from './state';

/** The Koda on a host: installed, updated and watched (L24b §4.3, §5.13, §5.22). */

/** What a host with another Node hears. */
const NODE = { params: { node: '24', reason: 'node' } };

const STEPS = [
  ['inspect', null],
  ['download', 0],
  ['download', 50],
  ['verify', null],
  ['upload', 60],
  ['unpack', null],
] as const;

/** A Koda there answers for the conversations of its host. */
export const answers = ({ link, core }: MockHost): boolean =>
  link.state === 'online' && (core.state === 'installed' || core.state === 'update_pending');

/** A host without a build of its own takes the `portable` one after a yes, on its own Node (§5.29). */
function refusal(host: MockHost, accepted: boolean): KodaErrorCode | undefined {
  const { portable } = host.capabilities ?? {};
  if (!portable) return undefined;
  if (host.core.version === undefined && !accepted) return 'host.portable_ack_required';
  return portable.node ? undefined : 'host.unsupported_platform';
}

/** Brings this version, waits until nothing works there, and starts it. */
async function put(
  hosts: MockHosts,
  host: MockHost,
  job: Journal<HostJobProgress>,
  accepted: boolean,
): Promise<void> {
  const enter = (state: HostCoreState, version?: string) => {
    host.core = { ...(version ? { version } : {}), state };
    if (state === 'installed') host.corePlace = peerOf(host).key.sha256;
    hosts.changed(host.id);
  };
  const before = host.core.version;
  let last: { step: string; pct: number | null } = { step: 'connect', pct: null };
  const step = async (name: string, pct: number | null) => {
    if (host.link.state !== 'online') throw new KodaError('host.offline');
    last = { step: name, pct };
    job.append({ ...last, done: false });
    await wait(hosts);
  };
  if (!before) enter('installing');
  try {
    await step('connect', null);
    const refused = refusal(host, accepted);
    if (refused) throw new KodaError(refused, NODE);
    for (const [name, pct] of STEPS) await step(name, pct);
    if (before && host.runs > 0) enter('update_pending', before);
    while (host.runs > 0) await step('waiting', null);
    enter('installing', before);
    for (const name of before ? ['stop', 'place', 'start'] : ['place', 'start'])
      await step(name, null);
    enter('installed', MOCK_CORE_VERSION);
    job.append({ step: 'start', pct: 100, done: true });
  } catch (error) {
    const { code, messageRef } =
      error instanceof KodaError ? error : new KodaError('core.internal');
    enter(before ? 'installed' : code === 'host.offline' ? 'none' : 'install_failed', before);
    if (code !== 'host.offline') host.core.error = code;
    const params = code === 'host.unsupported_platform' ? messageRef.params : undefined;
    job.append({ ...last, done: true, error: { code, ...(params ? { params } : {}) } });
  } finally {
    job.finish();
    hosts.jobs.delete(host.id);
  }
}

/** One job for a host. Who asks again watches the one that works. */
function start(hosts: MockHosts, host: MockHost, accepted = false): string {
  const running = hosts.jobs.get(host.id);
  if (running) return running;
  const jobId = hosts.kernel.newId('job');
  const job = new Journal<HostJobProgress>();
  hosts.jobs.set(host.id, jobId);
  hosts.jobLogs.set(jobId, job);
  void put(hosts, host, job, accepted);
  return jobId;
}

/** A message waits for a Koda that is not there yet, so it comes by itself. */
export function wantCore(hosts: MockHosts, host: MockHost): void {
  if (host.core.state === 'none' && host.link.state === 'online') start(hosts, host);
}

const command = (
  path: 'hosts.installCore' | 'hosts.updateCore',
  check: (host: MockHost, input: object) => void,
  accepts: (input: object) => boolean = () => false,
) =>
  ((input, ctx) =>
    ctx.kernel.once(optionalKey(input), path, async () => {
      const host = ctx.state.hosts.get(str(input, 'id'));
      if (host.mode !== 'remote-core') fail('host.mode_unavailable', host.id);
      await need(ctx, host);
      check(host, input);
      return result({ jobId: start(ctx.state.hosts, host, accepts(input)) }, ctx.kernel.head);
    })) satisfies MockHandler;

const accepted = (input: object) =>
  (input as InputOf<'hosts.installCore'>).portableAckVersion === PORTABLE_ACK_VERSION;

export const coreHandlers: MockHandlers = {
  'hosts.installCore': command(
    'hosts.installCore',
    (host, input) => {
      if (refusal(host, accepted(input)) === 'host.portable_ack_required')
        fail('host.portable_ack_required', host.id);
      if (host.runs > 0 && host.core.version) fail('host.busy', host.id);
    },
    accepted,
  ),
  'hosts.updateCore': command('hosts.updateCore', (host, input) => {
    const { whenIdle, stopRuns } = input as InputOf<'hosts.updateCore'>;
    if (host.core.state === 'newer_on_host') fail('host.core_newer', host.id);
    if (stopRuns) host.runs = 0;
    else if (!whenIdle && host.runs > 0) fail('host.busy', host.id);
  }),
  'hosts.job': (input, ctx) => {
    const job = ctx.state.hosts.jobLogs.get(str(input, 'jobId')) ?? fail('rpc.not_found');
    return job.read(ctx, typeof input.streamId === 'string' ? input.streamId : undefined);
  },
};
