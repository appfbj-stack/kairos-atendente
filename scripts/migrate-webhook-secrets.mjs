#!/usr/bin/env node
/**
 * Kairós Atendente — migração do segredo de webhook para escopo por loja.
 *
 * O que faz:
 *   1. Gera um segredo exclusivo por loja (AES-256-GCM) para as lojas que ainda
 *      não têm (o formato é idêntico ao de `backend/src/utils/crypto.ts`).
 *   2. Reaplica o webhook na sessão WAHA de cada loja, com o segredo no header
 *      `x-webhook-secret` (customHeaders) em vez da query string.
 *      `PUT /api/sessions/:session` reinicia a sessão, mas preserva as
 *      credenciais — ou seja, NÃO exige novo pareamento do WhatsApp.
 *
 * Uso (dentro do container do backend, que tem `pg`):
 *   docker cp scripts/migrate-webhook-secrets.mjs kairos-vendedor-api:/app/
 *   docker exec kairos-vendedor-api node /app/migrate-webhook-secrets.mjs
 *
 * Flags:
 *   --dry-run   só mostra o que faria (não grava nem chama o WAHA)
 *   --rotate    gera um segredo novo para TODAS as lojas (padrão: só as que não têm)
 *
 * Variáveis de ambiente esperadas:
 *   DATABASE_URL, ENCRYPTION_KEY, WAHA_API_URL, WAHA_API_KEY, PUBLIC_APP_URL
 */

import crypto from 'node:crypto';
import pg from 'pg';

const DRY_RUN = process.argv.includes('--dry-run');
const ROTATE = process.argv.includes('--rotate');

const {
  DATABASE_URL,
  ENCRYPTION_KEY = '',
  WAHA_API_URL = 'http://waha:3000',
  WAHA_API_KEY = '',
  PUBLIC_APP_URL = 'https://atendente.kairostecnologia.cloud',
} = process.env;

if (!DATABASE_URL) {
  console.error('DATABASE_URL ausente.');
  process.exit(1);
}

function aesKey() {
  const clean = String(ENCRYPTION_KEY).replace(/[^a-fA-F0-9]/g, '');
  if (clean.length === 64) return Buffer.from(clean, 'hex');
  return crypto.createHash('sha256').update(String(ENCRYPTION_KEY)).digest();
}

function encryptSecret(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptSecret(encoded) {
  if (!encoded) return null;
  const parts = String(encoded).split(':');
  if (parts.length !== 3) return null;
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      aesKey(),
      Buffer.from(parts[0], 'hex'),
    );
    decipher.setAuthTag(Buffer.from(parts[1], 'hex'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(parts[2], 'hex')),
      decipher.final(),
    ]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

function generateSecret() {
  return crypto.randomBytes(24).toString('hex');
}

function wahaHeaders() {
  const h = { 'Content-Type': 'application/json' };
  if (WAHA_API_KEY) h['X-Api-Key'] = WAHA_API_KEY;
  return h;
}

async function applyWebhook(instanceName, secret) {
  const url = `${PUBLIC_APP_URL.replace(/\/+$/, '')}/api/webhooks/whatsapp`;
  const body = {
    config: {
      webhooks: [
        {
          url,
          events: ['message.any', 'session.status'],
          customHeaders: [{ name: 'x-webhook-secret', value: secret }],
        },
      ],
    },
  };
  const res = await fetch(`${WAHA_API_URL.replace(/\/+$/, '')}/api/sessions/${encodeURIComponent(instanceName)}`, {
    method: 'PUT',
    headers: wahaHeaders(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  }).catch(() => null);
  return Boolean(res && res.ok);
}

async function sessionStatus(instanceName) {
  const res = await fetch(`${WAHA_API_URL.replace(/\/+$/, '')}/api/sessions/${encodeURIComponent(instanceName)}`, {
    headers: wahaHeaders(),
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (!res || !res.ok) return 'DESCONHECIDA';
  const json = await res.json().catch(() => ({}));
  return String(json.status ?? 'DESCONHECIDA');
}

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 2 });

try {
  const res = await pool.query(
    `SELECT id, slug, name, evolution_instance, webhook_secret_enc, deleted_at
     FROM stores
     ORDER BY created_at ASC`,
  );

  console.log(`[migrate] lojas encontradas: ${res.rows.length}`);

  for (const store of res.rows) {
    const instance = store.evolution_instance || `loja_${String(store.slug).replace(/-/g, '_')}`;
    const hasSecret = Boolean(store.webhook_secret_enc);
    const deleted = Boolean(store.deleted_at);

    if (deleted) {
      console.log(`[migrate] ${store.slug}: loja removida (soft-delete) — ignorada.`);
      continue;
    }

    if (!hasSecret && !ROTATE) {
      console.log(`[migrate] ${store.slug}: sem segredo — será gerado.`);
    }

    if (DRY_RUN) {
      const status = await sessionStatus(instance);
      console.log(`[migrate] ${store.slug}: dry-run, sessão ${instance} = ${status}`);
      continue;
    }

    const secret = hasSecret && !ROTATE ? decryptSecret(store.webhook_secret_enc) : generateSecret();
    if (!secret) {
      console.log(`[migrate] ${store.slug}: segredo ilegível — pulando.`);
      continue;
    }

    if (!hasSecret || ROTATE) {
      await pool.query(`UPDATE stores SET webhook_secret_enc = $1, updated_at = NOW() WHERE id = $2`, [
        encryptSecret(secret),
        store.id,
      ]);
      console.log(`[migrate] ${store.slug}: segredo ${ROTATE ? 'rotacionado' : 'gerado'}.`);
    }

    const applied = await applyWebhook(instance, secret);
    const status = await sessionStatus(instance);
    console.log(
      `[migrate] ${store.slug}: sessão ${instance} = ${status}; webhook aplicado: ${applied ? 'SIM' : 'NAO'}`,
    );
  }
} finally {
  await pool.end();
}
