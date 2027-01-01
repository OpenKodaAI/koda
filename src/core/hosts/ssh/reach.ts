import type { Clock } from '../../kernel';
import { KodaError } from '../../kernel';
import { detectPlatform } from '../probe';
import type { HostLink } from '../ports';
import type { AttemptRequest, Attempts } from './attempt';
import type { LinkBook } from './book';
import type { Carrier } from './carrier';
import type { Entry } from './entry';
import { asFailure, LinkFailure } from './failure';
import { createHostLink } from './link';
import { createChannelPool } from './pool';
import { countUse } from './usage';

/** One attempt from the first socket to a link that can work (L24b §4.1, R4635). */

export interface Reached {
  up: NonNullable<Entry['up']>;
  platform: HostLink['platform'];
  closed: Promise<void>;
}

const NO_DRIVER = ['host.unsupported_platform', 'host.windows_policy', 'host.not_found'];

/** A host that Koda has no driver for stays so until a person changes something. */
function decide(error: unknown): LinkFailure {
  if (error instanceof KodaError && NO_DRIVER.includes(error.code))
    return new LinkFailure('needs-user', error.code, { params: error.messageRef.params ?? {} });
  return asFailure(error);
}

export async function reach(
  entry: Entry,
  { book, attempts, clock }: { book: LinkBook; attempts: Attempts; clock: Clock },
  request: Pick<AttemptRequest, 'signal' | 'ask' | 'through'> & {
    /** Never asks anybody. */
    again: AttemptRequest['through'];
    /** The user's own `ssh` trusts the key, so Koda does too. */
    onRecord(key: { alg: string; sha256: string }): void;
    onUse(): void;
  },
): Promise<Reached> {
  const { signal, onUse } = request;
  let connection: Carrier | undefined;
  try {
    const host = book.record(entry.id);
    const plan = await attempts.plan(host);
    const first = await attempts.open(plan, {
      signal,
      ask: request.ask,
      through: request.through,
      onStage: (stage) => {
        if (stage === 'hostkey') book.step(entry, 'connected');
      },
      onKey(key) {
        entry.shown = key;
        if (key.check.record) request.onRecord({ alg: key.alg, sha256: key.sha256 });
        if (key.check.verdict === 'match') book.step(entry, 'key-matches');
      },
    });
    connection = first;
    const pool = createChannelPool({
      first,
      clock,
      more: () => attempts.again(plan, first.key, { signal, through: request.again }),
      onUse,
    });
    const { id: hostId, namespace } = host;
    const bare = createHostLink({ hostId, namespace, platform: 'posix', first, pool });
    const { platform } = await detectPlatform(bare, clock, signal);
    if (signal.aborted || !first.isOpen()) throw new KodaError('host.offline');
    const use = countUse({ ...bare, platform }, onUse);
    return {
      platform,
      closed: first.closed,
      up: { link: use.link, used: () => use.used() + pool.used(), end: pool.end },
    };
  } catch (error) {
    connection?.end();
    // Whoever ended the attempt has already put the entry in its state.
    throw signal.aborted ? new KodaError('host.offline') : decide(error);
  }
}
