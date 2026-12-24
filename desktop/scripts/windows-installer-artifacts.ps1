[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ApplicationDir,
  [Parameter(Mandatory = $true)][ValidateSet('x64', 'arm64')][string]$Arch,
  [string]$BinariesDir = '',
  [string]$ExpectedRecoverySha256 = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\build\windows-installer-binary.ps1')
$ApplicationDir = (Resolve-Path -LiteralPath $ApplicationDir).ProviderPath

$triple = if ($Arch -eq 'arm64') { 'aarch64-pc-windows-msvc' } else { 'x86_64-pc-windows-msvc' }
$name = "installer-storage-recovery-$triple.exe"
$resources = Join-Path $ApplicationDir 'resources'
$unpacked = Join-Path $resources 'app.asar.unpacked\src-tauri\binaries'
$recoveryDir = Join-Path $resources 'installer-recovery'
$recovery = Join-Path $recoveryDir $name
$copies = @(Get-ChildItem -LiteralPath $recoveryDir -Force)
if ($copies.Count -ne 1 -or $copies[0].Name -cne $name -or
    @(Get-ChildItem -LiteralPath $unpacked -Filter 'installer-storage-recovery-*.exe' -Force).Count) {
  throw "Expected exactly one packaged installer recovery executable for $Arch in $recoveryDir"
}
$desktopPackage = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
Assert-WindowsInstallerBinary -Path (Join-Path $ApplicationDir "$($desktopPackage.build.productName).exe") -Arch $Arch
Assert-WindowsInstallerBinary -Path (Join-Path $unpacked "agentmates-sidecar-$triple.exe") -Arch $Arch -Console
Assert-WindowsInstallerBinary -Path (Join-Path $unpacked 'agent-desktop.exe') -Arch $Arch
Assert-WindowsInstallerBinary -Path $recovery -Arch $Arch -Console
$digest = (Get-FileHash -LiteralPath $recovery -Algorithm SHA256).Hash
if ($BinariesDir) {
  $source = Join-Path $BinariesDir $name
  if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $digest) {
    throw "NSIS recovery input and packaged recovery differ for $Arch"
  }
}
if ($ExpectedRecoverySha256 -and $ExpectedRecoverySha256 -ne $digest) {
  throw "Packaged recovery SHA-256 differs from the verified recovery executable for $Arch"
}
Write-Host "Verified $Arch application payload and $name SHA-256 $digest"
