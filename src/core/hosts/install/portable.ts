import { KodaError } from '../../kernel';
import { unpacked, type PlacedFiles } from './place-scripts';
import { PROBE } from './probe-node';
import { q } from './shell';

/**
 * The bundle for a POSIX host that Koda has no build for (L24b §5.29, L29 §5.6). It runs on the Node
 * of the host, and its terminals on the program `script` there. Both are looked for where the login
 * shell of the user looks, because the start does so too.
 */

/** The major that this version pins for its other bundles. */
export const NODE_MAJOR = '24';
/** The same question as the start of the bundle asks (`scripts/host-bundle/portable.ts`). */
export const NODE_FITS =
  'process.exit(process.versions.node.startsWith("24.") && "serialize" in require("node:sqlite").DatabaseSync.prototype ? 0 : 1)';

/** `$node` is a full path from here on. A Node behind a shim needs the path of its user as well. */
const ownNode = (path: string | null) => `
own() { (${path === null ? '' : ` PATH=${q(path)}; export PATH;`} "$@" ) < /dev/null; }
node=$(own command -v node 2> /dev/null)
case $node in /*) ;; *) die node ;; esac
`;

/** What has to be there before anything is downloaded. */
export const inspectOwn = (path: string | null) => `
root
${ownNode(path)}
own "$node" --no-warnings -e ${q(NODE_FITS)} > /dev/null 2>&1 || die node
case $(own command -v script 2> /dev/null) in /*) ;; *) die no_script ;; esac
say ok
`;

export const unpackPortable = (path: string | null) => (files: PlacedFiles) => `${unpacked(files)}
[ -z "$(find "$dir" ! -type f ! -type d)" ] || { give_up; die link; }
[ -x "$dir/bin/koda-core" ] && [ -f "$dir/app/core-cli.js" ] || { give_up; die incomplete; }
${ownNode(path)}
e=$(own "$node" --no-warnings -e ${q(PROBE)} "$(pwd -P)/$dir/app/core-cli.js" 2>&1) \\
  || { give_up; why "$e" not_runnable; }
say ok
`;

/**
 * Whether the Koda that this namespace has there runs on the Node of the host already. A machine
 * that was set up again, and a home folder that moved to one, have not: then nobody was asked yet.
 */
export const isPortable = (namespace: string) => `
root
file=n/${namespace}/core-version
now=
[ -f "$file" ] && [ ! -h "$file" ] && read -r now rest < "$file"
case $now in '' | *[!0-9A-Za-z.-]*) say 'ok no'; exit 0 ;; esac
if [ -f "core/$now/app/core-cli.js" ] && [ ! -e "core/$now/bin/node" ]; then say 'ok yes'
else say 'ok no'
fi
`;

/** The person installs it there: Koda brings no Node to a system that it has none for. */
export const nodeMissing = () =>
  new KodaError('host.unsupported_platform', { params: { node: NODE_MAJOR, reason: 'node' } });
