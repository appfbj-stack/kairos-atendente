import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { pool, withTransaction } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import {
  encryptSecret,
  generateWebhookSecret,
  hashPassword,
  sanitizePhone,
  signJwt,
  verifyPassword,
} from '../utils/crypto.js';

const registerSchema = z.object({
  ownerName: z.string().min(2).max(140),
  email: z.string().email().max(180),
  password: z.string().min(6).max(120),
  storeName: z.string().min(2).max(140),
  slug: z
    .string()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9-]+$/, 'Slug deve ter apenas letras minúsculas, números e hífen.'),
  niche: z.string().min(2).max(40).default('geral'),
  ownerPhone: z.string().min(10).max(25),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  /** Necessário apenas quando o mesmo e-mail existe em mais de uma loja. */
  storeSlug: z.string().max(80).optional(),
});

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/api/auth/register',
    { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } },
    async (req, reply) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const data = parsed.data;
    const email = data.email.toLowerCase().trim();
    const instanceName = `loja_${data.slug.replace(/-/g, '_')}`;
    const passwordHash = await hashPassword(data.password);
    // Segredo de webhook exclusivo da loja (AES-256-GCM).
    const webhookSecret = generateWebhookSecret();

    try {
      const result = await withTransaction(async (client) => {
        const storeRes = await client.query(
          `INSERT INTO stores (
             slug, name, niche, owner_phone, evolution_instance, whatsapp_provider,
             webhook_secret_enc,
             plan_slug, monthly_message_limit, messages_used_cycle, is_unlimited, plan_status, plan_period_end
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'trial', $8, 0, FALSE, 'active', NOW() + make_interval(days => $9))
           RETURNING id, slug, name, niche, primary_color, ai_enabled, owner_phone, evolution_instance,
                     whatsapp_provider, plan_slug, monthly_message_limit, plan_period_end`,
          [
            data.slug,
            data.storeName.trim(),
            data.niche,
            sanitizePhone(data.ownerPhone),
            instanceName,
            config.whatsappProvider,
            encryptSecret(webhookSecret),
            config.trialMessageLimit,
            Math.max(1, config.trialDays),
          ],
        );
        const store = storeRes.rows[0];
        const userRes = await client.query(
          `INSERT INTO store_users (store_id, name, email, password_hash, role)
           VALUES ($1, $2, $3, $4, 'owner')
           RETURNING id, name, email, role, store_id`,
          [store.id, data.ownerName.trim(), email, passwordHash],
        );
        return { store, user: userRes.rows[0] };
      });

      const token = signJwt({
        userId: result.user.id,
        storeId: result.store.id,
        role: result.user.role,
        email: result.user.email,
      });

      return reply.code(201).send({ token, user: result.user, store: result.store });
    } catch (err: any) {
      if (err?.code === '23505') {
        return reply
          .code(409)
          .send({ error: 'conflict', message: 'E-mail ou slug da loja já está em uso.' });
      }
      throw err;
    }
  });

  app.post(
    '/api/auth/login',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const email = parsed.data.email.toLowerCase().trim();
    const storeSlug = parsed.data.storeSlug?.trim() || null;

    const res = await pool.query(
      `SELECT u.id, u.name, u.email, u.password_hash, u.role, u.active, u.store_id,
              s.slug, s.name AS store_name, s.niche, s.primary_color, s.ai_enabled
       FROM store_users u
       JOIN stores s ON s.id = u.store_id
       WHERE u.email = $1
         AND u.active = TRUE
         AND s.deleted_at IS NULL
         AND ($2::text IS NULL OR s.slug = $2::text)
       ORDER BY u.created_at ASC
       LIMIT 5`,
      [email, storeSlug],
    );

    if (!res.rows.length) {
      return reply.code(401).send({ error: 'invalid_credentials', message: 'E-mail ou senha inválidos.' });
    }

    const row = res.rows[0];
    const ok = await verifyPassword(parsed.data.password, row.password_hash);
    if (!ok) {
      return reply.code(401).send({ error: 'invalid_credentials', message: 'E-mail ou senha inválidos.' });
    }

    // Mesmo e-mail em mais de uma loja: o cliente precisa dizer de qual loja entra.
    if (res.rows.length > 1) {
      return reply.code(409).send({
        error: 'ambiguous_store',
        message: 'Este e-mail está cadastrado em mais de uma loja. Escolha a loja para entrar.',
        stores: res.rows.map((r: any) => ({ slug: r.slug, name: r.store_name })),
      });
    }

    const token = signJwt({
      userId: row.id,
      storeId: row.store_id,
      role: row.role,
      email: row.email,
    });

    return reply.send({
      token,
      user: { id: row.id, name: row.name, email: row.email, role: row.role, storeId: row.store_id },
      store: {
        id: row.store_id,
        slug: row.slug,
        name: row.store_name,
        niche: row.niche,
        primaryColor: row.primary_color,
        aiEnabled: row.ai_enabled,
      },
    });
  });

  app.get('/api/auth/me', { preHandler: requireAuth }, async (req, reply) => {
    const res = await pool.query(
      `SELECT id, name, email, role, store_id FROM store_users WHERE id = $1 AND store_id = $2 LIMIT 1`,
      [req.auth!.userId, req.auth!.storeId],
    );
    if (!res.rows.length) {
      return reply.code(404).send({ error: 'not_found', message: 'Usuário não encontrado.' });
    }
    return reply.send({ user: res.rows[0] });
  });
}
