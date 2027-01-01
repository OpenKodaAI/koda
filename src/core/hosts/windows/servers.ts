import { KodaError } from '../../kernel';
import type { HostServerFolders } from '../ports';
import { placeOf } from './places';
import { say, type AskWords } from './programs';
import { psList, psq } from './shell';

/** The folders of MCP servers on a Windows host (L15 §5.15, L24b §5.34), below `.koda`. */

const SHORT_MS = 60_000;
/** An installation has thousands of files, and a scanner looks at each. */
const TREE_MS = 120_000;
const MOST = 200_000;

const own = (mark: string, folders: readonly string[]) => `${say(mark)}
foreach($one in ${psList(folders.map(placeOf))}){ Folder (Native $one) }
Say 'ok'
`;

/** `<id>-…` two or three levels below: a package can have the name of its owner before its own. */
const drop = (mark: string, below: string, id: string) => `${say(mark)}
$left=@(Long (Native ${psq(placeOf(below))}))
$id=${psq(id + '-')}
for($n=0;$n -lt 3 -and $left.Count;$n++){
  $next=@()
  foreach($folder in $left){
    if(-not [IO.Directory]::Exists($folder)){ continue }
    foreach($one in (New-Object IO.DirectoryInfo $folder).GetDirectories()){
      if(Is-Link $one){ continue }
      if($n -gt 0 -and $one.Name.StartsWith($id,[StringComparison]::Ordinal)){ $path=$one.FullName; Again { Erase-Folder $path } }
      else{ $next+=$one.FullName }
    }
  }
  $left=$next
}
Say 'ok'
`;

/** A link counts with what it leads to, and nobody looks behind it. */
const digest = (mark: string, path: string) => `${say(mark)}
$root=Long (Native ${psq(placeOf(path))})
$top=Get-Item -LiteralPath $root -Force
if(-not $top.PSIsContainer -or (Is-Link $top)){ throw 'koda-link' }
$sha=[Security.Cryptography.SHA256]::Create()
function Hex([byte[]]$bytes){ [BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant() }
$lines=New-Object 'Collections.Generic.List[string]'
$left=New-Object 'Collections.Generic.Stack[string]'
$left.Push($root)
while($left.Count){
  foreach($item in (New-Object IO.DirectoryInfo $left.Pop()).GetFileSystemInfos()){
    if($lines.Count -ge ${MOST}){ throw 'koda-many' }
    $name=$item.FullName.Substring($root.Length)
    if(Is-Link $item){ $lines.Add("link $name "+(@((Get-Item -LiteralPath $item.FullName -Force).Target) -join '|')); continue }
    if($item -isnot [IO.FileInfo]){ $lines.Add("folder $name"); $left.Push($item.FullName); continue }
    $file=New-Object IO.FileStream $item.FullName,'Open','Read','ReadWrite,Delete'
    try{ $lines.Add('file '+(Hex $sha.ComputeHash($file))+" $name") }finally{ $file.Dispose() }
  }
}
$lines.Sort([StringComparer]::Ordinal)
Say ('sum '+(Hex $sha.ComputeHash($Text.GetBytes($lines -join "\`n"))))
`;

export function createServerFolders(words: AskWords): HostServerFolders {
  const failed = () => new KodaError('host.unreachable', { detail: 'a folder of a server' });
  async function sure(make: (mark: string) => string, timeoutMs: number, signal?: AbortSignal) {
    const answer = await words(make, { timeoutMs, ...(signal ? { signal } : {}) });
    if (!answer.includes('ok')) throw failed();
  }
  return {
    own: (folders, signal) => sure((mark) => own(mark, folders), SHORT_MS, signal),
    drop: (below, id, signal) => sure((mark) => drop(mark, below, id), TREE_MS, signal),
    async digest(path) {
      const [answer] = await words((mark) => digest(mark, path), { timeoutMs: TREE_MS });
      const sum = /^sum ([0-9a-f]{64})$/.exec(answer ?? '')?.[1];
      if (sum === undefined) throw failed();
      return sum;
    },
  };
}
