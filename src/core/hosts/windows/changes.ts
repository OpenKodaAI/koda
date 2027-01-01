import { win32 } from 'node:path';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { COMMON, psList, psq } from './shell';

/**
 * What a command of an agent changed on a Windows host (L09 §5.15). A program can set back every
 * time that Windows keeps of its own files, so the files themselves are compared: their digests are
 * noted before the command and looked at after it. A folder that was moved is a folder of new files.
 */

const MOST_FILES = 200_000;
const MOST_BYTES = 4 * 1024 * 1024 * 1024;

/** `$roots` and `$quiet` say where. A link is no file of its own, and nobody looks behind it. */
const DIGESTS = `$sha=[Security.Cryptography.SHA256]::Create()
function Digests([string[]]$roots,[string[]]$quiet){
  $seen=New-Object 'Collections.Generic.Dictionary[string,string]'
  $skip=New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  foreach($one in $quiet){ $null=$skip.Add((Native $one)) }
  $left=New-Object Collections.Generic.Stack[string]
  foreach($one in $roots){ $left.Push((Native $one)) }
  [long]$bytes=0
  while($left.Count){
    $folder=$left.Pop()
    if($skip.Contains($folder) -or -not [IO.Directory]::Exists($folder)){ continue }
    try{ $all=(New-Object IO.DirectoryInfo $folder).GetFileSystemInfos() }
    catch{ if([IO.Directory]::Exists($folder)){ throw 'koda-unread' }; continue }
    foreach($item in $all){
      if(Is-Link $item){ continue }
      if($item -isnot [IO.FileInfo]){ $left.Push($item.FullName); continue }
      if($seen.Count -ge ${MOST_FILES}){ throw 'koda-many' }
      try{
        $file=New-Object IO.FileStream $item.FullName,'Open','Read','ReadWrite,Delete'
        try{
          $bytes+=$file.Length
          if($bytes -gt ${MOST_BYTES}){ throw 'koda-many' }
          $seen[(Wire $item.FullName)]=[BitConverter]::ToString($sha.ComputeHash($file)).Replace('-','').ToLowerInvariant()
        }finally{ $file.Dispose() }
      }catch{
        if("$_" -match '^koda-'){ throw }
        # A file that went away was not changed. One that nobody may read could have been.
        if([IO.File]::Exists($item.FullName)){ throw 'koda-unread' }
      }
    }
  }
  ,$seen
}
function Word($failure){ if("$failure" -match '^koda-(\\w+)$'){ $Matches[1] }else{ 'failed' } }
`;

const LookSchema = z.object({
  roots: z.array(z.string().max(4_096)).max(64),
  quiet: z.array(z.string().max(4_096)).max(64),
});
export type Look = z.infer<typeof LookSchema>;

const placed = (paths: readonly string[]) => paths.map((path) => win32.normalize(path));
export const lookOf = (roots: readonly string[], quiet: readonly string[]): Look =>
  LookSchema.parse({ roots: placed(roots), quiet: placed(quiet) });

const noteOf = (run: string, id: string) =>
  `$note=Join-Path (Native ${psq(run)}) ${psq(`${id}.was`)}`;

/** Written under another name first: half a note would name files that nobody changed. */
export const noteFiles = (mark: string, run: string, id: string, { roots, quiet }: Look) =>
  `${COMMON}${DIGESTS}${noteOf(run, id)}
try{
  $seen=Digests ${psList(roots)} ${psList(quiet)}
  $lines=New-Object Collections.Generic.List[string]
  $lines.Add((ConvertTo-Json -Compress @{roots=${psList(roots)};quiet=${psList(quiet)}}))
  foreach($path in $seen.Keys){ $lines.Add($seen[$path]+' '+$path) }
  [IO.File]::WriteAllLines("$note.new",$lines,$Text)
  [IO.File]::Move("$note.new",$note)
  Put $Out ${psq(`${mark} done\n`)}
}catch{ Put $Out (${psq(`${mark} fail `)}+(Word $_)+"\`n") }
`;

/** One line for each file that is new or not what it was, and a word whether these are all. */
export const changedFiles = (mark: string, run: string, id: string) =>
  `${COMMON}${DIGESTS}${noteOf(run, id)}
try{
  if(-not [IO.File]::Exists($note)){ throw 'koda-lost' }
  $lines=[IO.File]::ReadAllLines($note,$Text)
  $look=ConvertFrom-Json $lines[0]
  $was=New-Object 'Collections.Generic.HashSet[string]'
  for($n=1;$n -lt $lines.Length;$n++){ $null=$was.Add($lines[$n]) }
  $now=Digests $look.roots $look.quiet
  $all=New-Object Text.StringBuilder
  foreach($path in $now.Keys){
    $line=$now[$path]+' '+$path
    if(-not $was.Contains($line)){ $null=$all.Append(${psq(`${mark} `)}+$line+"\`n") }
  }
  Put $Out $all.ToString()
  Put $Out ${psq(`${mark} done\n`)}
}catch{ Put $Out (${psq(`${mark} fail `)}+(Word $_)+"\`n") }
`;

const FileSchema = z.object({
  path: z.string().max(65_536).refine(win32.isAbsolute),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

/** The answer of `changedFiles`. `guardrail.scope_race` when it does not say all. */
export function filesOf(words: readonly string[]): { path: string; sha256: string }[] {
  const race = (detail: string) => new KodaError('guardrail.scope_race', { detail });
  if (words.at(-1) !== 'done')
    throw race(words.at(-1)?.startsWith('fail ') ? `changed files: ${words.at(-1)}` : 'cut off');
  return words.slice(0, -1).map((line) => {
    const file = FileSchema.safeParse({ sha256: line.slice(0, 64), path: line.slice(65) });
    if (!file.success) throw race('a changed file');
    return file.data;
  });
}
