import { windowsLine } from '../script';
import { COMMON, psq } from './shell';
import { tier2 } from './tier2';

/**
 * How the driver reaches a supervisor on a Windows host (L24b §5.30). Both tiers take the same
 * words, the same request on the first line of their input and the same frames after it, and they
 * answer alike. Tier 1 is `koda-winsup.exe`, tier 2 is a script with the same work in PowerShell.
 */

export type Words =
  | readonly ['fs' | 'follow' | 'kill' | 'proc' | 'ports' | 'watch']
  | readonly ['run', '--stream']
  | readonly ['detach', 'run' | 'pty']
  | readonly ['attach'];

export interface Tier {
  readonly name: 'winsup' | 'powershell';
  /** What the host reads before a request: the line of a script that starts the supervisor. */
  start(words: Words): string;
  /** The same for a program on a terminal. The request goes in as text of one line. */
  console(): string;
}

/** The first line of the script, so that a test host knows what is asked of it. */
export const HELPER_LINE = '# koda-winsup ';

/**
 * Starts the helper with the streams of the connection. Nothing is redirected, so what follows the
 * script on the input is read by the helper alone.
 */
const helperScript = (helper: string, words: readonly string[]) => `${HELPER_LINE}${words.join(' ')}
$ErrorActionPreference='Stop'
$start=New-Object Diagnostics.ProcessStartInfo
$start.FileName=${psq(helper)}
$start.Arguments=${psq(words.join(' '))}
$start.UseShellExecute=$false
`;
const RUN = `$helper=[Diagnostics.Process]::Start($start)
$helper.WaitForExit()
exit $helper.ExitCode
`;

/** The request of a terminal comes by its keyboard, and goes to the helper in a variable. */
export const TYPED = `$typed=New-Object Text.StringBuilder
while(($key=[int][Console]::ReadKey($true).KeyChar) -ne 13 -and $key -ne 10){ $null=$typed.Append([char]$key) }
$request=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($typed.ToString()))
`;

export const helperTier = (helper: string): Tier => ({
  name: 'winsup',
  start: (words) => windowsLine(helperScript(helper, words) + RUN),
  console: () =>
    windowsLine(
      `${helperScript(helper, ['run', '--stream'])}${TYPED}$start.EnvironmentVariables['KODA_WINSUP_REQUEST']=$request
${RUN}`,
    ),
});

export const scriptTier: Tier = {
  name: 'powershell',
  start: (words) => windowsLine(COMMON + tier2(words)),
  console: () => windowsLine(COMMON + TYPED + tier2(['console'])),
};
