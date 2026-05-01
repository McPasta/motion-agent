#Requires -Version 5.1
<#
.SYNOPSIS
  Диагностика: какой бинарь claude найдёт плагин и есть ли credentials.
#>

$candidates = @(
  (Get-Command claude -ErrorAction SilentlyContinue).Source,
  "$env:USERPROFILE\.local\bin\claude.exe",
  "$env:APPDATA\npm\claude.cmd",
  "$env:LOCALAPPDATA\AE-AI-Agent\bin\claude.exe"
) | Where-Object { $_ -and (Test-Path $_) }

if (-not $candidates) {
  Write-Warning "No claude binary found in any known location."
} else {
  foreach ($p in $candidates) {
    Write-Host ""
    Write-Host "FOUND: $p" -ForegroundColor Green
    & $p --version
  }
}

$creds = "$env:USERPROFILE\.claude\.credentials.json"
Write-Host ""
if (Test-Path $creds) {
  $size = (Get-Item $creds).Length
  Write-Host "Creds: present ($size bytes) at $creds" -ForegroundColor Green
} else {
  Write-Host "Creds: missing ($creds)" -ForegroundColor Yellow
}
