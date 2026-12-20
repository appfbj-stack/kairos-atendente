import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { withTransaction } from '../db/pool.js';
import { enqueueIncomingMessage } from '../services/aiAgent.js';
import { parsePixWebhook, type PixProviderName } from '../services/pixProvider.js';
import { decryptSecret } from '../utils/crypto.js';
import { parseIncomingWebhook, sendText, type WhatsAppProvider } from '../services/whatsappGateway.js';

function readProvidedSecret(req: { headers: Record<string, unknown>; query: unknown }): string {
  const hdr = req.headers['x-webhook-secret'];
  if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
  const q = req.query as Record<string, unknown> | undefined;
  if (q && typeof q.secret === 'string' && q.secret.trim()) return q.secret.trim();
  return '';
}

function timingSafeSecretMatch(provided: string, expected: string): boolean {
  const a = provided.trim();
  const b = expected.trim();
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function webhookRoutes(app: FastifyInstance): Promise<void> {
  /** Webhook unificado WhatsApp (Orkesio/UAZAPI, WAHA ou Evolution API) — fail-closed */
  app.post('/api/webhooks/whatsapp', async (req, reply) => {
    const provided = readProvidedSecret(req);
    if (!timingSafeSecretMatch(provided, config.webhookSecret)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const q = req.query as Record<string, unknown> | undefined;
    const fallbackInstance = typeof q?.instance === 'string' && q.instance.trim() ? q.instance.trim() : undefined;
    const msg = parseIncomingWebhook(req.body, fallbackInstance);
    if (msg) {
      enqueueIncomingMessage(msg);
    }

    return reply.send({ ok: true, queued: Boolean(msg) });
  });

  /**
   * Webhook Pix idempotente (Mercado Pago, Asaas ou Mock):
   * só atualiza se status != 'pago' e nunca processa o mesmo external_id duas vezes.
   */
  app.post('/api/webhooks/pix', async (req, reply) => {
    const provided = readProvidedSecret(req);
    if (!timingSafeSecretMatch(provided, config.pixWebhookSecret)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const q = req.query as Record<string, unknown> | undefined;
    const provider = ((q?.provider as string) || config.pixProvider) as PixProviderName;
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
           AND o.status <> 'pago'
           AND (
             ($1::text IS NOT NULL AND o.pix_payment_id = $1::text)
             OR ($2::uuid IS NOT NULL AND o.id = $2::uuid)
           )
         RETURNING o.id, o.customer_phone, o.customer_name, o.total, o.items,
                   o.delivery_type, o.delivery_address,
                   s.name AS store_name, s.owner_phone, s.evolution_instance, s.whatsapp_provider, s.whatsapp_token_enc, s.is_unlimited`,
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
      const wp = (ord.whatsapp_provider || config.whatsappProvider) as WhatsAppProvider;
      const instance = String(ord.evolution_instance || 'default');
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

      const instanceToken = decryptSecret(ord.whatsapp_token_enc as string | null);
      void Promise.all([
        sendText(
          wp,
          instance,
          String(ord.customer_phone),
          customerMsg,
          instanceToken,
          Boolean(ord.is_unlimited),
        ),
        sendText(
          wp,
          instance,
          String(ord.owner_phone),
          ownerMsg,
          instanceToken,
          Boolean(ord.is_unlimited),
        ),
      ]);
    }

    return reply.send({ ok: true, paid: Boolean(notifyData.updated) });
  });
}
