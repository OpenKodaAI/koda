import type { HostSteps } from './ports';

/** What a POSIX host does for its MCP servers, in fixed texts of `sh` (L15 §5.15). */

/** Runs one with these arguments. Gives what it said, or rejects with `mcp.install_failed`. */
export type RunScript = (
  text: string,
  args: readonly string[],
  options: { signal?: AbortSignal | undefined; timeoutMs?: number },
) => Promise<string>;

const WHERE = `for name in "$@"; do
  p=$(command -v -- "$name" 2> /dev/null) || continue
  case $p in /*) printf '%s\\n' "$p"; exit 0 ;; esac
done
`;
const OWN = `umask 077
for d in "$@"; do mkdir -p -- "$d" && [ ! -h "$d" ] && [ -O "$d" ] && chmod 700 "$d" || exit 1; done
`;
/** The engine says something for each layer. Only the last command has an answer for Koda. */
const ENGINE = `[ "$2" != pull ] || exec "$@" > /dev/null 2>&1
exec "$@" 2> /dev/null
`;
/** A name on the `PATH` or a full path, and the kind: its npm too, and what each says it is. */
const FIND = `real() { readlink -f -- "$1" 2> /dev/null || printf '%s\\n' "$1"; }
p=$(command -v -- "$1" 2> /dev/null) || exit 0
case $p in /*) ;; *) exit 0 ;; esac
p=$(real "$p")
printf '%s\\n' "$p" "$("$p" --version 2> /dev/null < /dev/null | head -n 1)"
[ "$2" = node ] || exit 0
n=\${p%/*}/../lib/node_modules/npm/bin/npm-cli.js
[ -f "$n" ] || n=$(command -v npm 2> /dev/null) || exit 0
n=$(real "$n")
printf '%s\\n' "$n" "$("$p" "$n" --version 2> /dev/null < /dev/null | head -n 1)"
`;
/** What is left of older installations of this server goes away with the first new one. */
const MAKE = `umask 077
mkdir -p -- "\${1%/*}" && [ ! -h "\${1%/*}" ] && [ -O "\${1%/*}" ] || exit 1
[ -z "$2" ] || for old in "$3"/*/"$2"-* "$3"/*/*/"$2"-*; do [ ! -d "$old" ] || rm -rf -- "$old"; done
mkdir -- "$1"
`;
/** An installer sees nothing of the user but the way to the network. */
const RUN = `umask 077
cd -- "$1" || exit 1
home=$1 python=$2 cache=$3
shift 3
exec /usr/bin/env -i HOME="$home" TMPDIR="$home" PATH="\${1%/*}:/usr/local/bin:/usr/bin:/bin" \\
  UV_PYTHON_INSTALL_DIR="$python" UV_CACHE_DIR="$cache" \\
  \${HTTPS_PROXY:+HTTPS_PROXY="$HTTPS_PROXY"} \${https_proxy:+https_proxy="$https_proxy"} \\
  \${NO_PROXY:+NO_PROXY="$NO_PROXY"} \${no_proxy:+no_proxy="$no_proxy"} \\
  "$@" > /dev/null 2>&1
`;
/** Every file, mode and link of an installation in one number, as on this computer. */
const LOOK = `cd -- "$1" || exit 1
if command -v sha256sum > /dev/null 2>&1; then sum() { sha256sum "$@"; }; run=sha256sum
else sum() { shasum -a 256 "$@"; }; run='shasum -a 256'; fi
export LC_ALL=C
{
  find . -type f -exec $run {} + | sort
  find . ! -type d -exec ls -ld {} + | sort
  find . -type d | sort
} | sum
`;
const REMOVE = `rm -rf -- "$1"
`;

const LOOK_MS = 15_000;
const INSTALL_MS = 120_000;

export function posixSteps(script: RunScript): HostSteps {
  return {
    async where(name, signal) {
      const said = await script(WHERE, [name], { signal, timeoutMs: LOOK_MS });
      const [found] = said.split('\n');
      return found ? { command: found, before: [] } : null;
    },
    async engine(signal) {
      const said = await script(WHERE, ['docker', 'podman'], { signal, timeoutMs: LOOK_MS });
      return said.split('\n')[0] || null;
    },
    async image(engine, words, signal) {
      const use = { signal, timeoutMs: INSTALL_MS };
      return (await script(ENGINE, [engine, ...words], use)).trim();
    },
    async own(folders, signal) {
      await script(OWN, folders, { signal });
    },
    async runtime(where, kind, signal) {
      const said = await script(FIND, [where, kind], { signal, timeoutMs: LOOK_MS });
      const [command = '', says = '', npm = '', npmSays = ''] = said.split('\n');
      return command.startsWith('/') ? { command, says, npm, npmSays } : null;
    },
    async make(path, old, signal) {
      await script(MAKE, [path, old?.id ?? '', old?.below ?? ''], { signal });
    },
    async install(folder, { command, args, python, cache }, signal) {
      const use = { signal, timeoutMs: INSTALL_MS };
      await script(RUN, [folder, python, cache, command, ...args], use);
    },
    look: (path) => script(LOOK, [path], { timeoutMs: INSTALL_MS }),
    async remove(path, signal) {
      await script(REMOVE, [path], { signal });
    },
  };
}
