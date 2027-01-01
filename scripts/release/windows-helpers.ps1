# Signs the helpers for Windows with Azure Artifact Signing, before their hashes go into a manifest
# (L29 §5.2, §5.4). The module and its options are those that electron-builder uses for the app. It reads
# AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET from the environment itself.
$ErrorActionPreference = 'Stop'
Install-Module -Name TrustedSigning -MinimumVersion 0.5.0 -Force -Repository PSGallery -Scope CurrentUser
$files = Get-ChildItem -Path out/helpers/win32-x64, out/helpers/win32-arm64 -Filter *.exe
if ($files.Count -ne 8) { throw "There are $($files.Count) helpers for Windows and not 8" }
Invoke-TrustedSigning `
  -Endpoint $env:AZURE_SIGNING_ENDPOINT `
  -CodeSigningAccountName $env:AZURE_SIGNING_ACCOUNT `
  -CertificateProfileName $env:AZURE_SIGNING_PROFILE `
  -FileDigest SHA256 `
  -TimestampRfc3161 http://timestamp.acs.microsoft.com `
  -TimestampDigest SHA256 `
  -Files ($files.FullName -join ',')
foreach ($file in $files) {
  $signature = Get-AuthenticodeSignature -FilePath $file.FullName
  if ($signature.Status -ne 'Valid' -or -not $signature.TimeStamperCertificate) {
    throw "$($file.Name) has no valid signature with a time stamp"
  }
}
