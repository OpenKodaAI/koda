import { q } from '../install/shell';
import { whole } from '../posix/job-scripts';
import { speak, words } from '../posix/preamble';
import { GIT_SCRIPT } from './git-script';
import { WAYS_SCRIPT } from './ways-script';

/**
 * Where denied paths lead according to the commands that are still there (R5440). This computer looks
 * at the links itself, and one of those commands can have a link away at that moment. A line is
 * `led`, the number of the path in the question, and a place. Without a note there is no line.
 */
export const leadsOf = (run: string, paths: readonly string[], mark: string) =>
  whole(`${speak(mark)}umask 077
${GIT_SCRIPT}${WAYS_SCRIPT}
k_box=${q(run)}/prc_look.$$.d
mkdir "$k_box" && : > "$k_box/w" || fail run
trap 'rm -rf "$k_box"' EXIT
told > "$k_box/any"
if [ -s "$k_box/any" ]; then
  k_no=0
  for k_path in ${words(paths)}; do
    printf '%s\\n' "$k_path" > "$k_box/d"
    ways || fail ways
    sed -n "s/^E /$k_mark led $k_no /p" "$k_box/way"
    k_no=$((k_no + 1))
  done
fi
printf '%s done\\n' "$k_mark"`);
