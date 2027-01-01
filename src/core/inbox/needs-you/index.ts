import type { InboxConsumerDeps, InboxConsumers } from '../producers/ports';
import { createInboxConsumers } from '../producers/consumers';
import { createNeedsYouQueries } from './queries';
import type { NeedsYouFacade } from './ports';

export type NeedsYouService = NeedsYouFacade & InboxConsumers;

/**
 * The needs-you projection of M3 (L25 §2.4, §5.13, R106): the `run:` and `apr:` rows, kept by the
 * `needs-you` consumer, with `needsYou.list` and `needsYou.count`, plus the inbox producers that
 * feed the items those rows stand for (`inbox` consumer).
 */
export function createNeedsYou(deps: InboxConsumerDeps): NeedsYouService {
  return { ...createNeedsYouQueries(deps.db), ...createInboxConsumers(deps) };
}

export type { NeedsYouFacade } from './ports';
