import { config } from '../config.js';
import { pool, withTransaction } from '../db/pool.js';

export interface ProductVariation {
  label: string;
  stock: number;
}

export interface DeliveryFeeConfig {
  type: 'fixed' | 'neighborhood';
  amount?: number;
  default_amount?: number;
  fees?: Record<string, number>;
}

export interface ReservationItemInput {
  productId: string;
  variation?: string;
  quantity: number;
}

export interface ReservedOrderItem {
  productId: string;
  name: string;
  variation: string | null;
  quantity: number;
  unitPrice: number;
  subtotal: number;
}

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function calculateDeliveryFee(
  feeConfig: DeliveryFeeConfig | null | undefined,
  deliveryType: 'retirada' | 'entrega',
  address?: string | null,
): number {
  if (deliveryType === 'retirada') return 0;
  if (!feeConfig) return 0;

  if (feeConfig.type === 'neighborhood' && feeConfig.fees && address) {
    const normAddr = normalize(address);
    for (const [neighborhood, price] of Object.entries(feeConfig.fees)) {
      if (normAddr.includes(normalize(neighborhood))) {
        return Number(price) || 0;
      }
    }
    return Number(feeConfig.default_amount ?? feeConfig.amount ?? 0) || 0;
  }

  return Number(feeConfig.amount ?? feeConfig.default_amount ?? 0) || 0;
}

export function formatDeliveryFeeText(feeConfig: DeliveryFeeConfig | null | undefined): string {
  if (!feeConfig) return 'Retirada grátis na loja';
  if (feeConfig.type === 'neighborhood' && feeConfig.fees) {
    const pairs = Object.entries(feeConfig.fees).map(
      ([nb, val]) => `${nb}: R$ ${Number(val).toFixed(2)}`,
    );
    const fallback = Number(feeConfig.default_amount ?? feeConfig.amount ?? 0);
    return `Por bairro (${pairs.join(', ')}; outros: R$ ${fallback.toFixed(2)}). Retirada grátis.`;
  }
  const fixed = Number(feeConfig.amount ?? 0);
  return fixed > 0
    ? `Taxa fixa de R$ ${fixed.toFixed(2)} para entrega. Retirada grátis na loja.`
    : 'Entrega grátis ou retirada na loja.';
}

export async function searchProducts(
  storeId: string,
  storeSlug: string,
  query: string,
  variation?: string,
) {
  const res = await pool.query(
    `SELECT id, name, description, price, image_url, product_url, variations
     FROM products
     WHERE store_id = $1 AND active = true
     ORDER BY created_at DESC`,
    [storeId],
  );

  const normQuery = normalize(query);
  const normVar = variation ? normalize(variation) : '';

  const matched = res.rows
    .filter((row) => {
      const hay = normalize(`${row.name} ${row.description ?? ''}`);
      const queryOk = !normQuery || normQuery.split(/\s+/).every((tok) => hay.includes(tok));
      if (!queryOk) return false;
      if (!normVar) return true;
      const vars = Array.isArray(row.variations) ? (row.variations as ProductVariation[]) : [];
      return vars.some((v) => normalize(v.label).includes(normVar) && Number(v.stock) > 0);
    })
    .slice(0, 8)
    .map((row) => ({
      productId: row.id as string,
      name: row.name as string,
      description: (row.description as string | null) ?? '',
      price: Number(row.price),
      variations: Array.isArray(row.variations) ? (row.variations as ProductVariation[]) : [],
      imageUrl: row.image_url as string | null,
      productUrl: (row.product_url as string | null) ?? null,
      catalogLink: `${config.publicAppUrl}/${storeSlug}`,
    }));

  return {
    totalFound: matched.length,
    catalogUrl: `${config.publicAppUrl}/${storeSlug}`,
    products: matched,
  };
}

/**
 * Cria uma reserva de pedido dentro de transação PostgreSQL com FOR UPDATE
 * para impedir venda duplicada do último item em estoque (race condition).
 */
