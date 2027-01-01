/**
 * An argument of a batch file, and its text on the line of `cmd.exe` (L24b §5.30). Both tiers of a
 * Windows host write the same.
 */
export const BATCH_LINES: readonly (readonly [string, string])[] = [
  ['a & b', '"a & b"'],
  ['!x!', '"!x!"'],
  ['^', '"^"'],
  ['a|b', '"a|b"'],
  ['', '""'],
  ['(x)', '"(x)"'],
  ['%PATH%', '"%%cd:~,%PATH%%cd:~,%"'],
  ['a" & calc & "', '"a"" & calc & """'],
  ['a\\"b', '"a\\\\""b"'],
  ['end\\', '"end\\\\"'],
];
