import { type ServiceCall, MAIN_TO_CORE_CALLS } from '@koda/contracts/host-bridge';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { createSecurityEmitter, type SecretRedactor } from '../../secrets';
import { KodaError } from '../../kernel';
import type { Media } from '../../media';
import type { MediaFacade } from '../routes/media';
import type { Kernel } from './types';

export function mediaFacade(
  k: Pick<Kernel, 'feed' | 'events'>,
  media: Media,
  redactor: SecretRedactor,
): MediaFacade {
  const audit = createSecurityEmitter({ events: k.events, redactor });
  const publish =
    (principal: Principal, name: 'media.host_added' | 'media.host_removed') =>
    (tx: WriteTx, host: string, changed: boolean) => {
      if (!changed) return k.feed.head();
      audit.emit(tx, name, principal, { host });
      return k.feed.append(tx, [{ topic: 'vault', entityId: 'media.allowlist', op: 'invalidate' }]);
    };
  return {
    blockedRedirect: (input) => media.blockedRedirect(input),
    allowOnce: (input) => ({ value: media.allowOnce(input), changeSeq: k.feed.head() }),
    listHosts: () => media.listHosts(),
    addHost: (input, principal) => media.addHost(input, publish(principal, 'media.host_added')),
    removeHost: (input, principal) =>
      media.removeHost(input, publish(principal, 'media.host_removed')),
  };
}

/** Main → Core `media.fetchImage` (`koda-img`): params parsed at the boundary, bytes as base64. */
export async function mediaHostCall(
  media: Media,
  method: ServiceCall,
  params: unknown,
): Promise<unknown> {
  if (method !== 'media.fetchImage') throw new KodaError('rpc.not_found');
  const parsed = MAIN_TO_CORE_CALLS[method].params.safeParse(params);
  if (!parsed.success) throw new KodaError('rpc.invalid_input', { detail: method });
  const image = await media.fetchImage(parsed.data);
  return image.status === 'ok'
    ? {
        status: 'ok',
        contentType: image.contentType,
        data: Buffer.from(image.data).toString('base64'),
      }
    : image;
}
