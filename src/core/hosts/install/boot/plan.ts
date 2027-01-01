import { q, STARTED } from '../shell';
import { psq } from '../../windows/shell';

/**
 * What starts the Core of a host together with the host (L24b §5.33.5). These texts are what the
 * person reads before, and byte for byte what the host gets: nothing else is written there.
 */

export interface BootPlace {
  /** `linux`, `darwin` or `windows`. Another system has no service that Koda knows. */
  os: string;
  /** The home folder of the user, as its full path. */
  home: string;
  namespace: string;
  /** Where the login shell of the user looks for programs (R5103). */
  path: string | null;
  /** Its sshd forwards to no socket, so the Core takes a port. */
  loopback: boolean;
}
export interface BootFile {
  path: string;
  text: string;
}
export interface BootPlan {
  /** The script first, then what calls it. A scheduled task is no file, so Windows has one. */
  files: BootFile[];
  /** What runs there after the files are written. */
  commands: string[];
}

export const unitOf = (namespace: string) => `koda-core-${namespace}.service`;
export const labelOf = (namespace: string) => `dev.koda.core.${namespace}`;
export const taskOf = (namespace: string) => `core-${namespace}`;
/** Whoever finds one of these files knows whose it is. Koda changes no file without this line. */
export const SIGN = 'Written by Koda. Koda deletes it when you turn off "start with the host".';

/**
 * It starts the version that `core-version` names, so an update needs nothing new here. A Core that
 * runs already is left alone, and so is a host where Koda is gone.
 */
const posixScript = ({ home, namespace, path, loopback }: BootPlace) => `#!/bin/sh
# ${SIGN}
cd ${q(`${home}/.koda`)} 2> /dev/null || exit 0
ns=n/${namespace}
${STARTED}
if read -r pid began rest 2> /dev/null < "$ns/run/core.pid"; then
  case $pid$began in
    '' | *[!0-9]*) ;;
    *) [ -z "$began" ] || [ "$(started "$pid")" != "$began" ] || exit 0 ;;
  esac
fi
read -r version before 2> /dev/null < "$ns/core-version" || exit 0
case $version in '' | *[!0-9A-Za-z.-]*) exit 1 ;; esac
umask 077
ulimit -c 0
${path === null ? '' : `PATH=${q(path)}\nexport PATH\n`}here=$(pwd -P)
exec "core/$version/bin/koda-core" serve --data-dir "$here/$ns/data" \\
  --socket "$here/$ns/run/core.sock"${loopback ? ' --loopback' : ''}
`;

/** One word of a unit file: \`%\` and \`$\` mean something there. */
const word = (text: string) =>
  `"${text.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%').replaceAll('$', '$$$$')}"`;

const unit = (script: string) => `# ${SIGN}
[Unit]
Description=Koda
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
ExecStart=/bin/sh ${word(script)}
Restart=on-failure
RestartSec=5
RestartPreventExitStatus=4
KillMode=mixed
TimeoutStopSec=30

[Install]
WantedBy=default.target
`;

const xml = (text: string) =>
  text.replace(/[&<>]/g, (sign) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[sign] ?? sign);

