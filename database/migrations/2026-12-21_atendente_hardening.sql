-- ==============================================================================
-- Kairós Atendente — hardening (2026-12-21)
-- Aplicar com:  psql "$DATABASE_URL" -f database/migrations/2026-12-21_atendente_hardening.sql
-- Idempotente: pode rodar mais de uma vez.
-- ==============================================================================

-- 1) Segredo de webhook por loja (AES-256-GCM) ---------------------------------
ALTER TABLE stores ADD COLUMN IF NOT EXISTS webhook_secret_enc TEXT;

-- 2) Soft-delete de loja (preserva pedidos/produtos/conversas) ----------------
ALTER TABLE stores ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_stores_deleted ON stores(deleted_at);

-- 3) Único provider de WhatsApp: WAHA ----------------------------------------
ALTER TABLE stores ALTER COLUMN whatsapp_provider SET DEFAULT 'waha';
UPDATE stores
   SET whatsapp_provider = 'waha'
 WHERE whatsapp_provider IS DISTINCT FROM 'waha';

-- 3b) Coluna do token uazapi/orkesio (provider removido do produto) ----------
ALTER TABLE stores DROP COLUMN IF EXISTS whatsapp_token_enc;

-- 4) E-mail do lojista único por loja (antes era global) ---------------------
--    Antes de criar o índice, garante que não há duplicidade que o faria falhar.
DO $$
DECLARE
  dupes TEXT;
BEGIN
  SELECT string_agg(dup, ', ') INTO dupes FROM (
    SELECT store_id::text || ' / ' || email AS dup
    FROM store_users
    GROUP BY store_id, email
    HAVING COUNT(*) > 1
  ) d;
  IF dupes IS NOT NULL THEN
    RAISE EXCEPTION 'store_users duplicado por (store_id, email): %', dupes;
  END IF;
END $$;

ALTER TABLE store_users DROP CONSTRAINT IF EXISTS store_users_email_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_store_users_store_email ON store_users(store_id, email);
CREATE INDEX IF NOT EXISTS idx_store_users_email ON store_users(email);
