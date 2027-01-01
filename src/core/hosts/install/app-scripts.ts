import type { PinnedFile } from '@koda/contracts/host-builds';
import { q } from './shell';

/** `~/.koda/desk/Koda Desk.app` on a Mac (L23 §5.11, L24b §2.6). */
export const APP = 'Koda Desk.app';
export const APP_PROGRAM = 'Contents/MacOS/koda-desk';
/** The hash of the app beside it, for the Core of the host. */
export const APP_MARK = 'app.sha256';

export interface AppPlace {
  namespace: string;
  /** `app.tmp-<namespace>-<ulid>` */
  temporary: string;
  pin: PinnedFile;
}

/** The same bytes as `packApp` makes. A link, a pipe or a device is no part of an app. */
export const packedApp = `packed() (
  [ ! -h "$1" ] && cd "$1" 2> /dev/null || exit 1
  [ -z "$(find . ! -type f ! -type d 2> /dev/null | head -n 1)" ] || exit 1
  find . -type f | sed 's|^\\./||' | sort | while IFS= read -r file; do
    mode=644
    [ ! -x "$file" ] || mode=755
    printf '%s %s %s\\n' "$mode" "$(($(wc -c < "$file")))" "$file"
    cat < "$file"
  done
)
hash_of() { packed "$1" > "$2" && sha256 "$2"; rm -f "$2"; }
`;

const place = ({ namespace }: AppPlace) => `
root
folder n
folder n/${namespace}
folder desk
app=desk/${q(APP)}
sums=desk/sums.tmp-${namespace}-$$
`;

/** \`ready\` or \`absent\`, and \`~/.koda\` as the host calls it. */
export const inspectApp = (use: AppPlace) => `${packedApp}${place(use)}
rm -rf desk/app.tmp-${use.namespace}-* desk/old.tmp-${use.namespace}-* desk/sums.tmp-${use.namespace}-*
if [ -d "$app" ] && [ "$(hash_of "$app" "$sums")" = ${use.pin.sha256} ]; then
  printf '%s\\n' ${use.pin.sha256} > desk/${APP_MARK}
  say "ok ready $(pwd -P)"
else
  say "ok absent $(pwd -P)"
fi
`;

/** The folders for the upload. `folders` holds each one after the one that it is in. */
export const roomForApp = (use: AppPlace, folders: readonly string[]) => `${place(use)}
folder desk/${q(use.temporary)}
${folders.map((one) => `folder desk/${q(`${use.temporary}/${one}`)}`).join('\n')}
say ok
`;

/**
 * Puts the new app in the place of the one before. The permissions of the person hang on it, so
 * this runs only when the hash is another one. The program has to run before the old one goes.
 */
export const placeApp = (use: AppPlace) => `${packedApp}${place(use)}
new=desk/${q(use.temporary)}
[ "$(hash_of "$new" "$sums")" = ${use.pin.sha256} ] || { rm -rf "$new"; die mismatch; }
"$new/${APP_PROGRAM}" selftest < /dev/null > /dev/null 2>&1 || { rm -rf "$new"; say 'ok unusable'; exit 0; }
old=desk/old.tmp-${use.namespace}-$$
rm -f desk/${APP_MARK}
if [ -h "$app" ]; then rm -f "$app"
elif [ -e "$app" ]; then e=$(mv "$app" "$old" 2>&1) || why "$e" failed
fi
e=$(mv "$new" "$app" 2>&1) || why "$e" failed
printf '%s\\n' ${use.pin.sha256} > desk/${APP_MARK}
rm -rf "$old"
say 'ok ready'
`;
