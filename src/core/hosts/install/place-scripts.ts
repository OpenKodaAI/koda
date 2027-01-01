import type { PinnedFile } from '@koda/contracts/host-builds';
import { q } from './shell';

/**
 * How an archive of a release becomes a folder that desktops share on a POSIX host (L24b §2.6,
 * §5.13, §5.34). Every step starts in `~/.koda` and can be the last one: what it leaves is either
 * unused or complete. A folder gets its name only when its mark is inside, so nothing is ever half
 * there under its own name.
 */
export interface PlacedFiles {
  /** The folder in `~/.koda` that has one folder for each version. */
  parent: 'core' | 'runtime';
  /** `<version>`, or `<kind>-<version>` for a runtime. */
  name: string;
  /** `<name>.tmp-<namespace>-<ulid>`: the folder while it is unpacked. */
  temporary: string;
  namespace: string;
  pin: Pick<PinnedFile, 'size' | 'sha256'>;
}

export const part = ({ parent, temporary }: PlacedFiles) => q(`${parent}/${temporary}.part`);
export const folder = ({ parent, temporary }: PlacedFiles) => q(`${parent}/${temporary}`);
const target = ({ parent, name }: PlacedFiles) => q(`${parent}/${name}`);

/** The rests of our own last try go at once, those of another desktop after a day. */
const tidy = ({ parent, namespace }: PlacedFiles) => `
rm -rf ${parent}/*.tmp-${namespace}-* ${parent}/*.old-${namespace}-*
find ${parent}/. ! -name . -prune \\( -name '*.tmp-*' -o -name '*.old-*' \\) -mtime +0 \\
  -exec rm -rf {} + 2> /dev/null
`;

/**
 * Makes the folders, with the one that is this namespace's claim, and says whether the version is
 * there. A home that runs no program is refused here, before anything is downloaded. A version that
 * is used again is touched, so that no other desktop takes it for an old one.
 */
export const inspect = (files: PlacedFiles) => `
root
folder ${files.parent}
folder n
folder n/${files.namespace}
${tidy(files)}
if complete ${target(files)} ${q(files.pin.sha256)}; then
  touch ${target(files)}/.complete 2> /dev/null
  say "ok ready $(pwd -P)"
  exit 0
fi
try=${folder(files)}.try
e=$( (printf '#!/bin/sh\\nexit 0\\n' > "$try") 2>&1) || why "$e" failed
chmod 700 "$try"
"$try" < /dev/null > /dev/null 2>&1 || { rm -f "$try"; die noexec; }
rm -f "$try"
command -v tar > /dev/null 2>&1 || die no_tar
command -v gzip > /dev/null 2>&1 || die no_gzip
[ "$(sha256 /dev/null)" = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 ] || die no_sha256
say "ok absent $(pwd -P)"
`;

export const download = (files: PlacedFiles, url: string) => `
root
command -v curl > /dev/null 2>&1 || die no_curl
curl -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 20 --speed-limit 1024 \\
  --speed-time 60 --max-filesize ${files.pin.size} -o ${part(files)} ${q(url)} \\
  < /dev/null > /dev/null 2>&1 || { rm -f ${part(files)}; die download; }
say ok
`;

export const verify = (files: PlacedFiles) => `
root
[ -f ${part(files)} ] && [ ! -h ${part(files)} ] || die missing
[ "$(wc -c < ${part(files)})" -eq ${files.pin.size} ] || { rm -f ${part(files)}; die mismatch; }
[ "$(sha256 ${part(files)})" = ${q(files.pin.sha256)} ] || { rm -f ${part(files)}; die mismatch; }
say ok
`;

/** The start of an unpack script: the files are in `$dir`, and `give_up` takes them away. */
export const unpacked = (files: PlacedFiles) => `
root
dir=${folder(files)}
give_up() { rm -rf "$dir" ${part(files)}; }
e=$(mkdir "$dir" 2>&1) || why "$e" failed
e=$(gzip -dc < ${part(files)} | tar -xof - -C "$dir" 2>&1) || { give_up; why "$e" failed; }
rm -f ${part(files)}
`;

/**
 * Gives the folder its name. `mv` puts it inside a folder that another desktop placed in the
 * meantime: then ours is thrown away and theirs is used, when its mark is right.
 */
export const place = (files: PlacedFiles) => `
root
dir=${folder(files)}
[ -d "$dir" ] || die missing
sync
e=$( (printf '%s\\n' ${q(files.pin.sha256)} > "$dir/.complete") 2>&1) || { rm -rf "$dir"; why "$e" failed; }
if ! complete ${target(files)} ${q(files.pin.sha256)}; then
  [ ! -e ${target(files)} ] && [ ! -h ${target(files)} ] \\
    || mv ${target(files)} ${q(`${files.parent}/${files.name}.old-${files.temporary.split('.tmp-')[1] ?? ''}`)} 2> /dev/null
  e=$(mv "$dir" ${target(files)} 2>&1) || why "$e" failed
fi
rm -rf "$dir" ${target(files)}/${q(files.temporary)}
complete ${target(files)} ${q(files.pin.sha256)} || die incomplete
${tidy(files)}
say ok
`;
