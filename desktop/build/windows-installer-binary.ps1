# Used by packaging, the extracted NSIS helper and the installed-app smoke.
# The NSIS launcher is a 32-bit stub. Inspect the application payload itself.
function Assert-WindowsInstallerBinary {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][ValidateSet('x64', 'arm64')][string]$Arch,
    [switch]$Console
  )

  if ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) {
    throw "Unexpected linked Windows binary: $Path"
  }
  $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Path))
  try {
    if ($reader.BaseStream.Length -lt 64 -or $reader.ReadUInt16() -ne 0x5a4d) {
      throw "Invalid Windows executable: $Path"
    }
    $reader.BaseStream.Position = 0x3c
    $offset = [long]$reader.ReadUInt32()
    if ($offset -lt 64 -or $offset + 94 -gt $reader.BaseStream.Length) {
      throw "Invalid Windows PE offset: $Path"
    }
    $reader.BaseStream.Position = $offset
    $machine = if ($Arch -eq 'arm64') { 0xaa64 } else { 0x8664 }
    if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne $machine) {
      throw "Wrong recovery architecture or invalid PE signature, expected $Arch in $Path"
    }
    $reader.BaseStream.Position = $offset + 20
    $optionalSize = $reader.ReadUInt16()
    $flags = $reader.ReadUInt16()
    if ($optionalSize -lt 70 -or $offset + 24 + $optionalSize -gt $reader.BaseStream.Length -or
        $reader.ReadUInt16() -ne 0x20b -or !($flags -band 2) -or ($flags -band 0x2000)) {
      throw "Expected a PE32+ application: $Path"
    }
    $reader.BaseStream.Position = $offset + 24 + 68
    if ($Console -and $reader.ReadUInt16() -ne 3) {
      throw "Expected a Windows console executable: $Path"
    }
  } finally {
    $reader.Dispose()
  }
}
