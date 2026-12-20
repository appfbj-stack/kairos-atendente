$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

Write-Host "=== 1. VERIFICANDO ARQUIVOS .ENV RASTREADOS NO GIT ===" -ForegroundColor Cyan
$trackedEnv = git ls-files | Where-Object { $_ -match '(^|/)\.env($|\.)' -and $_ -notmatch '\.env\.example$' }
if ($trackedEnv) {
  Write-Host "ERRO: Arquivo .env rastreado no Git: $trackedEnv" -ForegroundColor Red
  exit 1
}
Write-Host "OK: nenhum arquivo .env sensivel rastreado." -ForegroundColor Green

Write-Host "`n=== 2. BACKEND: TYPECHECK ===" -ForegroundColor Cyan
npm --prefix "$repoRoot\backend" run typecheck
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`n=== 3. BACKEND: TESTES AUTOMATIZADOS ===" -ForegroundColor Cyan
npm --prefix "$repoRoot\backend" test
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`n=== 4. BACKEND: BUILD ===" -ForegroundColor Cyan
npm --prefix "$repoRoot\backend" run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`n=== 5. FRONTEND: TYPECHECK ===" -ForegroundColor Cyan
npm --prefix "$repoRoot\frontend" run typecheck
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`n=== 6. FRONTEND: BUILD ===" -ForegroundColor Cyan
npm --prefix "$repoRoot\frontend" run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`n==========================================" -ForegroundColor Green
Write-Host "  ALL PRE-DEPLOY CHECKS PASSED (PRONTO!)  " -ForegroundColor Green
Write-Host "==========================================" -ForegroundColor Green
