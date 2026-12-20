import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { pool, withTransaction } from '../db/pool.js';
import {
  buildPrefilledCheckoutUrl,
  getAtendentePlansCatalog,
  parseCaktoEvent,
  resolvePlanFromCaktoEvent,
  verifyCaktoAuth,
} from '../services/caktoService.js';
import { sendText, type WhatsAppProvider } from '../services/whatsappGateway.js';
import { decryptSecret, verifyJwt } from '../utils/crypto.js';

export async function caktoRoutes(app: FastifyInstance): Promise<void> {
  /** Catálogo público dos 3 planos mensais com links Cakto (pré-preenchido se logado) */
  app.get('/api/plans', async (req, reply) => {
    let prefill: { email?: string | null; name?: string | null; phone?: string | null } | null = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const auth = verifyJwt(authHeader.slice(7).trim());
        const userRes = await pool.query(
          `SELECT u.email, u.name, s.owner_phone
           FROM store_users u
           JOIN stores s ON s.id = u.store_id
           WHERE u.id = $1
           LIMIT 1`,
          [auth.userId],
        );
        if (userRes.rows.length) {
          prefill = {
            email: userRes.rows[0].email as string,
            name: userRes.rows[0].name as string,
            phone: userRes.rows[0].owner_phone as string,
          };
        }
      } catch {
        // Token inválido ou expirado: segue com catálogo público sem pré-preenchimento
      }
    }

    const catalog = getAtendentePlansCatalog();
    const plans = catalog.map((plan) => ({
      slug: plan.slug,
      name: plan.name,
      tagline: plan.tagline,
      priceMonthly: plan.priceMonthly,
      priceCents: plan.priceCents,
      messagesPerMonth: plan.messagesPerMonth,
      maxImages: plan.maxImages,
      popular: plan.popular,
      badge: plan.badge,
      features: plan.features,
      checkoutUrl: buildPrefilledCheckoutUrl(plan.checkoutUrl, prefill),
      caktoConfigured: Boolean(plan.checkoutUrl),
    }));

    return reply.send({
      provider: 'cakto',
      trialMessages: config.trialMessageLimit,
      trialDays: config.trialDays,
      salesWhatsappPhone: config.salesWhatsappPhone,
      plans,
    });
  });

  /** Webhook idempotente da Cakto (fail-closed) — libera/renova ou bloqueia loja automaticamente */
  app.post('/api/webhooks/cakto', async (req, reply) => {
    const rawBody =
      typeof (req as unknown as { rawBody?: string }).rawBody === 'string'
        ? (req as unknown as { rawBody: string }).rawBody
        : JSON.stringify(req.body ?? {});
    const q = req.query as Record<string, unknown> | undefined;
    const querySecret = typeof q?.secret === 'string' ? q.secret : undefined;

    const authCheck = verifyCaktoAuth(
      rawBody,
      req.headers as Record<string, unknown>,
      req.body,
      querySecret,
      config.caktoWebhookSecret,
    );
    if (!authCheck.valid) {
      return reply.code(401).send({ error: 'invalid_signature', reason: authCheck.reason });
    }

    const event = parseCaktoEvent(rawBody, req.body);
    if (!event) {
      return reply.code(400).send({ error: 'invalid_payload' });
    }

    const result = await withTransaction(async (client) => {
      const evRes = await client.query(
        `INSERT INTO cakto_webhook_events (event_id, event_type, signature_valid, payload)
         VALUES ($1, $2, TRUE, $3::jsonb)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING id`,
        [event.eventId, event.eventType, JSON.stringify(req.body ?? {})],
      );
      if (!evRes.rows.length) {
        return { duplicate: true as const };
      }

      let storeId: string | null = null;
      if (event.subscriptionId) {
        const subRes = await client.query(
          `SELECT store_id FROM cakto_subscriptions WHERE cakto_subscription_id = $1 LIMIT 1`,
          [event.subscriptionId],
        );
        storeId = (subRes.rows[0]?.store_id as string | undefined) ?? null;
      }

      if (!storeId && event.customerEmail) {
        const userRes = await client.query(
          `SELECT store_id FROM store_users WHERE LOWER(email) = $1 LIMIT 1`,
          [event.customerEmail],
        );
        storeId = (userRes.rows[0]?.store_id as string | undefined) ?? null;
      }

      if (!storeId) {
        return { duplicate: false as const, ignored: 'store_not_found' as const };
      }

      const storeRes = await client.query(
        `SELECT id, name, owner_phone, evolution_instance, whatsapp_provider, whatsapp_token_enc, is_unlimited
         FROM stores
         WHERE id = $1
         LIMIT 1`,
        [storeId],
      );
      if (!storeRes.rows.length) {
        return { duplicate: false as const, ignored: 'store_not_found' as const };
      }
      const store = storeRes.rows[0];

      if (event.action === 'activate') {
        const catalog = getAtendentePlansCatalog();
        const plan = resolvePlanFromCaktoEvent(catalog, event);
        if (!plan) {
          return { duplicate: false as const, ignored: 'plan_not_matched' as const };
        }
        const periodEnd = event.currentPeriodEnd ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

        await client.query(
          `INSERT INTO cakto_subscriptions
             (store_id, plan_slug, cakto_customer_id, cakto_subscription_id, cakto_product_id, cakto_offer_id, payment_method, status, current_period_end, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, NOW())
           ON CONFLICT (store_id) DO UPDATE SET
             plan_slug = EXCLUDED.plan_slug,
             cakto_customer_id = COALESCE(EXCLUDED.cakto_customer_id, cakto_subscriptions.cakto_customer_id),
             cakto_subscription_id = COALESCE(EXCLUDED.cakto_subscription_id, cakto_subscriptions.cakto_subscription_id),
             cakto_product_id = COALESCE(EXCLUDED.cakto_product_id, cakto_subscriptions.cakto_product_id),
             cakto_offer_id = COALESCE(EXCLUDED.cakto_offer_id, cakto_subscriptions.cakto_offer_id),
             payment_method = COALESCE(EXCLUDED.payment_method, cakto_subscriptions.payment_method),
             status = 'active',
             current_period_end = EXCLUDED.current_period_end,
             updated_at = NOW()`,
          [
            storeId,
            plan.slug,
            event.customerId,
            event.subscriptionId,
            event.productId ?? plan.caktoProductId,
            event.offerId ?? plan.caktoOfferId,
            event.paymentMethod,
            periodEnd.toISOString(),
          ],
        );

        await client.query(
          `UPDATE stores
           SET plan_slug = $1,
               monthly_message_limit = $2,
               messages_used_cycle = 0,
               plan_status = 'active',
               plan_period_end = $3,
               limit_notified_at = NULL,
               ai_enabled = TRUE,
               updated_at = NOW()
           WHERE id = $4 AND is_unlimited = FALSE`,
          [plan.slug, plan.messagesPerMonth, periodEnd.toISOString(), storeId],
        );

        return {
          duplicate: false as const,
          action: 'activated' as const,
          plan,
          store,
        };
      }

      if (event.action === 'cancel' || event.action === 'refund') {
        await client.query(
          `UPDATE cakto_subscriptions SET status = 'canceled', updated_at = NOW() WHERE store_id = $1`,
          [storeId],
        );
        await client.query(
          `UPDATE stores
           SET plan_status = 'canceled', ai_enabled = FALSE, updated_at = NOW()
           WHERE id = $1 AND is_unlimited = FALSE`,
          [storeId],
        );
        return { duplicate: false as const, action: 'canceled' as const };
      }

      if (event.action === 'mark_late' || event.action === 'pause') {
        await client.query(
          `UPDATE cakto_subscriptions SET status = 'past_due', updated_at = NOW() WHERE store_id = $1`,
          [storeId],
        );
        await client.query(
          `UPDATE stores
           SET plan_status = 'past_due', updated_at = NOW()
           WHERE id = $1 AND is_unlimited = FALSE`,
          [storeId],
        );
        return { duplicate: false as const, action: 'past_due' as const };
      }

      return { duplicate: false as const, ignored: 'event_ignored' as const };
    });

    if ('action' in result && result.action === 'activated' && result.store && result.plan) {
      const s = result.store;
      const wp = (s.whatsapp_provider || config.whatsappProvider) as WhatsAppProvider;
      const instance = String(s.evolution_instance || 'default');
      const token = decryptSecret(s.whatsapp_token_enc as string | null);
      const msg =
        `✅ *Pagamento Confirmado — Kairós Atendente!*\n\n` +
        `Loja: *${s.name}*\n` +
        `Plano ativado: *${result.plan.name}*\n` +
        `Franquia liberada: *${result.plan.messagesPerMonth.toLocaleString('pt-BR')} mensagens/mês*\n\n` +
        `Sua IA já está ativa e atendendo no WhatsApp!\nPainel: ${config.publicAppUrl}/painel`;
      void sendText(wp, instance, String(s.owner_phone), msg, token, Boolean(s.is_unlimited));
    }

    return reply.send({
      ok: true,
      ...('plan' in result && result.plan
        ? { action: result.action, plan: result.plan.slug }
        : result),
    });
  });
}
