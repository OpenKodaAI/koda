import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A `koda-disclaim` for a computer that is no Mac: it becomes the other program like the real one
 * (`helpers/disclaim`) and notes what it started.
 */
export function fakeDisclaim(dir: string) {
  const program = join(dir, 'koda-disclaim');
  const log = join(dir, 'koda-disclaim.log');
  const script = `#!/bin/sh
if [ -n "\${KODA_DISCLAIM_RUN-}" ]; then
  set -- "$KODA_DISCLAIM_RUN" "$@"
  unset KODA_DISCLAIM_RUN
fi
printf '%s\\n' "$*" >> '${log}'
exec "$@"
`;
  writeFileSync(program, script, { mode: 0o755 });
  return {
    program,
    /** A line for each child: the program and its arguments. */
    started: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
  };
}
