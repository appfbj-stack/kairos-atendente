import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { pool } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { checkStoreMessageAllowance, getStoreImageLimit } from '../services/caktoService.js';
import {
  buildEvogoWebhookUrl,
  ensureSessionAndGetQr,
  getConnectionStatus,
  updateSessionWebhook,
  type WhatsAppProvider,
} from '../services/whatsappGateway.js';
import { decryptSecret, encryptSecret, generateWebhookSecret, sanitizePhone } from '../utils/crypto.js';
import { cleanupUnusedStoreUpload, countAndPruneStoreUploads } from './uploads.js';

const updateStoreSchema = z.object({
  name: z.string().min(2).max(140).optional(),
  niche: z.string().min(2).max(40).optional(),
  logoUrl: z.string().max(1000).nullable().optional(),
  primaryColor: z.string().max(20).optional(),
  address: z.string().max(500).nullable().optional(),
  businessHours: z.string().max(160).nullable().optional(),
  instagramUrl: z.string().max(300).nullable().optional(),
  deliveryFee: z
    .object({
      type: z.enum(['fixed', 'neighborhood']),
      amount: z.number().min(0).optional(),
      default_amount: z.number().min(0).optional(),
      fees: z.record(z.string(), z.number().min(0)).optional(),
    })
    .optional(),
  pixProvider: z.enum(['mock', 'mercadopago', 'asaas']).optional(),
  pixApiKey: z.string().max(500).optional(),
  whatsappProvider: z.enum(['waha', 'evogo']).optional(),
  aiEnabled: z.boolean().optional(),
  ownerPhone: z.string().min(10).max(25).optional(),
  /** Instruções extras do lojista (ex.: roteamento de links do menu). */
  agentInstructions: z.string().max(4000).optional(),
  /** Mensagem do primeiro contato (ex.: menu de links da empresa). */
  welcomeMessage: z.string().max(2000).optional(),
});

/** URL do webhook de WhatsApp (o segredo vai em header, não na URL). */
function buildWebhookUrl(): string {
  return `${config.publicAppUrl}/api/webhooks/whatsapp`;
}


