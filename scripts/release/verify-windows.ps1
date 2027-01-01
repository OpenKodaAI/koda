# What Windows says about a signed package, before anybody downloads it (L29 §5.4).
$ErrorActionPreference = 'Stop'
$files = @(Get-ChildItem release/Koda-Setup-*.exe) +
  @(Get-ChildItem release/win*-unpacked -Recurse -Include *.exe, *.dll, *.node)
foreach ($file in $files) {
  $signature = Get-AuthenticodeSignature -FilePath $file.FullName
  if ($signature.Status -ne 'Valid') { throw "$($file.FullName): $($signature.Status)" }
}
Write-Output "$($files.Count) files have a valid signature"
