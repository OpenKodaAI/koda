import { fstatSync } from 'node:fs';
import { KodaError, systemPowerShell } from '../../kernel';
import { askNow } from '../../processes';
import type { KeyFileGuard } from './ports';

/** Who may read the key file (L03 §5.1.1): its mode on POSIX, its access list on Windows. */

export function posixGuard(uid: number | undefined): KeyFileGuard {
  return {
    cheap: true,
    // It was made with 0600, and no umask adds a right.
    protect: () => undefined,
    own(fd) {
      const stat = fstatSync(fd);
      const mine = uid === undefined || stat.uid === uid;
      // A second name of the file is another way to it.
      return stat.isFile() && stat.nlink === 1 && (stat.mode & 0o077) === 0 && mine;
    },
  };
}

const PROMPT_MS = 30_000;
/** The path comes by its own variable, so no letter of it is read as a script. */
const COMMON = `$path=$env:KODA_KEY_FILE
$me=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
$system=New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-18'
$allow=[System.Security.AccessControl.AccessControlType]::Allow`;
const PROTECT = `${COMMON}
$acl=New-Object System.Security.AccessControl.FileSecurity
$acl.SetOwner($me)
$acl.SetAccessRuleProtection($true,$false)
foreach($sid in @($me,$system)){
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl',$allow)))
}
[System.IO.File]::SetAccessControl($path,$acl)
[Console]::Out.Write('ok')`;
const CHECK = `${COMMON}
$item=New-Object System.IO.FileInfo $path
if($item.Attributes -band ([System.IO.FileAttributes]::ReparsePoint -bor [System.IO.FileAttributes]::Directory)){ [Console]::Out.Write('no'); exit 0 }
$acl=[System.IO.File]::GetAccessControl($path)
$sid=[System.Security.Principal.SecurityIdentifier]
$good=$acl.AreAccessRulesProtected -and ($acl.GetOwner($sid).Value -eq $me.Value)
foreach($rule in $acl.GetAccessRules($true,$true,$sid)){
  if($rule.AccessControlType -eq $allow -and $rule.IdentityReference.Value -notin @($me.Value,$system.Value)){ $good=$false }
}
[Console]::Out.Write($(if($good){'ok'}else{'no'}))`;

export function windowsGuard(systemRoot: string): KeyFileGuard {
  const ask = (script: string, path: string) => {
    const { command, args, env } = systemPowerShell(systemRoot, [], script);
    const variables = { ...env, SystemRoot: systemRoot, KODA_KEY_FILE: path };
    return askNow(command, args, { env: variables, timeoutMs: PROMPT_MS }).trim();
  };
  return {
    cheap: false,
    protect(path) {
      if (ask(PROTECT, path) !== 'ok') throw new KodaError('vault.key_file_insecure');
    },
    own(fd, path) {
      if (!fstatSync(fd).isFile()) return false;
      try {
        return ask(CHECK, path) === 'ok';
      } catch {
        return false;
      }
    },
  };
}
