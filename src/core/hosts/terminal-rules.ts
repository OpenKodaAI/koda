/**
 * What a terminal does to its input: it shows it, cuts it into lines, reads a carriage return as
 * the end of one, and takes some bytes for keys. None of it may happen to the script that is the
 * first input of a terminal on a host (L24b §5.6, R5315).
 */
const RULES = ['echo', 'icanon', 'icrnl', 'isig', 'iexten', 'ixon'] as const;

/** The arguments of `stty` that end the rules, and those that bring them back. */
export const NO_RULES = RULES.map((rule) => `-${rule}`).join(' ');
export const ALL_RULES = RULES.join(' ');

/** The same for the request of a terminal, so that they hold before its first byte is there. */
export const RAW_MODES: Readonly<Record<string, 0>> = Object.fromEntries(
  RULES.map((rule) => [rule.toUpperCase(), 0]),
);