export async function storeRoutes(app: FastifyInstance): Promise<void> {
  /** Lista pública dos 12 templates de nicho */
  app.get('/api/niches', async (_req, reply) => {
    const res = await pool.query(
      `SELECT niche, display_name, icon, variation_hint FROM niche_templates ORDER BY display_name ASC`,
    );
    return reply.send({ niches: res.rows });
  });

  /** Dados da loja autenticada (nunca expõe pix_api_key em texto puro) */
  app.get('/api/store', { preHandler: requireAuth }, async (req, reply) => {
    const res = await pool.query(
      `SELECT id, slug, name, niche, logo_url, primary_color, address, business_hours,
              instagram_url, delivery_fee, pix_provider,
              (pix_api_key_enc IS NOT NULL) AS pix_key_configured,
              whatsapp_provider, (webhook_secret_enc IS NOT NULL) AS webhook_secret_configured,
              evolution_instance, ai_enabled, owner_phone, agent_instructions, welcome_message,
              created_at, updated_at
       FROM stores
       WHERE id = $1
         AND deleted_at IS NULL
       LIMIT 1`,
      [req.auth!.storeId],
    );
    if (!res.rows.length) {
      return reply.code(404).send({ error: 'not_found', message: 'Loja não encontrada.' });
    }
    return reply.send({ store: res.rows[0] });
  });

  /** Atualiza configurações da loja do lojista autenticado */
  app.put('/api/store', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = updateStoreSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const d = parsed.data;
    const fields: string[] = [];
    const values: unknown[] = [];
    let i = 1;

    const add = (col: string, val: unknown) => {
      fields.push(`${col} = $${i++}`);
      values.push(val);
    };

    if (d.name !== undefined) add('name', d.name.trim());
    if (d.niche !== undefined) add('niche', d.niche);
    if (d.logoUrl !== undefined) add('logo_url', d.logoUrl);
    if (d.primaryColor !== undefined) add('primary_color', d.primaryColor);
    if (d.address !== undefined) add('address', d.address);
    if (d.businessHours !== undefined) add('business_hours', d.businessHours);
    if (d.instagramUrl !== undefined) add('instagram_url', d.instagramUrl);
    if (d.deliveryFee !== undefined) add('delivery_fee', JSON.stringify(d.deliveryFee));
    if (d.pixProvider !== undefined) add('pix_provider', d.pixProvider);
    if (d.pixApiKey && d.pixApiKey.trim()) add('pix_api_key_enc', encryptSecret(d.pixApiKey.trim()));
    if (d.whatsappProvider !== undefined) add('whatsapp_provider', d.whatsappProvider);
    if (d.aiEnabled !== undefined) add('ai_enabled', d.aiEnabled);
    if (d.ownerPhone !== undefined) add('owner_phone', sanitizePhone(d.ownerPhone));
    if (d.agentInstructions !== undefined) {
      add('agent_instructions', d.agentInstructions.trim() || null);
    }
    if (d.welcomeMessage !== undefined) {
      add('welcome_message', d.welcomeMessage.trim() || null);
    }

    if (!fields.length) {
      return reply.code(400).send({ error: 'empty_update', message: 'Nenhum campo para atualizar.' });
    }

    let oldLogoUrl: string | null = null;
    if (d.logoUrl !== undefined) {
      const prevRes = await pool.query(
        `SELECT logo_url FROM stores WHERE id = $1 LIMIT 1`,
        [req.auth!.storeId],
      );
      oldLogoUrl = (prevRes.rows[0]?.logo_url as string | null) ?? null;
    }

    fields.push(`updated_at = NOW()`);
    values.push(req.auth!.storeId);

    const res = await pool.query(
      `UPDATE stores SET ${fields.join(', ')} WHERE id = $${i}
         AND deleted_at IS NULL
       RETURNING id, slug, name, niche, logo_url, primary_color, address, business_hours,
                 instagram_url, delivery_fee, pix_provider,
                 (pix_api_key_enc IS NOT NULL) AS pix_key_configured,
                 whatsapp_provider, (webhook_secret_enc IS NOT NULL) AS webhook_secret_configured,
                 evolution_instance, ai_enabled, owner_phone, agent_instructions, welcome_message,
                 updated_at`,
      values,
    );

    if (d.logoUrl !== undefined && oldLogoUrl && oldLogoUrl !== d.logoUrl) {
      void cleanupUnusedStoreUpload(req.auth!.storeId, oldLogoUrl);
    }

    return reply.send({ store: res.rows[0] });
  });

  /** Gera QR Code para conectar o WhatsApp da loja (WAHA ou Evolution Go) */
  app.post(
    '/api/store/whatsapp/qr',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const res = await pool.query(
        `SELECT slug, evolution_instance, whatsapp_provider, webhook_secret_enc, is_unlimited
         FROM stores WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
        [req.auth!.storeId],
      );
      if (!res.rows.length) {
        return reply.code(404).send({ error: 'not_found', message: 'Loja não encontrada.' });
      }

      const row = res.rows[0];
      const provider: WhatsAppProvider = row.whatsapp_provider === 'evogo' ? 'evogo' : 'waha';
      const instanceName = row.evolution_instance || `loja_${String(row.slug).replace(/-/g, '_')}`;
      let secret = decryptSecret(row.webhook_secret_enc as string | null);
      if (provider === 'evogo' && !secret) {
        secret = generateWebhookSecret();
        await pool.query(
          `UPDATE stores SET webhook_secret_enc = $1, updated_at = NOW() WHERE id = $2`,
          [encryptSecret(secret), req.auth!.storeId],
        );
      }
      const webhookUrl = buildWebhookUrl();

      const qr = await ensureSessionAndGetQr(instanceName, webhookUrl, secret, provider);
      return reply.send({ provider, instance: instanceName, ...qr });
    },
  );

  /** Consulta o status em tempo real da conexão WhatsApp da loja */
  app.get('/api/store/whatsapp/status', { preHandler: requireAuth }, async (req, reply) => {
    const res = await pool.query(
      `SELECT slug, evolution_instance, whatsapp_provider, is_unlimited
       FROM stores WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
      [req.auth!.storeId],
    );
    if (!res.rows.length) {
      return reply.code(404).send({ error: 'not_found', message: 'Loja não encontrada.' });
    }
    const row = res.rows[0];
    const provider: WhatsAppProvider = row.whatsapp_provider === 'evogo' ? 'evogo' : 'waha';
    const instanceName = row.evolution_instance || `loja_${String(row.slug).replace(/-/g, '_')}`;
    const status = await getConnectionStatus(instanceName, provider);
    return reply.send({ provider, instance: instanceName, ...status });
  });

  /** Segredo do webhook da loja + URL a configurar no gateway */
  app.get('/api/store/whatsapp/webhook', { preHandler: requireAuth }, async (req, reply) => {
    const res = await pool.query(
      `SELECT slug, evolution_instance, whatsapp_provider, webhook_secret_enc
       FROM stores WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
      [req.auth!.storeId],
    );
    if (!res.rows.length) {
      return reply.code(404).send({ error: 'not_found', message: 'Loja não encontrada.' });
    }
    const row = res.rows[0];
    const provider: WhatsAppProvider = row.whatsapp_provider === 'evogo' ? 'evogo' : 'waha';
    const instanceName = row.evolution_instance || `loja_${String(row.slug).replace(/-/g, '_')}`;
    const secret = decryptSecret(row.webhook_secret_enc as string | null);
    const webhookUrl =
      provider === 'evogo'
        ? buildEvogoWebhookUrl(buildWebhookUrl(), instanceName, secret)
        : buildWebhookUrl();
    return reply.send({
      provider,
      instance: instanceName,
      webhookUrl,
      secret: secret ?? null,
      header: provider === 'evogo' ? 'query:secret' : 'x-webhook-secret',
      configured: Boolean(secret),
    });
  });

  /**
   * Gera um novo segredo de webhook da loja e reaplica no gateway ativo (WAHA ou Evolution Go).
   */
  app.post(
    '/api/store/whatsapp/webhook/rotate',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 5, timeWindow: '10 minutes' } },
    },
    async (req, reply) => {
      const res = await pool.query(
        `SELECT slug, evolution_instance, whatsapp_provider FROM stores WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
        [req.auth!.storeId],
      );
      if (!res.rows.length) {
        return reply.code(404).send({ error: 'not_found', message: 'Loja não encontrada.' });
      }
      const row = res.rows[0];
      const provider: WhatsAppProvider = row.whatsapp_provider === 'evogo' ? 'evogo' : 'waha';
      const instanceName = row.evolution_instance || `loja_${String(row.slug).replace(/-/g, '_')}`;
      const secret = generateWebhookSecret();

      await pool.query(
        `UPDATE stores SET webhook_secret_enc = $1, updated_at = NOW() WHERE id = $2`,
        [encryptSecret(secret), req.auth!.storeId],
      );

      const applied = await updateSessionWebhook(instanceName, buildWebhookUrl(), secret, provider);
      return reply.send({
        ok: true,
        provider,
        instance: instanceName,
        webhookUrl:
          provider === 'evogo'
            ? buildEvogoWebhookUrl(buildWebhookUrl(), instanceName, secret)
            : buildWebhookUrl(),
        secret,
        header: provider === 'evogo' ? 'query:secret' : 'x-webhook-secret',
        appliedToGateway: applied,
      });
    },
  );

  /** Consumo de mensagens, armazenamento e (somente Master) tokens/custo real */
  app.get('/api/store/usage', { preHandler: requireAuth }, async (req, reply) => {
    const isMaster = req.auth!.role === 'superadmin';
    const [storeRes, aggRes, recentRes, convCountRes, fbCountRes, imagesUsed] = await Promise.all([
      pool.query(
        `SELECT plan_slug, monthly_message_limit, messages_used_cycle, is_unlimited, plan_status, plan_period_end
         FROM stores
         WHERE id = $1
         LIMIT 1`,
        [req.auth!.storeId],
      ),
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE created_at >= DATE_TRUNC('day', NOW() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo')::int AS today_calls,
           COALESCE(SUM(prompt_tokens) FILTER (WHERE created_at >= DATE_TRUNC('day', NOW() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'), 0)::int AS today_prompt_tokens,
           COALESCE(SUM(completion_tokens) FILTER (WHERE created_at >= DATE_TRUNC('day', NOW() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'), 0)::int AS today_completion_tokens,
           COALESCE(SUM(total_tokens) FILTER (WHERE created_at >= DATE_TRUNC('day', NOW() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'), 0)::int AS today_total_tokens,
           COALESCE(SUM(cost_usd) FILTER (WHERE created_at >= DATE_TRUNC('day', NOW() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'), 0)::float8 AS today_cost_usd,
           COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int AS month_calls,
           COALESCE(SUM(prompt_tokens) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days'), 0)::int AS month_prompt_tokens,
           COALESCE(SUM(completion_tokens) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days'), 0)::int AS month_completion_tokens,
           COALESCE(SUM(total_tokens) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days'), 0)::int AS month_total_tokens,
           COALESCE(SUM(cost_usd) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days'), 0)::float8 AS month_cost_usd,
           COUNT(*)::int AS all_calls,
           COALESCE(SUM(prompt_tokens), 0)::int AS all_prompt_tokens,
           COALESCE(SUM(completion_tokens), 0)::int AS all_completion_tokens,
           COALESCE(SUM(total_tokens), 0)::int AS all_total_tokens,
           COALESCE(SUM(cost_usd), 0)::float8 AS all_cost_usd
         FROM ai_usage_logs
         WHERE store_id = $1`,
        [req.auth!.storeId],
      ),
      pool.query(
        `SELECT id, customer_phone, model, prompt_tokens, completion_tokens, total_tokens,
                cost_usd::float8 AS cost_usd, created_at
         FROM ai_usage_logs
         WHERE store_id = $1
         ORDER BY created_at DESC
         LIMIT 10`,
        [req.auth!.storeId],
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total FROM conversations WHERE store_id = $1`,
        [req.auth!.storeId],
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total FROM store_feedbacks WHERE store_id = $1`,
        [req.auth!.storeId],
      ),
      countAndPruneStoreUploads(req.auth!.storeId),
    ]);

    const sRow = storeRes.rows[0] ?? {};
    const isUnlimited = Boolean(sRow.is_unlimited);
    const messagesUsed = Number(sRow.messages_used_cycle) || 0;
    const messageLimit = isUnlimited ? null : (Number(sRow.monthly_message_limit) || 0);
    const remainingMessages = isUnlimited ? null : Math.max(0, (messageLimit ?? 0) - messagesUsed);
    const allowance = checkStoreMessageAllowance(sRow);
    const daysRemaining =
      !isUnlimited && sRow.plan_period_end
        ? Math.max(
            0,
            Math.ceil((new Date(String(sRow.plan_period_end)).getTime() - Date.now()) / 86_400_000),
          )
        : null;
    const imageLimit = isMaster
      ? null
      : getStoreImageLimit(sRow.plan_slug as string | undefined, isUnlimited);

    const r = aggRes.rows[0] ?? {};
    const basePayload = {
      isMaster,
      limitMode: isUnlimited ? 'unlimited' : 'capped',
      plan: {
        slug: String(sRow.plan_slug || (isUnlimited ? 'ilimitado' : 'trial')),
        isUnlimited,
        status: String(sRow.plan_status || 'active'),
        messagesUsed,
        messageLimit,
        remainingMessages,
        periodEnd: sRow.plan_period_end ?? null,
        blocked: !allowance.allowed,
        blockReason: allowance.allowed ? null : (allowance.reason ?? 'limit_reached'),
        daysRemaining,
        hasFeedback: (Number(fbCountRes.rows[0]?.total) || 0) > 0,
      },
      messages: {
        today: Number(r.today_calls) || 0,
        last30Days: Number(r.month_calls) || 0,
        allTime: Number(r.all_calls) || 0,
        conversationsTotal: Number(convCountRes.rows[0]?.total) || 0,
      },
      storage: {
        imagesUsed,
        imageLimit,
        remainingImages: imageLimit === null ? null : Math.max(0, imageLimit - imagesUsed),
      },
      countingRule: '1 resposta da IA = 1 mensagem (cada rodada extra de ferramenta também conta)',
      recentMessages: recentRes.rows.map((row) => ({
        id: row.id,
        customer_phone: row.customer_phone,
        created_at: row.created_at,
      })),
    };

    if (!isMaster) {
      return reply.send(basePayload);
    }

    return reply.send({
      ...basePayload,
      activeModel: config.openRouterModel,
      fallbackModel: config.openRouterFallbackModel,
      usdToBrl: 5.8,
      today: {
        calls: Number(r.today_calls) || 0,
        promptTokens: Number(r.today_prompt_tokens) || 0,
        completionTokens: Number(r.today_completion_tokens) || 0,
        totalTokens: Number(r.today_total_tokens) || 0,
        costUsd: Number(r.today_cost_usd) || 0,
      },
      month: {
        calls: Number(r.month_calls) || 0,
        promptTokens: Number(r.month_prompt_tokens) || 0,
        completionTokens: Number(r.month_completion_tokens) || 0,
        totalTokens: Number(r.month_total_tokens) || 0,
        costUsd: Number(r.month_cost_usd) || 0,
      },
      allTime: {
        calls: Number(r.all_calls) || 0,
        promptTokens: Number(r.all_prompt_tokens) || 0,
        completionTokens: Number(r.all_completion_tokens) || 0,
        totalTokens: Number(r.all_total_tokens) || 0,
        costUsd: Number(r.all_cost_usd) || 0,
      },
      recent: recentRes.rows,
    });
  });

  /** Envio de feedback da loja (ex.: ao encerrar o teste grátis de 10 dias) */
  app.post(
    '/api/store/feedback',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 5, timeWindow: '15 minutes' } },
    },
    async (req, reply) => {
    const schema = z.object({
      rating: z.number().int().min(1).max(5),
      comment: z.string().max(1000).nullable().optional(),
      context: z.string().max(40).default('trial_expired'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', message: 'Selecione uma nota de 1 a 5 estrelas.' });
    }
    const { rating, comment, context } = parsed.data;
    const res = await pool.query(
      `INSERT INTO store_feedbacks (store_id, rating, comment, context)
       VALUES ($1, $2, $3, $4)
       RETURNING id, store_id, rating, comment, context, created_at`,
      [req.auth!.storeId, rating, comment?.trim() || null, context],
    );
    return reply.code(201).send({ ok: true, feedback: res.rows[0] });
  });
}
