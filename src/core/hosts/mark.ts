import { randomBytes } from 'node:crypto';

/**
 * The word at the start of what a script of Koda says between the output of a command. The command
 * must not be able to guess it (R5442). An id is no such word: a ULID made in the same millisecond is
 * the one before it plus one, and a command finds its own id in the names of its files.
 */
export const newMark = (random: (size: number) => Uint8Array = randomBytes): string =>
  `koda-${Buffer.from(random(16)).toString('hex')}`;
