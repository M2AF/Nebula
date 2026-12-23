# Install only portable public runtimes. Never enable WSL features, install
# distro packages, change ACLs or alter security settings.
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$evalRuntime=Join-Path $env:APPDATA 'Gemma Harness/runtime/eval-wsl'
$evalDownloads=Join-Path $env:TEMP 'nebula-checks/eval-wsl-downloads'
$nodeVersion='v24.24.0'
$nodeSha='e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17'
$pwshVersion='7.6.6'
$pwshSha='ddbc4a2d113bbd46d283cfedcbcd117a70caefd7673f41f2b4e0000badf103bc'
$nodeDestination=Join-Path $evalRuntime ('node-'+$nodeVersion)
$pwshDestination=Join-Path $evalRuntime ('powershell-'+$pwshVersion)
$manifestPath=Join-Path $evalRuntime 'runtime.json'
if(Test-Path -LiteralPath $manifestPath){
 $existing=Get-Content -LiteralPath $manifestPath -Raw|ConvertFrom-Json
 if($existing.nodeVersion -eq $nodeVersion -and $existing.pwshVersion -eq $pwshVersion -and
    $existing.nodeArchiveSha256 -eq $nodeSha -and $existing.pwshArchiveSha256 -eq $pwshSha -and
    (Test-Path -LiteralPath (Join-Path $nodeDestination 'node')) -and
    (Test-Path -LiteralPath (Join-Path $pwshDestination 'pwsh'))){
  Write-Output 'Verified runtime manifest already present. No installation changes.'
  return
 }
 throw 'A different runtime manifest exists. Review it before replacing this installation.'
}
& wsl.exe -d Ubuntu --exec /usr/bin/bwrap --version
if($LASTEXITCODE -ne 0){throw 'Existing Ubuntu with Bubblewrap is required; no system packages or features were changed.'}
New-Item -ItemType Directory -Path $evalRuntime,$evalDownloads -Force|Out-Null
$nodeArchive='node-'+$nodeVersion+'-linux-x64.tar.xz'
$nodeArchivePath=Join-Path $evalDownloads $nodeArchive
$pwshArchive='powershell-'+$pwshVersion+'-linux-x64.tar.gz'
$pwshArchivePath=Join-Path $evalDownloads $pwshArchive
try{
 Invoke-WebRequest ('https://nodejs.org/dist/'+$nodeVersion+'/'+$nodeArchive) -OutFile $nodeArchivePath
 if((Get-FileHash -LiteralPath $nodeArchivePath -Algorithm SHA256).Hash -ne $nodeSha){throw 'Node archive checksum mismatch'}
 New-Item -ItemType Directory -Path $nodeDestination -Force|Out-Null
 & tar.exe -xf $nodeArchivePath -C $nodeDestination --strip-components=2 ('node-'+$nodeVersion+'-linux-x64/bin/node')
 if($LASTEXITCODE -ne 0){throw 'Node extraction failed'}
 Invoke-WebRequest ('https://github.com/PowerShell/PowerShell/releases/download/v'+$pwshVersion+'/'+$pwshArchive) -OutFile $pwshArchivePath
 if((Get-FileHash -LiteralPath $pwshArchivePath -Algorithm SHA256).Hash -ne $pwshSha){throw 'PowerShell archive checksum mismatch'}
 $entries=& tar.exe -tf $pwshArchivePath
 if($LASTEXITCODE -ne 0){throw 'Cannot inspect PowerShell archive'}
 foreach($entry in $entries){
  if($entry -match '^[\\/]|^[A-Za-z]:' -or ($entry -split '/' -contains '..')){throw 'Unsafe archive path'}
 }
 New-Item -ItemType Directory -Path $pwshDestination -Force|Out-Null
 & tar.exe -xf $pwshArchivePath -C $pwshDestination
 if($LASTEXITCODE -ne 0){throw 'PowerShell extraction failed'}
 @{schema=1;nodeVersion=$nodeVersion;nodeDirectory=$nodeDestination;nodeArchiveSha256=$nodeSha;
   pwshVersion=$pwshVersion;pwshDirectory=$pwshDestination;pwshArchiveSha256=$pwshSha}|
   ConvertTo-Json|Set-Content -LiteralPath $manifestPath -Encoding utf8
 Write-Output ('Installed portable Node '+$nodeVersion+' and PowerShell '+$pwshVersion+' in '+$evalRuntime)
}finally{
 foreach($archive in @($nodeArchivePath,$pwshArchivePath)){
  $resolved=[IO.Path]::GetFullPath($archive)
  $allowed=[IO.Path]::GetFullPath($evalDownloads)+[IO.Path]::DirectorySeparatorChar
  if(!$resolved.StartsWith($allowed,[StringComparison]::OrdinalIgnoreCase)){throw 'Unexpected download cleanup path'}
  Remove-Item -LiteralPath $resolved -Force -ErrorAction SilentlyContinue
 }
}
