#Requires -Version 5.1
<#
.SYNOPSIS
  Регистрирует AE-AI-Agent CEP-расширение для разработки.

.DESCRIPTION
  1) Создаёт NTFS junction из %APPDATA%\Adobe\CEP\extensions\com.aeagent.panel
     → <repoRoot>\com.aeagent.panel
  2) Включает PlayerDebugMode на CSXS.10..12 (AE 2022..2026).
  3) Запускает npm ci --omit=dev в папке расширения, если node_modules отсутствует.

.PARAMETER Force
  Перезаписать существующий junction.
#>
[CmdletBinding()] param([switch]$Force)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$srcExt   = Join-Path $repoRoot 'com.aeagent.panel'
$cepRoot  = Join-Path $env:APPDATA 'Adobe\CEP\extensions'
$dstExt   = Join-Path $cepRoot 'com.aeagent.panel'

if (-not (Test-Path $srcExt)) { throw "Extension source not found: $srcExt" }

Write-Host "Source:      $srcExt"
Write-Host "Destination: $dstExt"
Write-Host ""

# 1) Ensure CEP\extensions exists
if (-not (Test-Path $cepRoot)) {
  New-Item -ItemType Directory -Force -Path $cepRoot | Out-Null
  Write-Host "Created CEP root: $cepRoot"
}

# 2) Symlink (junction works without admin on NTFS for directories)
if (Test-Path $dstExt) {
  if ($Force) {
    Remove-Item $dstExt -Recurse -Force
    Write-Host "Removed existing destination (--Force)"
  } else {
    Write-Warning "Destination already exists: $dstExt"
    Write-Warning "Use -Force to overwrite."
    return
  }
}
cmd /c mklink /J "`"$dstExt`"" "`"$srcExt`"" | Out-Null
Write-Host "Linked $dstExt -> $srcExt"

# 3) Set PlayerDebugMode on CSXS.10..12
foreach ($v in 10,11,12) {
  $key = "HKCU:\Software\Adobe\CSXS.$v"
  if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
  Set-ItemProperty -Path $key -Name 'PlayerDebugMode' -Value '1' -Type String
  Write-Host "Set HKCU\Software\Adobe\CSXS.$v\PlayerDebugMode = 1"
}

# 4) Install vendored deps if missing AND package.json exists
$pkg = Join-Path $srcExt 'package.json'
$nm  = Join-Path $srcExt 'node_modules'
if ((Test-Path $pkg) -and (-not (Test-Path $nm))) {
  Write-Host ""
  Write-Host "Running npm ci..."
  Push-Location $srcExt
  # npm ci installs exact versions from package-lock.json (reproducible installs)
  try { npm ci --omit=dev } finally { Pop-Location }
}

Write-Host ""
Write-Host "Done. Restart After Effects, then Window > Extensions > AE-AI-Agent."
