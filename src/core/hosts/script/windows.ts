import { createHash } from 'node:crypto';

/**
 * The first command of a module makes PowerShell look through every module folder of the computer,
 * which can take longer than a script may. So only the modules of Windows itself are there, and no
 * module of a user's profile is loaded either. Progress would be written as XML to the errors.
 */
export const POWERSHELL_START = `$ProgressPreference='SilentlyContinue'
$env:PSModulePath="$PSHOME\\Modules"
Import-Module Microsoft.PowerShell.Utility
`;

/** Where the commands of our scripts are. The commands of the first line need no import. */
const MODULES: readonly [RegExp, string][] = [
  [
    /\b(?:Get-(?:ChildItem|Item|Process|PSDrive)|Join-Path|Test-Path)\b/,
    'Microsoft.PowerShell.Management',
  ],
  [/\bInvoke-CimMethod\b/, 'CimCmdlets'],
];

/** One import of what a script uses. A module that is missing fails where it is used. */
function imports(script: string): string {
  const names = MODULES.filter(([words]) => words.test(script)).map(([, name]) => name);
  return names.length === 0
    ? ''
    : `Import-Module ${names.join(',')} -ErrorAction SilentlyContinue\n`;
}

/**
 * How a script gets to a Windows host (L24b §5.30). The request is a constant without a character
 * that cmd.exe or PowerShell could read in another way. It takes one line of its input, checks it
 * and runs it. What follows the line is the input of the script. The input of a terminal is its
 * keyboard: there the line is read key by key, so that nothing of it appears on the screen.
 *
 * The console stream of .NET Framework looks whether something waits in a pipe before it reads. On
 * the pipe of the SSH server it then waits for a signal that new input does not give, so it takes
 * only what was there at the first look. A file stream over the same handle just reads (R5575).
 */
const BOOTSTRAP = `${POWERSHELL_START}$ErrorActionPreference='Stop'
$kodaIn=[Console]::OpenStandardInput()
if([Console]::IsInputRedirected -and $PSVersionTable.PSVersion.Major -lt 6){
$kodaPipe=$kodaIn.GetType().GetField('_handle',[Reflection.BindingFlags]'NonPublic,Instance')
if($kodaPipe){$kodaIn=New-Object IO.FileStream @($kodaPipe.GetValue($kodaIn),[IO.FileAccess]::Read,1,$false)}
}
$kodaLine=New-Object IO.MemoryStream
if([Console]::IsInputRedirected){
while(($kodaByte=$kodaIn.ReadByte()) -ge 0 -and $kodaByte -ne 10){$kodaLine.WriteByte($kodaByte)}
}else{
while(($kodaByte=[int][Console]::ReadKey($true).KeyChar) -ne 13 -and $kodaByte -ne 10){$kodaLine.WriteByte($kodaByte)}
}
$kodaParts=[Text.Encoding]::ASCII.GetString($kodaLine.ToArray()).Trim().Split(':')
if($kodaParts.Length -ne 3){exit 97}
$kodaBytes=[Convert]::FromBase64String($kodaParts[1])
$kodaHash=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($kodaBytes))
if($kodaBytes.Length -ne [int]$kodaParts[0] -or $kodaHash.Replace('-','') -ne $kodaParts[2]){exit 97}
& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($kodaBytes)))
`;

export const WINDOWS_COMMAND =
  'powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' +
  Buffer.from(BOOTSTRAP, 'utf16le').toString('base64');

/** The line of one script: its length in bytes, the script and its SHA-256. */
export function windowsLine(script: string): string {
  const bytes = Buffer.from(imports(script) + script, 'utf8');
  const hash = createHash('sha256').update(bytes).digest('hex').toUpperCase();
  return `${bytes.length.toString()}:${bytes.toString('base64')}:${hash}\n`;
}

const POLICIES: readonly [RegExp, string][] = [
  [/language mode/i, 'ConstrainedLanguage'],
  [/AppLocker|0x800704EC/i, 'AppLocker'],
  [/software restriction/i, 'SoftwareRestriction'],
  [/group policy|blocked by your administrator/i, 'GroupPolicy'],
];

/** The policy of the computer that stopped the bootstrap, as PowerShell or cmd.exe words it. */
export const policyOf = (stderr: string): string | undefined =>
  POLICIES.find(([words]) => words.test(stderr))?.[1];
