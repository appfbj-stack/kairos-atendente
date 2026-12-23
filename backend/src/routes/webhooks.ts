import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { pool, withTransaction } from '../db/pool.js';
import { enqueueIncomingMessage } from '../services/aiAgent.js';
import { parsePixWebhook, type PixProviderName } from '../services/pixProvider.js';
import { decryptSecret, timingSafeSecretMatch } from '../utils/crypto.js';
import { extractSessionName, parseIncomingWebhookDetailed, sendText, type WhatsAppProvider } from '../services/whatsappGateway.js';

/** Lê o segredo do header nativo (preferido) ou da query string (legado). */
function readProvidedSecret(req: { headers: Record<string, unknown>; query: unknown }): string {
  const hdr = req.headers['x-webhook-secret'];
  if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
  const q = req.query as Record<string, unknown> | undefined;
  if (q && typeof q.secret === 'string' && q.secret.trim()) return q.secret.trim();
  return '';
}

/**
 * Autoriza o webhook de WhatsApp escopando por loja.
 *
 * Cada loja tem seu próprio segredo (AES-256-GCM no banco). O segredo global
 * legado só é aceito enquanto `WEBHOOK_ALLOW_LEGACY_GLOBAL_SECRET` estiver
 * ligado — é a janela de migração das sessões WAHA já criadas.
 */
export interface StoreWebhookAuthResult {
  authorized: boolean;
  activeProvider: WhatsAppProvider | null;
}

export async function resolveStoreWebhookAuth(
  sessionName: string,
  provided: string,
): Promise<StoreWebhookAuthResult> {
  if (!provided) return { authorized: false, activeProvider: null };

  const legacyAllowed =
    config.webhookAllowLegacyGlobalSecret &&
    Boolean(config.webhookSecret) &&
    timingSafeSecretMatch(provided, config.webhookSecret);

  if (!sessionName) {
    return { authorized: legacyAllowed, activeProvider: null };
  }

  const res = await pool.query(
    `SELECT webhook_secret_enc, whatsapp_provider
     FROM stores
     WHERE evolution_instance = $1
       AND deleted_at IS NULL
     LIMIT 1`,
    [sessionName],
  );
  if (!res.rows.length) {
    return { authorized: legacyAllowed, activeProvider: null };
  }

  const activeProvider: WhatsAppProvider =
    res.rows[0].whatsapp_provider === 'evogo' ? 'evogo' : 'waha';
  if (legacyAllowed) {
    return { authorized: true, activeProvider };
  }

  const own = decryptSecret(res.rows[0].webhook_secret_enc as string | null);
  if (!own) return { authorized: false, activeProvider: null };
  return { authorized: timingSafeSecretMatch(provided, own), activeProvider };
}

export async function authorizeStoreWebhook(sessionName: string, provided: string): Promise<boolean> {
  return (await resolveStoreWebhookAuth(sessionName, provided)).authorized;
}

