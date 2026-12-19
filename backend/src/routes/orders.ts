import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';

const updateOrderStatusSchema = z.object({
  status: z.enum(['pendente', 'reservado', 'pago', 'entregue', 'cancelado']),
});

const toggleAiSchema = z.object({
  aiPaused: z.boolean(),
  reason: z.string().max(240).optional(),
});

export async function orderRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/orders', { preHandler: requireAuth }, async (req, reply) => {
    const res = await pool.query(
      `SELECT id, store_id, customer_phone, customer_name, items, delivery_type, delivery_address,
              delivery_fee, total, status, pix_qr_code, pix_payment_id, reserved_until, paid_at, created_at
       FROM orders
       WHERE store_id = $1
       ORDER BY created_at DESC
       LIMIT 100`,
      [req.auth!.storeId],
    );
    return reply.send({ orders: res.rows });
  });

  app.patch('/api/orders/:id/status', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = updateOrderStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const status = parsed.data.status;
    const res = await pool.query(
      `UPDATE orders
       SET status = $1,
           paid_at = CASE WHEN $1 = 'pago' AND paid_at IS NULL THEN NOW() ELSE paid_at END,
           updated_at = NOW()
       WHERE id = $2 AND store_id = $3
       RETURNING id, status, paid_at, updated_at`,
      [status, id, req.auth!.storeId],
    );
    if (!res.rows.length) {
      return reply.code(404).send({ error: 'not_found', message: 'Pedido não encontrado.' });
    }
    return reply.send({ order: res.rows[0] });
  });

  app.get('/api/conversations', { preHandler: requireAuth }, async (req, reply) => {
    const res = await pool.query(
      `SELECT id, store_id, customer_phone, customer_name, ai_paused, pause_reason, messages, updated_at
       FROM conversations
       WHERE store_id = $1
       ORDER BY updated_at DESC
       LIMIT 100`,
      [req.auth!.storeId],
    );
    return reply.send({ conversations: res.rows });
  });

  app.patch('/api/conversations/:id/ai', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = toggleAiSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const res = await pool.query(
      `UPDATE conversations
       SET ai_paused = $1,
           pause_reason = $2,
           updated_at = NOW()
       WHERE id = $3 AND store_id = $4
       RETURNING id, customer_phone, ai_paused, pause_reason, updated_at`,
      [parsed.data.aiPaused, parsed.data.reason ?? null, id, req.auth!.storeId],
    );
    if (!res.rows.length) {
      return reply.code(404).send({ error: 'not_found', message: 'Conversa não encontrada.' });
    }
    return reply.send({ conversation: res.rows[0] });
  });
}
