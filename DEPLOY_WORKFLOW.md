# Fluxo Seguro de Atualizações — Kairós Atendente

Este guia garante que nenhuma atualização seja enviada direto para produção com clientes usando sem antes passar por testes, backup automático e plano de rollback.

## 1. Regra de Branches
- **`develop`** — Branch de trabalho e testes (sempre comece aqui).
- **`main`** — Espelho fiel do que está **em produção** na VPS (`https://atendente.kairostecnologia.cloud`).

## 2. Passo a Passo para Qualquer Atualização
1. Faça as mudanças sempre na branch **`develop`**:
   ```powershell
   git checkout develop
   ```
2. Rode a bateria local completa antes de subir:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\test-before-deploy.ps1
   ```
   Ela valida: ausência de `.env` rastreado, typecheck, todos os testes do backend, build do backend, typecheck e build do frontend.
3. Faça commit e push em `develop`, e confira o CI verde no GitHub Actions (`.github/workflows/ci.yml`).
4. Só depois de tudo verde, faça o merge de `develop` em `main` e envie `main`:
   ```powershell
   git checkout main
   git merge --ff-only develop
   git push origin main
   git checkout develop
   ```
5. Na VPS, execute o deploy seguro (faz backup do banco, salva tag `:rollback`, aplica schema idempotente, sobe apenas `backend` e `frontend`, espera health check e roda smoke tests `200`/`401`):
   ```bash
   bash /opt/kairos-atendente/scripts/deploy-prod.sh
   ```

## 3. Rollback de Emergência (voltar em segundos)
Se alguma atualização apresentar problema após o deploy:
```bash
bash /opt/kairos-atendente/scripts/rollback-prod.sh
```
Isso restaura imediatamente as imagens `:rollback` salvas antes do último deploy, sem precisar recompilar.

## 4. Restaurar Backup do Banco (se necessário)
Os 14 backups mais recentes ficam em `/root/backups/kairos-atendente/` (permissão `600`):
```bash
ls -lh /root/backups/kairos-atendente/
# Exemplo de restauração:
gunzip -c /root/backups/kairos-atendente/db-pre-AAAA-MM-DD-HHMMSS.sql.gz | docker exec -i kairos-vendedor-pg psql -U vendedor -d kairos_vendedor
```
