#Requires -Version 5.1
<#
.SYNOPSIS
  Удаляет dev-junction AE-AI-Agent. PlayerDebugMode оставляется.

.PARAMETER Reset
  Дополнительно сбросить PlayerDebugMode на CSXS.10..12.
#>
[CmdletBinding()] param([switch]$Reset)

$ErrorActionPreference = 'Stop'
$dstExt = Join-Path $env:APPDATA 'Adobe\CEP\extensions\com.aeagent.panel'

if (Test-Path $dstExt) {
  Remove-Item $dstExt -Recurse -Force
  Write-Host "Removed: $dstExt"
} else {
  Write-Host "No junction at: $dstExt (already removed?)"
}

if ($Reset) {
  foreach ($v in 10,11,12) {
    $key = "HKCU:\Software\Adobe\CSXS.$v"
    if (Test-Path $key) {
      Remove-ItemProperty -Path $key -Name 'PlayerDebugMode' -ErrorAction SilentlyContinue
      Write-Host "Cleared $key\PlayerDebugMode"
    }
  }
}
