param(
  [ValidateRange(1, 65535)]
  [int]$Port = 5175,
  [switch]$NoPrompt
)

$ErrorActionPreference = 'Stop'
$oldPort = $env:PORT
$oldSecret = $env:SUPABASE_SECRET_KEY
$secureKey = $null
$exitCode = 1

try {
  $node = (Get-Command node -ErrorAction Stop).Source
  if (-not $NoPrompt) {
    Write-Host 'Use a NEW Supabase secret key after revoking any exposed key.'
    Write-Host 'Input is hidden. The key is not saved to files or command history.'
    $secureKey = Read-Host 'Supabase secret key' -AsSecureString
    $env:SUPABASE_SECRET_KEY = [System.Net.NetworkCredential]::new('', $secureKey).Password
  }
  if ([string]::IsNullOrWhiteSpace($env:SUPABASE_SECRET_KEY) -or -not $env:SUPABASE_SECRET_KEY.StartsWith('sb_secret_')) {
    throw 'A modern sb_secret_ server key is required. Never use a publishable key.'
  }
  $env:PORT = [string]$Port
  Write-Host "Starting local website at http://127.0.0.1:$Port"
  & $node (Join-Path $PSScriptRoot 'serve.js')
  $exitCode = $LASTEXITCODE
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
} finally {
  $env:PORT = $oldPort
  $env:SUPABASE_SECRET_KEY = $oldSecret
  if ($null -ne $secureKey) { $secureKey.Dispose() }
  Remove-Variable oldSecret -ErrorAction SilentlyContinue
}
exit $exitCode
