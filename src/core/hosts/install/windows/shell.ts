import * as z from 'zod';
import { placeOf } from '../../windows/places';
import { COMMON, FOLDERS, psq } from '../../windows/shell';
import type { PlacedFiles } from '../place-scripts';

/**
 * Pieces of the scripts that install Koda on a Windows host (L24b §5.13, §5.30). They answer in the
 * words of the POSIX ones, so the steps and their failures are the same on both.
 */

/** A full path on a drive, as the host says it. Only such a path is used for an upload. */
export const WindowsPathSchema = z.string().transform((path, context) => {
  try {
    return placeOf(path);
  } catch {
    context.addIssue({ code: 'custom', message: 'windows path' });
    return z.NEVER;
  }
});

/**
 * The names of a try are short: a bundle has paths of 140 characters, and without a setting of the
 * computer a program of Windows opens none with more than 259.
 */
export const temporaryOf = (_name: string, namespace: string, ulid: string) =>
  `tmp-${namespace.slice(0, 10)}-${ulid.slice(-10)}`;
export const oldOf = ({ temporary }: Pick<PlacedFiles, 'temporary'>) =>
  temporary.replace(/^tmp-/, 'old-');

/** `$root` is `%USERPROFILE%\\.koda`. Our own folder may be a link to a bigger disk. */
const PRELUDE = `${COMMON}${FOLDERS}
function Die([string]$why){ throw "koda-$why" }
function Find([string]$path){ try{ Get-Item -LiteralPath $path -Force }catch{ $null } }
function Plain-File([string]$path){ $item=Find $path; $item -and -not $item.PSIsContainer -and -not (Is-Link $item) }
function Plain-Folder([string]$path){ $item=Find $path; $item -and $item.PSIsContainer -and -not (Is-Link $item) }
function Hash([string]$path){
  $file=[IO.File]::OpenRead($path)
  try{ [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($file)).Replace('-','').ToLowerInvariant() }finally{ $file.Dispose() }
}
# With a hash the mark has to name it. Without one it only has to be there.
function Complete([string]$path,[string]$sha256){
  $mark=Join-Path $path '.complete'
  if(-not (Plain-Folder $path) -or -not (Plain-File $mark)){ return $false }
  $found=Words $mark
  if($sha256){ $found -ceq $sha256 }else{ $found -cmatch '^[0-9a-f]{64}$' }
}
function Clear-Tree([string]$path){
  if(-not (Find $path)){ return }
  # The quick way for ten thousand files. It does not follow a link inside either.
  if(Plain-Folder $path){ try{ [IO.Directory]::Delete($path,$true); return }catch{} }
  Remove-Tree $path
}
function Put-In([string]$from,[string]$to){
  $there=Find $to
  if($there -and (Is-Link $there)){ Remove-Tree $to; $there=$null }
  if($there){ [IO.File]::Replace($from,$to,[NullString]::Value) }else{ [IO.File]::Move($from,$to) }
}
$root=Join-Path (Native $env:USERPROFILE) '.koda'
`;
const MAKE = `if(-not (Test-Path -LiteralPath $root)){ Folder $root; Secure $root }
`;

/** `look`: the script only asks, so not even the folder of Koda is made. */
export const wrap = (mark: string, script: string, look = false) => `${PRELUDE}${look ? '' : MAKE}
function Say([string]$words){ Put $Out (${psq(mark + ' ')}+$words+"\`n") }
try{
${script}
}catch{ Say ('fail '+(Why $_)) }
`;
