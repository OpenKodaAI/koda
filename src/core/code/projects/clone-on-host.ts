import type { HostServices } from '@koda/contracts/rpc/connection-service';
import { KodaError } from '../../kernel';
import type { Area } from './areas';
import { clone, cloneName, remoteInfo } from './discovery';
import { identity } from './profiles';
import { enrol } from './registry';

type CloneOnHost = NonNullable<NonNullable<HostServices['code']>['cloneOnHost']>;

/** `code.cloneOnHost` (L24b §3.1): a new project of a host, from its address (L20 §5.1). */
export function cloneOnHost(of: (hostId: string) => Area): CloneOnHost {
  return async ({ hostId, url, dir, gitProfileId }, { principal, signal }) => {
    if (hostId === 'hst_local') throw new KodaError('host.not_found');
    const { d, c } = of(hostId);
    const place = d.place?.(hostId);
    if (!place) throw new KodaError('host.not_found');
    // All of this is known before the host hears of anything (AC 23).
    const name = cloneName(d, url);
    if (dir !== undefined && !/^(?:\/|[A-Za-z]:[\\/]|~(?:[\\/]|$))/.test(dir))
      throw new KodaError('code.path_denied');
    const forge = remoteInfo(d, url)?.forge ?? 'local';
    const profile = gitProfileId ? identity(d, gitProfileId, forge) : undefined;

    await place.ready(signal);
    const wanted = dir === undefined ? place.projectsPath : place.expand(dir);
    const root = await d.workspace.realpath(wanted);
    if (!d.allowed(root)) throw new KodaError('code.path_denied');
    await d.createParent(root, () => signal?.throwIfAborted());
    if ((await d.workspace.realpath(root)) !== root) throw new KodaError('code.path_denied');
    const accountId = profile?.accountId;
    const at = { url, root, name, ...(accountId ? { accountId } : {}) };
    const target = await clone(d, at, signal);
    return enrol(d, c, target, { principal, signal, profileId: gitProfileId ?? null });
  };
}
