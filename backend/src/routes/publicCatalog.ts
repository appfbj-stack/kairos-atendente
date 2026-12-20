import type { FastifyInstance } from 'fastify';
import { pool } from '../db/pool.js';

/**
 * Rota pública ultraleve da Mini-Loja PWA (/[slug]).
 * Nunca expõe chaves de API, pix_api_key_enc nem usuários internos.
 */
export async function publicCatalogRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/public/stores/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const storeRes = await pool.query(
      `SELECT id, slug, name, niche, logo_url, primary_color, address, business_hours,
              instagram_url, delivery_fee, owner_phone
       FROM stores
       WHERE slug = $1
         AND deleted_at IS NULL
       LIMIT 1`,
      [slug.toLowerCase().trim()],
    );
    if (!storeRes.rows.length) {
      return reply.code(404).send({ error: 'not_found', message: 'Loja não encontrada.' });
    }

    const store = storeRes.rows[0];
    const prodRes = await pool.query(
      `SELECT id, name, description, price, image_url, product_url, variations
       FROM products
       WHERE store_id = $1 AND active = true
       ORDER BY created_at DESC`,
      [store.id],
    );

    return reply.send({
      store: {
        slug: store.slug,
        name: store.name,
        niche: store.niche,
        logoUrl: store.logo_url,
        primaryColor: store.primary_color,
        address: store.address,
        businessHours: store.business_hours,
        instagramUrl: store.instagram_url,
        deliveryFee: store.delivery_fee,
        whatsappPhone: store.owner_phone,
      },
      products: prodRes.rows.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        price: Number(p.price),
        imageUrl: p.image_url,
        productUrl: p.product_url ?? null,
        variations: Array.isArray(p.variations) ? p.variations : [],
      })),
    });
  });
}
