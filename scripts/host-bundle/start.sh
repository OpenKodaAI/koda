#!/bin/sh
# Unpacks a Core bundle into a new folder and starts it with everything native that it brings:
# start.sh <archive> <target>. It runs on the host itself, so it asks for nothing but a POSIX shell.
# `portable` brings no Node: `KODA_NODE` or the `node` of the host is the one it runs on.
set -eu
archive=$1 target=$2
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/core"
unpack() {
  if command -v unzip >/dev/null; then
    unzip -q "$1" -d "$2"
  else
    # Git for Windows on ARM brings no `unzip`. The `tar` of Windows reads a zip, that of Git does not.
    "$(cygpath -S)/tar.exe" -xf "$(cygpath -w "$1")" -C "$(cygpath -w "$2")"
  fi
}
case $target in
  win32-*) unpack "$archive" "$work/core" ;;
  *) tar -xzf "$archive" -C "$work/core" ;;
esac
cd "$work/core"
case $target in
  portable)
    found=$(find . -name '*.node' -o -name '*.so' -o -name '*.so.*' -o -name '*.dylib' -o -name '*.dll')
    [ -z "$found" ] || { echo "not portable: $found" >&2; exit 1; }
    [ ! -e bin/node ]
    node=${KODA_NODE:-node}
    ;;
  win32-*) node=bin/node.exe ;;
  *) node=bin/node ;;
esac
core() {
  case $target in
    win32-*) "$node" app/core-cli.js "$@" ;;
    *) bin/koda-core "$@" ;;
  esac
}
core version
core info --data-dir "$work/data" 2>"$work/log" || { cat "$work/log" >&2; exit 1; }
# Nobody publishes vectors for Windows on ARM (R5283), and `portable` has none by its nature.
case $target in portable | win32-arm64) vectors= ;; *) vectors=1 ;; esac
KODA_VECTORS=$vectors "$node" -e "
  const Database = require('./app/node_modules/better-sqlite3');
  const pty = require('./app/node_modules/node-pty');
  const db = new Database(':memory:');
  db.prepare('select 1').get();
  if (process.env.KODA_VECTORS) {
    db.loadExtension(require('./app/node_modules/sqlite-vec').getLoadablePath());
    if (db.prepare('select vec_version()').pluck().get() !== 'v0.1.9') throw new Error('no vectors');
  }
  const windows = process.platform === 'win32';
  const [shell, args] = windows ? ['cmd.exe', ['/c', 'exit 7']] : ['/bin/sh', ['-c', 'exit 7']];
  pty.spawn(shell, args, {}).onExit(({ exitCode }) => process.exit(exitCode === 7 ? 0 : 1));
"
echo "the bundle for $target starts"