export async function createReservation(input: {
  storeId: string;
  customerPhone: string;
  customerName: string | null;
  items: ReservationItemInput[];
  deliveryType: 'retirada' | 'entrega';
  deliveryAddress?: string | null;
}) {
  if (!input.items.length) {
    throw new Error('Informe ao menos 1 item para criar a reserva.');
  }

  return withTransaction(async (client) => {
    const storeRes = await client.query(
      `SELECT delivery_fee FROM stores WHERE id = $1 LIMIT 1`,
      [input.storeId],
    );
    if (!storeRes.rows.length) {
      throw new Error('Loja não encontrada.');
    }

    const reservedItems: ReservedOrderItem[] = [];
    let itemsTotal = 0;

    for (const reqItem of input.items) {
      const qty = Math.max(1, Math.floor(Number(reqItem.quantity) || 1));
      const prodRes = await client.query(
        `SELECT id, name, price, variations
         FROM products
         WHERE id = $1 AND store_id = $2 AND active = true
         FOR UPDATE`,
        [reqItem.productId, input.storeId],
      );
      if (!prodRes.rows.length) {
        throw new Error(`Produto não encontrado ou inativo: ${reqItem.productId}`);
      }

      const prod = prodRes.rows[0];
      const variations: ProductVariation[] = Array.isArray(prod.variations)
        ? prod.variations.map((v: any) => ({ label: String(v.label), stock: Number(v.stock) || 0 }))
        : [];

      let chosenLabel: string | null = reqItem.variation?.trim() || null;

      if (variations.length > 0) {
        const idx = chosenLabel
          ? variations.findIndex((v) => normalize(v.label) === normalize(chosenLabel!))
          : -1;
        if (idx === -1) {
          const availableLabels = variations
            .filter((v) => v.stock > 0)
            .map((v) => `${v.label} (${v.stock} un)`)
            .join(', ');
          throw new Error(
            `Variação "${chosenLabel ?? ''}" indisponível para "${prod.name}". Disponíveis: ${availableLabels || 'sem estoque'}.`,
          );
        }
        if (variations[idx]!.stock < qty) {
          throw new Error(
            `Estoque insuficiente para "${prod.name}" (${variations[idx]!.label}). Restam ${variations[idx]!.stock} unidade(s).`,
          );
        }
        variations[idx]!.stock -= qty;
        chosenLabel = variations[idx]!.label;

        await client.query(
          `UPDATE products SET variations = $1::jsonb, updated_at = NOW() WHERE id = $2 AND store_id = $3`,
          [JSON.stringify(variations), prod.id, input.storeId],
        );
      }

      const unitPrice = Number(prod.price);
      const subtotal = Number((unitPrice * qty).toFixed(2));
      itemsTotal += subtotal;
      reservedItems.push({
        productId: prod.id as string,
        name: prod.name as string,
        variation: chosenLabel,
        quantity: qty,
        unitPrice,
        subtotal,
      });
    }

    const deliveryFee = calculateDeliveryFee(
      storeRes.rows[0].delivery_fee as DeliveryFeeConfig,
      input.deliveryType,
      input.deliveryAddress,
    );
    const total = Number((itemsTotal + deliveryFee).toFixed(2));
    const reservedUntil = new Date(Date.now() + config.reservationMinutes * 60_000);

    const orderRes = await client.query(
      `INSERT INTO orders
        (store_id, customer_phone, customer_name, items, delivery_type, delivery_address, delivery_fee, total, status, reserved_until)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,'reservado',$9)
       RETURNING id, status, delivery_type, delivery_fee, total, reserved_until, items`,
      [
        input.storeId,
        input.customerPhone,
        input.customerName,
        JSON.stringify(reservedItems),
        input.deliveryType,
        input.deliveryAddress ?? null,
        deliveryFee,
        total,
        reservedUntil.toISOString(),
      ],
    );

    const order = orderRes.rows[0];
    return {
      orderId: order.id as string,
      status: order.status as string,
      deliveryType: order.delivery_type as string,
      deliveryFee: Number(order.delivery_fee),
      total: Number(order.total),
      reservedUntil: order.reserved_until as string,
      reservationMinutes: config.reservationMinutes,
      items: reservedItems,
    };
  });
}

/**
 * Libera pedidos reservados vencidos (status = 'reservado' AND reserved_until < NOW()),
 * devolvendo cada quantidade ao estoque da variação correspondente com FOR UPDATE.
 */
export async function releaseExpiredReservations(): Promise<number> {
  return withTransaction(async (client) => {
    const expiredRes = await client.query(
      `SELECT id, store_id, items
       FROM orders
       WHERE status = 'reservado' AND reserved_until < NOW()
       FOR UPDATE SKIP LOCKED
       LIMIT 50`,
    );

    let released = 0;

    for (const order of expiredRes.rows) {
      const items: ReservedOrderItem[] = Array.isArray(order.items) ? order.items : [];
      for (const item of items) {
        if (!item.productId || !item.variation || !item.quantity) continue;
        const prodRes = await client.query(
          `SELECT variations FROM products WHERE id = $1 AND store_id = $2 FOR UPDATE`,
          [item.productId, order.store_id],
        );
        if (!prodRes.rows.length) continue;

        const variations: ProductVariation[] = Array.isArray(prodRes.rows[0].variations)
          ? prodRes.rows[0].variations.map((v: any) => ({
              label: String(v.label),
              stock: Number(v.stock) || 0,
            }))
          : [];
        const idx = variations.findIndex(
          (v) => normalize(v.label) === normalize(item.variation!),
        );
        if (idx !== -1) {
          variations[idx]!.stock += Number(item.quantity) || 0;
          await client.query(
            `UPDATE products SET variations = $1::jsonb, updated_at = NOW() WHERE id = $2 AND store_id = $3`,
            [JSON.stringify(variations), item.productId, order.store_id],
          );
        }
      }

      await client.query(
        `UPDATE orders SET status = 'cancelado', updated_at = NOW() WHERE id = $1`,
        [order.id],
      );
      released++;
    }

    return released;
  });
}
