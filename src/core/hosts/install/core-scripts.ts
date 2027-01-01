import { unpacked, type PlacedFiles } from './place-scripts';
import { PROBE } from './probe-node';
import { q } from './shell';

/** A bundle of the Core has files and folders, and nothing that leads elsewhere (L24b §5.13). */
export const unpack = (files: PlacedFiles) => `${unpacked(files)}
[ -z "$(find "$dir" ! -type f ! -type d)" ] || { give_up; die link; }
[ -x "$dir/bin/node" ] && [ -x "$dir/bin/koda-core" ] && [ -f "$dir/app/core-cli.js" ] \\
  || { give_up; die incomplete; }
e=$("$dir/bin/node" -e ${q(PROBE)} "$(pwd -P)/$dir/app/core-cli.js" 2>&1 < /dev/null) \\
  || { give_up; why "$e" not_runnable; }
say ok
`;
