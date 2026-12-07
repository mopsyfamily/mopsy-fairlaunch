# Puts the ATTESTER key from its Foundry keystore into Vercel as a sensitive variable without ever showing it.
# cast asks for the keystore password (hidden). The key stays in memory, is checked against the expected address,
# and goes to `vercel env add` on stdin. -DryRun stops after the address check (sends nothing).
# Production only: the target is fixed (no parameter), because the mainnet vault trusts this key and it must never
# reach Preview. For a real run, start in a folder linked to the Vercel project (see docs/V2-ROLES-99901.md).
[CmdletBinding(PositionalBinding = $false)]
param(
  [string]$Account = 'mopsy-v2-attester',
  [string]$Expected = '0x7A1D27B222e43b71651BC4AfA85165AcD7FB126E',
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$out = (cast wallet decrypt-keystore $Account) -join "`n"
if ($LASTEXITCODE -ne 0) { throw "keystore $Account did not open (wrong password?)" }
$m = [regex]::Match($out, '0x[0-9a-fA-F]{64}')
$out = $null
if (-not $m.Success) { throw 'cast printed no key' }
$env:MOPSY_ATTESTER_KEY = $m.Value
$env:MOPSY_EXPECTED = $Expected
$env:MOPSY_WEB = (Resolve-Path (Join-Path $PSScriptRoot '..\web')).Path
$env:MOPSY_DRY = if ($DryRun) { '1' } else { '0' }
try { node (Join-Path $PSScriptRoot 'vercel-attester.cjs'); if ($LASTEXITCODE -ne 0) { throw 'stopped' } }
finally { Remove-Item Env:MOPSY_ATTESTER_KEY -ErrorAction SilentlyContinue; $m = $null }
