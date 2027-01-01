import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostServer, npmCli, WHEEL_HASH } from './m10-host-mcp';

/**
 * The programs of a Windows host as shell scripts of this computer, for `test/fake-windows`. They get
 * each path in the words of Windows. None of them asks anybody for a package.
 */

/** Turns each `Z:\\…` among the arguments into the name that this computer has for it. */
const OWN = `export PATH=/usr/bin:/bin
for a; do
  shift
  case $a in [Zz]:*) a=$(printf '%s' "\${a#??}" | tr '\\\\' /) ;; esac
  set -- "$@" "$a"
done
`;

/** A Node that runs its script with the one of this computer. The answer to `--version` can be another. */
export const windowsNode = (version?: string) => `#!/bin/sh
${OWN}case $1 in
  --version) sleep 0.5${version === undefined ? '' : `; echo v${version}; exit 0`} ;;
  *npm-cli.js) sleep 0.5 ;;
esac
BY="$0" exec '${process.execPath}' "$@"
`;
/** The uv of `uvProgram`, with the folders that it uses on Windows. */
export const windowsUv = (home: string, version = '0.9.1') => `#!/bin/sh
${OWN}sleep 0.5
[ "$1" = --version ] && { echo 'uv ${version} (abc 2026-01-01)'; exit 0; }
printf '%s\\n' "uv $* BY=$0 HOME=$HOME PROFILE=$USERPROFILE" >> '${home}/install-log'
case "$1 $2" in
  'pip compile') printf 'example==1.2.0 --hash=${WHEEL_HASH}\\n' > requirements.txt ;;
  'venv .venv') mkdir -p .venv/Scripts ;;
  'pip install')
    printf '#!/bin/sh\\nexec ${process.execPath} ${home}/server.mjs "$@"\\n' > .venv/Scripts/example.exe
    chmod 700 .venv/Scripts/example.exe ;;
esac
`;

/** `node` with npm, `uv` and `docker` in `bin`. The server writes its log in `home`. */
export function windowsInstallers(home: string, bin = join(home, '..', 'bin')): void {
  const server = hostServer(home, join(home, 'mcp-log'));
  const put = (name: string, text: string) => writeFileSync(join(bin, name), text, { mode: 0o755 });
  const npm = join(bin, 'node_modules/npm/bin');
  mkdirSync(npm, { recursive: true });
  writeFileSync(join(npm, 'npm-cli.js'), npmCli(home));
  put('node.exe', windowsNode());
  put('uv.exe', windowsUv(home));
  put(
    'docker.exe',
    `#!/bin/sh
${OWN}case "$1" in
  version) sleep 0.5; cat '${home}/docker-is' 2>/dev/null || echo linux; exit ;;
esac
printf '%s\\n' "docker $*" >> '${home}/install-log'
case "$1" in
  pull) sleep 0.5; echo layers ;;
  image) sleep 0.5; echo 'example@sha256:${'a'.repeat(64)}' ;;
  run) exec '${process.execPath}' '${server}' "$@" ;;
esac
`,
  );
}