export async function webhookRoutes(app: FastifyInstance): Promise<void> {
  /** Webhook do WhatsApp (WAHA ou Evolution Go) — fail-closed e com segredo por loja. */
  app.post(
    '/api/webhooks/whatsapp',
    { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const provided = readProvidedSecret(req);
      const sessionName = extractSessionName(req.body, req.query);
      const auth = await resolveStoreWebhookAuth(sessionName, provided);
      if (!auth.authorized) {
        return reply.code(401).send({ error: 'unauthorized' });
      }

      const q = req.query as Record<string, unknown> | undefined;
      const fallbackInstance =
        typeof q?.instance === 'string' && q.instance.trim() ? q.instance.trim() : undefined;
      const parsed = parseIncomingWebhookDetailed(req.body, fallbackInstance);

      if (parsed.message) {
        if (auth.activeProvider && parsed.message.provider !== auth.activeProvider) {
          console.info('[webhook] mensagem descartada', {
            motivo: 'provedor_inativo',
            recebido: parsed.message.provider,
            ativo: auth.activeProvider,
            instance: parsed.message.instance,
          });
          return reply.send({ ok: true, queued: false, motivo: 'provedor_inativo' });
        }

        console.info('[webhook] mensagem recebida', {
          provider: parsed.message.provider,
          session: parsed.message.instance,
          chatJid: parsed.message.chatJid,
          isLid: parsed.message.isLid,
          temTexto: Boolean(parsed.message.text),
          temMidia: Boolean(
            parsed.message.imageUrl ||
              parsed.message.audioUrl ||
              parsed.message.unreadableMedia,
          ),
        });
        enqueueIncomingMessage(parsed.message);
      } else {
        // Todo descarte fica registrado com o motivo: é o que permite
        // auditar "chegou mensagem e o bot não respondeu".
        console.info('[webhook] mensagem descartada', {
          motivo: parsed.reason,
          ...parsed.detail,
        });
      }

      return reply.send({ ok: true, queued: Boolean(parsed.message), motivo: parsed.reason });
    },
  );

  /**
   * Webhook Pix idempotente (Mercado Pago ou Asaas):
   * só atualiza se status != 'pago' e nunca processa o mesmo external_id duas vezes.
   */
  app.post(
    '/api/webhooks/pix',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (req, reply) => {
    const provided = readProvidedSecret(req);
    if (!timingSafeSecretMatch(provided, config.pixWebhookSecret)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const q = req.query as Record<string, unknown> | undefined;
    const provider = ((q?.provider as string) || config.pixProvider) as PixProviderName;

    // Em produção o mock não existe: recusar evita que um payload forjado
    // marque pedido como pago.
    if (provider === 'mock' && config.isProduction) {
      return reply.code(400).send({
        error: 'provider_disabled',
        message: 'Provedor Pix "mock" desativado em produção.',
      });
    }

    const normalized = parsePixWebhook(provider, req.body);

    if (!normalized) {
      return reply.code(400).send({ error: 'invalid_payload' });
    }

    const notifyData = await withTransaction(async (client) => {
      const evRes = await client.query(
        `INSERT INTO pix_webhook_events (provider, external_id, payload)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (external_id) DO NOTHING
         RETURNING id`,
        [provider, normalized.externalId, JSON.stringify(req.body ?? {})],
      );
      if (!evRes.rows.length) {
        return { duplicate: true as const };
      }

      if (normalized.status !== 'paid') {
        return { duplicate: false as const, updated: null };
      }

      const ordRes = await client.query(
        `UPDATE orders o
         SET status = 'pago', paid_at = NOW(), updated_at = NOW()
         FROM stores s
         WHERE s.id = o.store_id
           AND s.deleted_at IS NULL
           AND o.status <> 'pago'
           AND (
             ($1::text IS NOT NULL AND o.pix_payment_id = $1::text)
             OR ($2::uuid IS NOT NULL AND o.id = $2::uuid)
           )
         RETURNING o.id, o.customer_phone, o.customer_name, o.total, o.items,
                   o.delivery_type, o.delivery_address,
                   s.name AS store_name, s.owner_phone, s.evolution_instance, s.whatsapp_provider, s.is_unlimited`,
        [normalized.pixPaymentId, normalized.orderId],
      );

      if (!ordRes.rows.length) {
        return { duplicate: false as const, updated: null };
      }

      const ord = ordRes.rows[0];
      await client.query(
        `UPDATE pix_webhook_events SET order_id = $1 WHERE id = $2`,
        [ord.id, evRes.rows[0].id],
      );

      return { duplicate: false as const, updated: ord };
    });

    if (notifyData.duplicate) {
      return reply.send({ ok: true, duplicate: true });
    }

    if (notifyData.updated) {
      const ord = notifyData.updated;
      const instance = String(ord.evolution_instance || 'default');
      const provider: WhatsAppProvider = ord.whatsapp_provider === 'evogo' ? 'evogo' : 'waha';
      const itemsList = (Array.isArray(ord.items) ? ord.items : [])
        .map((it: any) => `• ${it.quantity}x ${it.name}${it.variation ? ` (${it.variation})` : ''}`)
        .join('\n');

      const customerMsg =
        `✅ *Pagamento Pix Confirmado!*\n\n` +
        `Loja: *${ord.store_name}*\n` +
        `Pedido: #${String(ord.id).slice(0, 8)}\n` +
        `Total pago: *R$ ${Number(ord.total).toFixed(2)}*\n\n` +
        `Itens:\n${itemsList}\n\n` +
        (ord.delivery_type === 'entrega'
          ? `Entrega em: ${ord.delivery_address ?? 'a confirmar'}`
          : `Modalidade: Retirada na loja`) +
        `\n\nObrigado pela preferência!`;

      const ownerMsg =
        `💰 *NOVO PEDIDO PAGO (PIX)*\n` +
        `Pedido: #${String(ord.id).slice(0, 8)}\n` +
        `Cliente: ${ord.customer_name ?? ord.customer_phone} (${ord.customer_phone})\n` +
        `Total: *R$ ${Number(ord.total).toFixed(2)}*\n` +
        `Itens:\n${itemsList}\n` +
        `Entrega: ${ord.delivery_type === 'entrega' ? `Entrega (${ord.delivery_address ?? '-'})` : 'Retirada na loja'}`;

      void Promise.all([
        sendText(instance, String(ord.customer_phone), customerMsg, [], provider),
        sendText(instance, String(ord.owner_phone), ownerMsg, [], provider),
      ]);
    }

    return reply.send({ ok: true, paid: Boolean(notifyData.updated) });
  });
}
