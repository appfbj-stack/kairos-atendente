#!/usr/bin/env bash
# Rollback rápido do Kairós Atendente para as imagens :rollback salvas no último deploy.

set -euo pipefail

APP_DIR="/opt/kairos-atendente"
cd "$APP_DIR"

echo "=== RESTAURANDO IMAGENS :rollback ==="
docker image inspect kairos-atendente-backend:rollback >/dev/null 2>&1 || { echo "ERRO: imagem kairos-atendente-backend:rollback não encontrada."; exit 1; }
docker image inspect kairos-atendente-frontend:rollback >/dev/null 2>&1 || { echo "ERRO: imagem kairos-atendente-frontend:rollback não encontrada."; exit 1; }

docker tag kairos-atendente-backend:rollback kairos-atendente-backend:latest
docker tag kairos-atendente-frontend:rollback kairos-atendente-frontend:latest

echo "=== REINICIANDO backend + frontend SEM REBUILD ==="
docker compose up -d --no-build backend frontend

echo "=== VERIFICANDO HEALTH CHECK ==="
for i in $(seq 1 15); do
  if curl -fsS http://127.0.0.1:3251/health | grep -q '"status":"ok"'; then
    curl -fsS http://127.0.0.1:3251/health
    echo ""
    echo "=== ROLLBACK CONCLUÍDO COM SUCESSO ==="
    exit 0
  fi
  sleep 2
done

echo "ERRO: health check falhou após rollback."
exit 1
