import type { HostKeyCheck } from '@koda/contracts/views/hosts';
import type { HostRecord } from '../record';
import type { KnownKey } from '../ssh-config';
import { shownKey, type ShownKey } from './connection';

/** What was said of a key, and the key that said it. The interface shows both (R5561). */
export type KeyCheck = HostKeyCheck & {
  /** The user's own `ssh` trusts it already, and Koda has not noted that yet. */
  record?: true;
};
/** A key that a server showed, with what the rules said of it at that moment. */
export type CheckedKey = ShownKey & { check: KeyCheck };

/** The rules of L24b §5.3 for the key that a server shows. */
export function judgeKey(
  stored: HostRecord['hostKey'],
  known: readonly KnownKey[],
  shown: ShownKey,
): KeyCheck {
  const same = known.filter(({ blob }) => blob.equals(shown.blob));
  const revoked = same.find((key) => key.revoked);
  if (revoked) return { verdict: 'revoked', against: lineOf(revoked) };
  if (stored && stored.confirmedAt !== null) {
    const verdict = stored.sha256 === shown.sha256 ? 'match' : 'changed';
    return { verdict, against: { alg: stored.alg, sha256: stored.sha256, from: 'koda' } };
  }
  if (same[0]) return { verdict: 'match', against: lineOf(same[0]), record: true };
  // The user's `ssh` knows another key of this kind here, and would refuse this one too (R4636).
  const other = known.find((key) => !key.revoked && key.type === shown.alg);
  if (other) return { verdict: 'changed', against: lineOf(other) };
  if (!stored) return { verdict: 'unknown' };
  return {
    verdict: 'unknown',
    against: { alg: stored.alg, sha256: stored.sha256, from: 'import' },
  };
}

const lineOf = ({ type, blob, file, line }: KnownKey): NonNullable<KeyCheck['against']> => ({
  alg: type,
  sha256: shownKey(blob).sha256,
  from: 'known_hosts',
  ...(file === undefined ? {} : { file }),
  line,
});

/** The kinds of key that the server is asked for first. */
export const knownKinds = (stored: HostRecord['hostKey'], known: readonly KnownKey[]): string[] =>
  stored && stored.confirmedAt !== null
    ? [stored.alg]
    : known.filter(({ revoked }) => !revoked).map(({ type }) => type);
