import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { pool, withTransaction } from '../db/pool.js';
import { requireSuperAdmin } from '../middleware/auth.js';

const toggleStoreAiSchema = z.object({
  aiEnabled: z.boolean(),
});

const toggleUserStatusSchema = z.object({
  active: z.boolean(),
});

const updateStorePlanSchema = z.object({
  planSlug: z.enum(['trial', 'basico', 'pro', 'escala', 'ilimitado']).optional(),
  isUnlimited: z.boolean().optional(),
  monthlyMessageLimit: z.number().int().min(0).max(1_000_000).nullable().optional(),
  resetCycle: z.boolean().optional(),
});

const PLAN_DEFAULT_LIMITS: Record<string, number | null> = {
  trial: config.trialMessageLimit,
  basico: 1000,
  pro: 1600,
  escala: 3000,
  ilimitado: null,
};

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/admin/overview', { preHandler: requireSuperAdmin }, async (_req, reply) => {
    const [storesRes, usersRes, prodsRes, ordersRes, convsRes] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM stores WHERE deleted_at IS NULL`),
      pool.query(
        `SELECT COUNT(*)::int AS total FROM store_users u JOIN stores s ON s.id = u.store_id WHERE s.deleted_at IS NULL`,
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total FROM products p JOIN stores s ON s.id = p.store_id
         WHERE p.active = true AND s.deleted_at IS NULL`,
      ),
      pool.query(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE o.status = 'pago' OR o.status = 'entregue')::int AS paid,
          COALESCE(SUM(o.total) FILTER (WHERE o.status = 'pago' OR o.status = 'entregue'), 0)::numeric(12,2) AS revenue
        FROM orders o
        JOIN stores s ON s.id = o.store_id
        WHERE s.deleted_at IS NULL
      `),
      pool.query(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE c.ai_paused = true)::int AS paused
        FROM conversations c
        JOIN stores s ON s.id = c.store_id
        WHERE s.deleted_at IS NULL
      `),
    ]);

    return reply.send({
      overview: {
        storesTotal: storesRes.rows[0].total as number,
        usersTotal: usersRes.rows[0].total as number,
        productsActive: prodsRes.rows[0].total as number,
        ordersTotal: ordersRes.rows[0].total as number,
        ordersPaid: ordersRes.rows[0].paid as number,
        revenuePaid: Number(ordersRes.rows[0].revenue ?? 0),
        conversationsTotal: convsRes.rows[0].total as number,
        aiPausedCount: convsRes.rows[0].paused as number,
      },
    });
  });

  app.get('/api/admin/stores', { preHandler: requireSuperAdmin }, async (_req, reply) => {
    const res = await pool.query(`
      SELECT
        s.id,
        s.slug,
        s.name,
        s.niche,
        s.owner_phone,
        s.whatsapp_provider,
        s.evolution_instance,
        s.pix_provider,
        s.ai_enabled,
        s.plan_slug,
        s.monthly_message_limit,
        s.messages_used_cycle,
        s.is_unlimited,
        s.plan_status,
        s.plan_period_end,
        s.created_at,
        (SELECT u.email FROM store_users u WHERE u.store_id = s.id ORDER BY u.created_at ASC LIMIT 1) AS owner_email,
        (SELECT COUNT(*)::int FROM products p WHERE p.store_id = s.id) AS products_count,
        (SELECT COUNT(*)::int FROM orders o WHERE o.store_id = s.id) AS orders_count
      FROM stores s
      WHERE s.deleted_at IS NULL
      ORDER BY s.created_at DESC
    `);

    return reply.send({ stores: res.rows });
  });

  app.patch('/api/admin/stores/:id/ai', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = toggleStoreAiSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const res = await pool.query(
      `UPDATE stores SET ai_enabled = $1, updated_at = NOW() WHERE id = $2 RETURNING id, ai_enabled`,
      [parsed.data.aiEnabled, id],
    );
    if (!res.rows.length) {
      return reply.code(404).send({ error: 'not_found', message: 'Loja não encontrada.' });
    }
    return reply.send({ store: res.rows[0] });
  });

  app.patch('/api/admin/stores/:id/plan', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = updateStorePlanSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const d = parsed.data;
    const fields: string[] = [];
    const values: unknown[] = [];
    let idx = 1;

    if (d.planSlug !== undefined) {
      fields.push(`plan_slug = $${idx++}`);
      values.push(d.planSlug);
      if (d.isUnlimited === undefined) {
        fields.push(`is_unlimited = $${idx++}`);
        values.push(d.planSlug === 'ilimitado');
      }
      if (d.monthlyMessageLimit === undefined) {
        fields.push(`monthly_message_limit = $${idx++}`);
        values.push(PLAN_DEFAULT_LIMITS[d.planSlug] ?? config.trialMessageLimit);
      }
      if (d.planSlug === 'trial') {
        fields.push(`plan_period_end = NOW() + make_interval(days => ${Math.max(1, config.trialDays)})`);
      }
      fields.push(`plan_status = 'active'`);
      fields.push(`limit_notified_at = NULL`);
    }
    if (d.isUnlimited !== undefined) {
      fields.push(`is_unlimited = $${idx++}`);
      values.push(d.isUnlimited);
    }
    if (d.monthlyMessageLimit !== undefined) {
      fields.push(`monthly_message_limit = $${idx++}`);
      values.push(d.monthlyMessageLimit);
    }
    if (d.resetCycle) {
      fields.push(`messages_used_cycle = 0`);
      fields.push(`plan_status = 'active'`);
      fields.push(`limit_notified_at = NULL`);
      fields.push(`ai_enabled = TRUE`);
    }
    if (!fields.length) {
      return reply.code(400).send({ error: 'empty_update', message: 'Nenhuma alteração enviada.' });
    }
    fields.push(`updated_at = NOW()`);
    values.push(id);

    const res = await pool.query(
      `UPDATE stores SET ${fields.join(', ')} WHERE id = $${idx}
       RETURNING id, plan_slug, monthly_message_limit, messages_used_cycle, is_unlimited, plan_status, plan_period_end, ai_enabled`,
      values,
    );
    if (!res.rows.length) {
      return reply.code(404).send({ error: 'not_found', message: 'Loja não encontrada.' });
    }
    return reply.send({ store: res.rows[0] });
  });

  app.delete('/api/admin/stores/:id', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (id === req.auth!.storeId) {
      return reply.code(400).send({
        error: 'cannot_delete_own_store',
        message: 'Não é permitido excluir a loja vinculada ao Super Admin.',
      });
    }

    // Soft-delete: mantém pedidos, produtos e conversas (e permite rollback).
    // O hard-delete com CASCADE destruía o histórico financeiro da loja.
    const result = await withTransaction(async (client) => {
      const res = await client.query(
        `UPDATE stores
         SET deleted_at = NOW(),
             ai_enabled = FALSE,
             plan_status = 'canceled',
             updated_at = NOW()
         WHERE id = $1
           AND deleted_at IS NULL
         RETURNING id, slug, name, deleted_at`,
        [id],
      );
      if (!res.rows.length) return null;
      await client.query(
        `UPDATE store_users SET active = FALSE WHERE store_id = $1`,
        [id],
      );
      return res.rows[0];
    });

    if (!result) {
      return reply.code(404).send({ error: 'not_found', message: 'Loja não encontrada.' });
    }
    return reply.send({
      ok: true,
      id,
      deleted: true,
      deleted_at: result.deleted_at,
      message: 'Loja desativada (soft-delete). Os dados foram preservados.',
    });
  });

  app.get('/api/admin/users', { preHandler: requireSuperAdmin }, async (_req, reply) => {
    const res = await pool.query(`
      SELECT
        u.id,
        u.name,
        u.email,
        u.role,
        u.active,
        u.store_id,
        u.created_at,
        s.name AS store_name,
        s.slug AS store_slug
      FROM store_users u
      JOIN stores s ON s.id = u.store_id
      ORDER BY u.created_at DESC
    `);
    return reply.send({ users: res.rows });
  });

  app.patch('/api/admin/users/:id/status', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = toggleUserStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const check = await pool.query(`SELECT id, role FROM store_users WHERE id = $1 LIMIT 1`, [id]);
    if (!check.rows.length) {
      return reply.code(404).send({ error: 'not_found', message: 'Usuário não encontrado.' });
    }
    if (check.rows[0].role === 'superadmin') {
      return reply.code(400).send({
        error: 'cannot_modify_superadmin',
        message: 'Não é permitido desativar uma conta Super Admin.',
      });
    }
    const res = await pool.query(
      `UPDATE store_users SET active = $1 WHERE id = $2 RETURNING id, active`,
      [parsed.data.active, id],
    );
    return reply.send({ user: res.rows[0] });
  });

  app.get('/api/admin/orders', { preHandler: requireSuperAdmin }, async (_req, reply) => {
    const res = await pool.query(`
      SELECT
        o.id,
        o.store_id,
        s.name AS store_name,
        s.slug AS store_slug,
        o.customer_phone,
        o.customer_name,
        o.items,
        o.delivery_type,
        o.delivery_address,
        o.total,
        o.status,
        o.created_at
      FROM orders o
      JOIN stores s ON s.id = o.store_id
      ORDER BY o.created_at DESC
      LIMIT 100
    `);
    return reply.send({ orders: res.rows });
  });

  app.get('/api/admin/feedbacks', { preHandler: requireSuperAdmin }, async (_req, reply) => {
    const res = await pool.query(`
      SELECT
        f.id,
        f.store_id,
        s.name AS store_name,
        s.slug AS store_slug,
        f.rating,
        f.comment,
        f.context,
        f.created_at
      FROM store_feedbacks f
      JOIN stores s ON s.id = f.store_id
      ORDER BY f.created_at DESC
      LIMIT 50
    `);
    return reply.send({ feedbacks: res.rows });
  });
}
