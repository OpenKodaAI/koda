import { q } from '../shell';
import { labelOf, SIGN, unitOf, type BootPlan } from './plan';

/** Puts the boot service on a POSIX host and takes it away again (L24b §5.33.5). Never as root. */

/** A bus that SSH did not name is still at its usual place. */
const USER_BUS = `
[ -n "\${XDG_RUNTIME_DIR-}" ] || { XDG_RUNTIME_DIR=/run/user/$(id -u); export XDG_RUNTIME_DIR; }
user() { command -v systemctl > /dev/null 2>&1 && systemctl --user "$@" < /dev/null; }
# What is there is ours, or it is not touched.
ours() {
  [ ! -h "$1" ] || return 1
  [ -e "$1" ] || return 0
  [ -f "$1" ] && [ -O "$1" ] && grep -qF ${q(SIGN)} "$1" 2> /dev/null
}
`;

/** The new text takes its name in one step, so no service reads half of it. */
const put = ({ path, text }: { path: string; text: string }, mode: '600' | '700') => `
ours ${q(path)} || die not_ours
e=$( (printf '%s' ${q(text)} > ${q(`${path}.tmp`)} && chmod ${mode} ${q(`${path}.tmp`)} \\
  && mv -f ${q(`${path}.tmp`)} ${q(path)}) 2>&1) || why "$e" failed
`;

/**
 * It does not start a second Core: the one that runs keeps its data folder, and the service begins
 * with the next start of the host. \`linger\` in the folder of Koda remembers that it asked for that,
 * so the end of the last service takes back what Koda began and nothing else.
 */
export function installLinux(namespace: string, { files }: BootPlan): string {
  const [script, service] = files;
  if (!script || !service) throw new RangeError('boot plan');
  const name = unitOf(namespace);
  return `
root
ns=n/${namespace}
[ ! -h "$ns" ] && [ -d "$ns" ] || die missing
${USER_BUS}
user show-environment > /dev/null 2>&1 || die no_manager
ours ${q(service.path)} || die not_ours
e=$(mkdir -p ${q(service.path.slice(0, service.path.lastIndexOf('/')))} 2>&1) || why "$e" failed
${put(script, '700')}${put(service, '600')}
user daemon-reload > /dev/null 2>&1
user enable ${name} > /dev/null 2>&1 || die not_enabled
me=$(id -un)
lingers() { [ "$(loginctl show-user "$me" -p Linger 2> /dev/null)" = Linger=yes ]; }
if ! lingers; then
  loginctl enable-linger < /dev/null > /dev/null 2>&1
  lingers && : > linger
fi
if lingers; then say "ok boot $me"; else say "ok login $me"; fi
`;
}

export function installMac(namespace: string, { files }: BootPlan): string {
  const [script, agent] = files;
  if (!script || !agent) throw new RangeError('boot plan');
  const daemon = `/Library/LaunchDaemons/${agent.path.slice(agent.path.lastIndexOf('/') + 1)}`;
  return `
root
ns=n/${namespace}
[ ! -h "$ns" ] && [ -d "$ns" ] || die missing
${USER_BUS}
ours ${q(agent.path)} || die not_ours
e=$(mkdir -p ${q(agent.path.slice(0, agent.path.lastIndexOf('/')))} 2>&1) || why "$e" failed
${put(script, '700')}${put(agent, '600')}
me=$(id -un)
if [ -f ${q(daemon)} ]; then say "ok boot $me"; else say "ok login $me"; fi
`;
}

/**
 * Whatever this host is, and also when Koda never had a service there. What it cannot delete is a
 * failure: a service that stays would start a Core that nobody knows any more.
 */
export const removePosix = (namespace: string): string => {
  const name = unitOf(namespace);
  const label = labelOf(namespace);
  return `
root
ns=n/${namespace}
${USER_BUS}
unit=$HOME/.config/systemd/user/${name}
if [ -e "$unit" ] || [ -h "$unit" ]; then
  ours "$unit" || die not_ours
  user disable ${name} > /dev/null 2>&1
  rm -f "$unit" "$HOME/.config/systemd/user/default.target.wants/${name}" 2> /dev/null
  [ ! -e "$unit" ] || die denied
  user daemon-reload > /dev/null 2>&1
fi
if [ ! -h linger ] && [ -f linger ]; then
  # Another desktop may have a service here too, and its Core is to go on.
  others=
  for one in "$HOME"/.config/systemd/user/koda-core-*.service; do [ ! -f "$one" ] || others=1; done
  [ -n "$others" ] || { loginctl disable-linger < /dev/null > /dev/null 2>&1; rm -f linger; }
fi
agent=$HOME/Library/LaunchAgents/${label}.plist
if [ -e "$agent" ] || [ -h "$agent" ]; then
  ours "$agent" || die not_ours
  rm -f "$agent" 2> /dev/null
  [ ! -e "$agent" ] || die denied
fi
if [ ! -h "$ns" ] && [ -e "$ns/boot" ]; then
  rm -f "$ns/boot" 2> /dev/null
  [ ! -e "$ns/boot" ] || die denied
fi
say ok
`;
};
