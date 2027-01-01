import { unpacked, type PlacedFiles } from './place-scripts';
import type { RuntimePin } from './ports';
import { q } from './shell';

/** The runtimes that Koda brings to a POSIX host for MCP servers (L24b §5.34). */

type RuntimeKind = RuntimePin['kind'];

/** The program of a runtime below its folder. On Windows it is at its top. */
export const programOfRuntime = (kind: RuntimeKind, windows = false) =>
  windows ? `${kind}.exe` : kind === 'node' ? 'bin/node' : 'uv';

/**
 * The archives of the vendors have one folder on top, and Node has links to `npm` and `npx`. Koda
 * calls the npm of that Node by its own path, so no link is kept. The program has to say its
 * version, which also shows a wrong libc.
 */
export const unpackRuntime = (kind: RuntimeKind, version: string) => (files: PlacedFiles) => `
${unpacked(files)}
find "$dir" -type l -exec rm -f {} +
[ -z "$(find "$dir" ! -type f ! -type d)" ] || { give_up; die link; }
set -- "$dir"/*
[ $# -eq 1 ] && [ -d "$1" ] || { give_up; die incomplete; }
e=$(mv "$1" "$dir.top" 2>&1 && rm -rf "$dir" && mv "$dir.top" "$dir" 2>&1) \\
  || { give_up; rm -rf "$dir.top"; why "$e" failed; }
chmod -R go-rwx "$dir"
[ -x "$dir/${programOfRuntime(kind)}" ] ${kind === 'node' ? '&& [ -f "$dir/lib/node_modules/npm/bin/npm-cli.js" ] ' : ''}\\
  || { give_up; die incomplete; }
e=$("$dir/${programOfRuntime(kind)}" --version 2>&1 < /dev/null) || { give_up; why "$e" not_runnable; }
case $e in ${kind === 'node' ? `v${version}` : `'uv ${version}' | 'uv ${version} '*`}) ;; *) give_up; die not_runnable ;; esac
say ok
`;

/** One that another desktop places right now is less than a day old. The answer goes on after `ok`. */
const PRUNE = `
folder runtime
gone=
for dir in runtime/*; do
  name=\${dir#runtime/}
  case $name in *.tmp-* | *.old-* | *[!0-9A-Za-z.-]*) continue ;; node-[0-9]* | uv-[0-9]*) ;; *) continue ;; esac
  [ ! -h "$dir" ] && [ -d "$dir" ] || continue
  [ ! -e "$dir/.complete" ] || [ -n "$(find "$dir/.complete" -prune -mtime +0)" ] || continue
  used=
  for file in n/*/runtimes; do
    [ -f "$file" ] && [ ! -h "$file" ] && grep -qxF -e "$name" "$file" && used=1
  done
  [ -z "$used" ] || continue
  rm -rf "$dir" && gone="$gone $name"
done
say "ok$gone"
`;

/** Runtimes that no namespace names go away once they are a day old, as versions of the Core do. */
export const pruneRuntimes = `
root
folder n
[ -e runtime ] || { say ok; exit 0; }
${PRUNE}`;

/** This namespace uses these runtimes and no others. The file is its claim on them (L24b §2.6). */
export const claimRuntimes = (namespace: string, names: readonly string[], temporary: string) => `
root
folder n
folder n/${namespace}
file=n/${namespace}/runtimes
[ ! -h "$file" ] || die link
e=$( (printf '%s\\n' ${names.map(q).join(' ')} > ${q(`n/${namespace}/${temporary}`)}) 2>&1) || why "$e" failed
e=$(mv -f ${q(`n/${namespace}/${temporary}`)} "$file" 2>&1) || why "$e" failed
${PRUNE}`;
