import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { cleanupUnusedStoreUpload } from './uploads.js';

const variationSchema = z.object({
  label: z.string().min(1).max(60),
  stock: z.number().int().min(0),
});

const createProductSchema = z.object({
  name: z.string().min(2).max(160),
  description: z.string().max(1000).nullable().optional(),
  price: z.number().min(0),
  imageUrl: z.string().max(1000).nullable().optional(),
  productUrl: z.string().max(1000).nullable().optional(),
  variations: z.array(variationSchema).default([]),
  active: z.boolean().default(true),
});

const updateProductSchema = createProductSchema.partial();

export async function productRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/products', { preHandler: requireAuth }, async (req, reply) => {
    const res = await pool.query(
      `SELECT id, store_id, name, description, price, image_url, product_url, variations, active, created_at, updated_at
       FROM products
       WHERE store_id = $1
       ORDER BY created_at DESC`,
      [req.auth!.storeId],
    );
    return reply.send({ products: res.rows });
  });

  app.post('/api/products', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = createProductSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const d = parsed.data;
    const res = await pool.query(
      `INSERT INTO products (store_id, name, description, price, image_url, product_url, variations, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
       RETURNING id, store_id, name, description, price, image_url, product_url, variations, active, created_at, updated_at`,
      [
        req.auth!.storeId,
        d.name.trim(),
        d.description ?? null,
        d.price,
        d.imageUrl ?? null,
        d.productUrl ?? null,
        JSON.stringify(d.variations),
        d.active,
      ],
    );
    return reply.code(201).send({ product: res.rows[0] });
  });

  app.put('/api/products/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = updateProductSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const d = parsed.data;
    const fields: string[] = [];
    const values: unknown[] = [];
    let i = 1;

    if (d.name !== undefined) {
      fields.push(`name = $${i++}`);
      values.push(d.name.trim());
    }
    if (d.description !== undefined) {
      fields.push(`description = $${i++}`);
      values.push(d.description);
    }
    if (d.price !== undefined) {
      fields.push(`price = $${i++}`);
      values.push(d.price);
    }
    if (d.imageUrl !== undefined) {
      fields.push(`image_url = $${i++}`);
      values.push(d.imageUrl);
    }
    if (d.productUrl !== undefined) {
      fields.push(`product_url = $${i++}`);
      values.push(d.productUrl);
    }
    if (d.variations !== undefined) {
      fields.push(`variations = $${i++}::jsonb`);
      values.push(JSON.stringify(d.variations));
    }
    if (d.active !== undefined) {
      fields.push(`active = $${i++}`);
      values.push(d.active);
    }

    if (!fields.length) {
      return reply.code(400).send({ error: 'empty_update', message: 'Nenhum campo para atualizar.' });
    }

    let oldImageUrl: string | null = null;
    if (d.imageUrl !== undefined) {
      const prevRes = await pool.query(
        `SELECT image_url FROM products WHERE id = $1 AND store_id = $2 LIMIT 1`,
        [id, req.auth!.storeId],
      );
      oldImageUrl = (prevRes.rows[0]?.image_url as string | null) ?? null;
    }

    fields.push(`updated_at = NOW()`);
    values.push(id, req.auth!.storeId);

    const res = await pool.query(
      `UPDATE products SET ${fields.join(', ')}
       WHERE id = $${i} AND store_id = $${i + 1}
       RETURNING id, store_id, name, description, price, image_url, product_url, variations, active, created_at, updated_at`,
      values,
    );
    if (!res.rows.length) {
      return reply.code(404).send({ error: 'not_found', message: 'Produto não encontrado.' });
    }
    if (d.imageUrl !== undefined && oldImageUrl && oldImageUrl !== d.imageUrl) {
      void cleanupUnusedStoreUpload(req.auth!.storeId, oldImageUrl);
    }
    return reply.send({ product: res.rows[0] });
  });

  app.delete('/api/products/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const res = await pool.query(
      `DELETE FROM products WHERE id = $1 AND store_id = $2 RETURNING id, image_url`,
      [id, req.auth!.storeId],
    );
    if (!res.rows.length) {
      return reply.code(404).send({ error: 'not_found', message: 'Produto não encontrado.' });
    }
    const deletedImg = res.rows[0]?.image_url as string | null;
    if (deletedImg) {
      void cleanupUnusedStoreUpload(req.auth!.storeId, deletedImg);
    }
    return reply.send({ ok: true, id });
  });
}