const launchAgent = (label: string, script: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${SIGN} -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>[ ! -f "$0" ] || exec /bin/sh "$0"</string>
    <string>${xml(script)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>30</integer>
</dict>
</plist>
`;

/**
 * The supervisor of a Windows host writes who the Core is (\`serve.pid\`), because a Core cannot ask
 * Windows for its own start. This script does the same.
 */
const windowsScript = `# ${SIGN}
$ErrorActionPreference='Stop'
$own=$PSScriptRoot
$root=Split-Path -Parent (Split-Path -Parent $own)
$run=Join-Path $own 'run'
function Micros([DateTime]$at){ $ticks=$at.ToUniversalTime().Ticks-621355968000000000; [long](($ticks-$ticks%10)/10) }
$known=Join-Path $run 'serve.pid'
if((Test-Path -LiteralPath $known) -and [IO.File]::ReadAllText($known) -match '^(\\d{1,9}) (\\d{1,18})\\s*$'){
  $id=[int]$Matches[1]; $began=$Matches[2]
  try{ if([string](Micros (Get-Process -Id $id).StartTime) -eq $began){ exit 0 } }catch{}
}
$file=Join-Path $own 'core-version'
if(-not (Test-Path -LiteralPath $file)){ exit 0 }
$version=[IO.File]::ReadAllText($file).Trim().Split(' ')[0]
if($version -notmatch '^\\d+\\.\\d+\\.\\d[0-9A-Za-z.-]*$'){ exit 1 }
foreach($item in Get-ChildItem -LiteralPath $run -Force){
  if($item.Name -match '^(?:core|serve)\\.' -and -not $item.PSIsContainer){ [IO.File]::Delete($item.FullName) }
}
$core=Join-Path (Join-Path $root 'core') $version
$start=New-Object Diagnostics.ProcessStartInfo
$start.FileName=Join-Path (Join-Path $core 'bin') 'node.exe'
$start.Arguments='"'+(@((Join-Path (Join-Path $core 'app') 'core-cli.js'),'serve','--data-dir',(Join-Path $own 'data'),'--socket',(Join-Path $run 'core.sock'),'--loopback') -join '" "')+'"'
$start.WorkingDirectory=Split-Path -Parent $root
$start.UseShellExecute=$false
$start.CreateNoWindow=$true
$child=[Diagnostics.Process]::Start($start)
[IO.File]::WriteAllText("$known.tmp","$($child.Id) $(Micros $child.StartTime)\`n")
[IO.File]::Move("$known.tmp",$known)
$child.WaitForExit()
[IO.File]::WriteAllText((Join-Path $run 'serve.status'),"$($child.ExitCode)\`n")
exit $child.ExitCode
`;

/** What the task runs. The path is one word for the program, whatever the user is called. */
export const taskArguments = (script: string) =>
  `-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${script}"`;

export function bootPlan(place: BootPlace): BootPlan | undefined {
  const { os, home, namespace } = place;
  if (os === 'windows') {
    const script = `${home}\\.koda\\n\\${namespace}\\boot.ps1`;
    const action = `New-ScheduledTaskAction -Execute powershell.exe -Argument ${psq(taskArguments(script))}`;
    return {
      files: [{ path: script, text: windowsScript }],
      commands: [
        `Register-ScheduledTask -TaskPath \\Koda\\ -TaskName ${taskOf(namespace)} -Action (${action})`,
      ],
    };
  }
  const script = { path: `${home}/.koda/n/${namespace}/boot`, text: posixScript(place) };
  if (os === 'linux')
    return {
      files: [
        script,
        { path: `${home}/.config/systemd/user/${unitOf(namespace)}`, text: unit(script.path) },
      ],
      commands: [
        'systemctl --user daemon-reload',
        `systemctl --user enable ${unitOf(namespace)}`,
        'loginctl enable-linger',
      ],
    };
  if (os === 'darwin')
    return {
      files: [
        script,
        {
          path: `${home}/Library/LaunchAgents/${labelOf(namespace)}.plist`,
          text: launchAgent(labelOf(namespace), script.path),
        },
      ],
      // The system reads that folder at every login, so there is nothing to run.
      commands: [],
    };
  return undefined;
}

/**
 * For a host where the service only starts once its user logs in: what an administrator runs so
 * that it starts with the host. Koda never asks for those rights itself.
 */
export function adminCommand(
  { os, home, namespace }: Pick<BootPlace, 'os' | 'home' | 'namespace'>,
  user: string,
): string | null {
  if (os === 'linux') return `sudo loginctl enable-linger ${q(user)}`;
  if (os === 'windows')
    return (
      `Set-ScheduledTask -TaskPath \\Koda\\ -TaskName ${taskOf(namespace)} ` +
      `-Trigger (New-ScheduledTaskTrigger -AtStartup) ` +
      `-Principal (New-ScheduledTaskPrincipal -UserId ${psq(user)} -LogonType S4U)`
    );
  if (os !== 'darwin') return null;
  const name = `${labelOf(namespace)}.plist`;
  const to = `/Library/LaunchDaemons/${name}`;
  return [
    `sudo cp ${q(`${home}/Library/LaunchAgents/${name}`)} ${to}`,
    `sudo plutil -insert UserName -string ${q(user)} ${to}`,
    `sudo chown root:wheel ${to}`,
    `sudo launchctl bootstrap system ${to}`,
  ].join(' && ');
}

/**
 * Takes back what `adminCommand` did. Koda cannot: these things belong to the administrator. On
 * Linux it also ends what else of the user starts without a login, which the screen says.
 */
export function adminUndo(
  { os, namespace }: Pick<BootPlace, 'os' | 'namespace'>,
  user: string,
): string | null {
  if (os === 'linux') return `sudo loginctl disable-linger ${q(user)}`;
  if (os === 'windows')
    return `Unregister-ScheduledTask -TaskPath \\Koda\\ -TaskName ${taskOf(namespace)} -Confirm:$false`;
  if (os !== 'darwin') return null;
  const label = labelOf(namespace);
  return `sudo launchctl bootout system/${label}; sudo rm -f /Library/LaunchDaemons/${label}.plist`;
}
