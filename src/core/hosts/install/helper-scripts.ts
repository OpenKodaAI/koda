import type { PinnedFile } from '@koda/contracts/host-builds';
import { q } from './shell';

/** A helper program in `bin/<sha256>/` of a POSIX host (L24b §2.6, L29 §5.2). */
export interface HelperFiles {
  /** `koda-hook` */
  file: string;
  /** `koda-hook.tmp-<namespace>-<ulid>` */
  temporary: string;
  namespace: string;
  pin: PinnedFile;
}

const right = ({ pin }: HelperFiles) => `
right() {
  [ ! -h "$1" ] && [ -f "$1" ] && [ "$(wc -c < "$1")" -eq ${pin.size} ] && [ "$(sha256 "$1")" = ${pin.sha256} ]
}
usable() { "$1" selftest < /dev/null > /dev/null 2>&1; }
`;

const place = ({ pin, file, namespace }: HelperFiles) => `
root
folder n
folder n/${namespace}
folder bin
folder bin/${pin.sha256}
to=bin/${pin.sha256}/${file}
`;

/** \`ready\`, or \`absent\` when it must come over. One that is there and cannot run is \`unusable\`. */
export const inspectHelper = (files: HelperFiles) => `
${place(files)}${right(files)}
rm -f "$to".tmp-${files.namespace}-*
if right "$to"; then
  if usable "$to"; then say "ok ready $(pwd -P)"; else say "ok unusable $(pwd -P)"; fi
  exit 0
fi
say "ok absent $(pwd -P)"
`;

export const placeHelper = (files: HelperFiles) => `
${place(files)}${right(files)}
new=bin/${files.pin.sha256}/${q(files.temporary)}
right "$new" || { rm -f "$new"; die mismatch; }
chmod 700 "$new"
[ ! -d "$to" ] || die incomplete
e=$(mv -f "$new" "$to" 2>&1) || why "$e" failed
usable "$to" || { say "ok unusable"; exit 0; }
say 'ok ready'
`;
