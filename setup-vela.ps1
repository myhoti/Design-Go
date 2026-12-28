# Optional Windows x64 installation of OpenDesign's standalone billing CLI.
[CmdletBinding()]
param([switch]$SkipLogin)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
    throw 'This helper supports Windows x64 only.'
}
$archiveHash = 'ED1E4DC0CA090A3FBFCF8C0325A054E28BE6C2673A91338BBB922A9BF4CBE242'
$exeHash = 'AAC8D8845385C3485134FA6E3F4B31D3B8BF422C4BB02B2DDD1A1EB3256A9A31'
$url = 'https://registry.npmjs.org/@powerformer/vela-cli-win32-x64/-/vela-cli-win32-x64-0.1.15.tgz'
$folder = Join-Path $env:LOCALAPPDATA 'Design-Go\bin'
$dest = Join-Path $folder 'vela.exe'
if (-not (Test-Path -LiteralPath $dest)) {
    $temp = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()))
    $archive = Join-Path $temp.FullName 'vela.tgz'
    $exe = Join-Path $temp.FullName 'package\bin\vela.exe'
    try {
        Invoke-WebRequest -Uri $url -OutFile $archive -UseBasicParsing
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $archiveHash) { throw 'Package hash mismatch.' }
        & tar.exe -xf $archive -C $temp.FullName package/bin/vela.exe
        if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne $exeHash) {
            throw 'Vela verification failed.'
        }
        New-Item -ItemType Directory -Path $folder -Force | Out-Null
        [IO.File]::Copy($exe, $dest, $false)
    } finally {
        foreach ($file in @($exe, $archive)) {
            if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file -Force }
        }
        foreach ($dir in @((Join-Path $temp.FullName 'package\bin'), (Join-Path $temp.FullName 'package'), $temp.FullName)) {
            if (Test-Path -LiteralPath $dir -PathType Container) { [IO.Directory]::Delete($dir, $false) }
        }
    }
}
if ((Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash -ne $exeHash) {
    throw 'An existing Vela binary has a different version. It has not been replaced.'
}
& $dest --version
if (-not $SkipLogin) { & $dest login }
