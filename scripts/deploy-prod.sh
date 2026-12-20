#!/usr/bin/env bash
# Deploy seguro e isolado do Kairós Atendente em produção (/opt/kairos-atendente).
# Fluxo:
#   1. Backup automático do PostgreSQL em /root/backups/kairos-atendente/ (mantém os últimos 14)
#   2. Snapshot (:rollback) das imagens Docker atuais
#   3. git pull --ff-only origin main
#   4. Schema SQL idempotente (database/schema.sql)
#   5. Build e restart isolado apenas de backend + frontend (sem tocar postgres/evolution nem outros apps)
#   6. Smoke tests automáticos (health, HTTPS, plans e webhooks fail-closed 401)

set -euo pipefail

APP_DIR="/opt/kairos-atendente"
BACKUP_DIR="/root/backups/kairos-atendente"
TS="$(date +%F-%H%M%S)"
PUBLIC_URL="https://atendente.kairostecnologia.cloud"

cd "$APP_DIR"

echo "=== 1. BACKUP AUTOMÁTICO DO POSTGRESQL ==="
mkdir -p "$BACKUP_DIR"
BACKUP_FILE="${BACKUP_DIR}/db-pre-${TS}.sql.gz"
docker exec kairos-vendedor-pg pg_dump -U vendedor kairos_vendedor | gzip > "$BACKUP_FILE"
chmod 600 "$BACKUP_FILE"
ls -lh "$BACKUP_FILE"
# Mantém apenas os 14 backups mais recentes para não encher o disco
ls -1t "${BACKUP_DIR}"/db-pre-*.sql.gz 2>/dev/null | tail -n +15 | xargs -r rm -f

echo "=== 2. TAG DE ROLLBACK DAS IMAGENS ATUAIS ==="
docker image inspect kairos-atendente-backend:latest >/dev/null 2>&1 && docker tag kairos-atendente-backend:latest kairos-atendente-backend:rollback || true
docker image inspect kairos-atendente-frontend:latest >/dev/null 2>&1 && docker tag kairos-atendente-frontend:latest kairos-atendente-frontend:rollback || true

echo "=== 3. ATUALIZANDO CÓDIGO (origin/main) ==="
git pull --ff-only origin main
git log --oneline -n 2

echo "=== 4. APLICANDO SCHEMA SQL IDEMPOTENTE ==="
docker exec -i kairos-vendedor-pg psql -U vendedor -d kairos_vendedor < "${APP_DIR}/database/schema.sql"

echo "=== 5. REBUILD & RESTART ISOLADO (backend + frontend) ==="
docker compose up -d --build backend frontend

echo "=== 6. AGUARDANDO HEALTH CHECK DA API ==="
HEALTH_OK=0
for i in $(seq 1 15); do
  if curl -fsS http://127.0.0.1:3251/health | grep -q '"status":"ok"'; then
    HEALTH_OK=1
    break
  fi
  sleep 2
done
if [ "$HEALTH_OK" != "1" ]; then
  echo "ERRO: backend não ficou saudável em 30s! Considere rodar: bash ${APP_DIR}/scripts/rollback-prod.sh"
  exit 1
fi
curl -fsS http://127.0.0.1:3251/health
echo ""

echo "=== 7. SMOKE TESTS DE PRODUÇÃO ==="
HOME_CODE=$(curl -sS -o /dev/null -w "%{http_code}" "${PUBLIC_URL}/")
PAINEL_CODE=$(curl -sS -o /dev/null -w "%{http_code}" "${PUBLIC_URL}/painel")
PLANS_CODE=$(curl -sS -o /dev/null -w "%{http_code}" "${PUBLIC_URL}/api/plans")
CAKTO_CODE=$(curl -sS -o /dev/null -w "%{http_code}" -X POST -H "Content-Type: application/json" -d '{"secret":"invalid"}' "${PUBLIC_URL}/api/webhooks/cakto")
WA_CODE=$(curl -sS -o /dev/null -w "%{http_code}" -X POST -H "Content-Type: application/json" -d '{"event":"message"}' "${PUBLIC_URL}/api/webhooks/whatsapp")
PIX_CODE=$(curl -sS -o /dev/null -w "%{http_code}" -X POST -H "Content-Type: application/json" -d '{"status":"paid"}' "${PUBLIC_URL}/api/webhooks/pix")

echo "HOME=${HOME_CODE} PAINEL=${PAINEL_CODE} PLANS=${PLANS_CODE} CAKTO_BAD=${CAKTO_CODE} WA_NOSEC=${WA_CODE} PIX_NOSEC=${PIX_CODE}"

if [ "$HOME_CODE" != "200" ] || [ "$PAINEL_CODE" != "200" ] || [ "$PLANS_CODE" != "200" ]; then
  echo "ERRO: Rota pública falhou! Para voltar versão anterior: bash ${APP_DIR}/scripts/rollback-prod.sh"
  exit 1
fi
if [ "$CAKTO_CODE" != "401" ] || [ "$WA_CODE" != "401" ] || [ "$PIX_CODE" != "401" ]; then
  echo "ERRO: Webhook não retornou 401 sem segredo válido!"
  exit 1
fi

echo "=== DEPLOY SEGURO CONCLUÍDO COM SUCESSO ==="
