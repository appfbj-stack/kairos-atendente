import crypto from 'node:crypto';

export const CAKTO_TIMESTAMP_TOLERANCE_SECONDS = 15 * 60;

export type CaktoPlanSlug = 'basico' | 'pro' | 'escala';
export type CaktoPaymentMethod = 'pix_automatico' | 'cartao_credito';
export type CaktoNormalizedAction =
  | 'activate'
  | 'mark_late'
  | 'pause'
  | 'cancel'
  | 'refund'
  | 'ignore';

export interface AtendentePlanCatalogItem {
  slug: CaktoPlanSlug;
  name: string;
  tagline: string;
  priceMonthly: number;
  priceCents: number;
  messagesPerMonth: number;
  maxImages: number;
  popular: boolean;
  badge: string;
  features: string[];
  checkoutUrl: string | null;
  caktoProductId: string | null;
  caktoOfferId: string | null;
}

/**
 * Limite de imagens hospedadas por loja conforme o plano.
 * Retorna null para contas ilimitadas (Master / Super Admin).
 */
export function getStoreImageLimit(
  planSlug: string | null | undefined,
  isUnlimited: boolean,
): number | null {
  if (isUnlimited || planSlug === 'ilimitado') return null;
  switch ((planSlug ?? '').toLowerCase().trim()) {
    case 'escala':
      return 120;
    case 'pro':
      return 60;
    case 'basico':
      return 30;
    default:
      return 10;
  }
}

export interface ParsedCaktoEvent {
  eventId: string;
  eventType: string;
  action: CaktoNormalizedAction;
  customerId: string | null;
  customerEmail: string | null;
  customerName: string | null;
  subscriptionId: string | null;
  productId: string | null;
  offerId: string | null;
  amountCents: number | null;
  /** Valor cru do payload (sem conversão) — usado como plano B no casamento de planos. */
  amountRaw: number | null;
  paymentMethod: CaktoPaymentMethod | null;
  currentPeriodEnd: Date | null;
}

export interface MessageAllowanceResult {
  allowed: boolean;
  reason?: 'limit_reached' | 'plan_expired' | 'plan_canceled';
  remaining: number | null;
}

export function getAtendentePlansCatalog(
  env: NodeJS.ProcessEnv = process.env,
): AtendentePlanCatalogItem[] {
  return [
    {
      slug: 'basico',
      name: 'Plano Básico',
      tagline: 'Ideal para começar a atender 24h no WhatsApp',
      priceMonthly: 49.47,
      priceCents: 4947,
      messagesPerMonth: 1000,
      maxImages: 30,
      popular: false,
      badge: 'Entrada',
      features: [
        '1.000 mensagens da IA por mês (com trava automática)',
        'Escuta áudios e analisa imagens/prints enviados',
        'Todos os 14 templates prontos (lojas, serviços, tecnologia)',
        'Mini-Loja PWA pública + reserva de estoque em 15 min',
        'Painel de consumo de mensagens + até 30 fotos na loja',
        'Renovação automática via Pix ou Cartão na Cakto',
      ],
      checkoutUrl: (env.CAKTO_PLAN_BASICO_CHECKOUT_URL ?? '').trim() || null,
      caktoProductId: (env.CAKTO_PLAN_BASICO_PRODUCT_ID ?? '').trim() || null,
      caktoOfferId: (env.CAKTO_PLAN_BASICO_OFFER_ID ?? '').trim() || null,
    },
    {
      slug: 'pro',
      name: 'Plano Profissional',
      tagline: 'Melhor custo-benefício para comércios ativos todos os dias',
      priceMonthly: 79.47,
      priceCents: 7947,
      messagesPerMonth: 1600,
      maxImages: 60,
      popular: true,
      badge: 'Mais Popular',
      features: [
        '1.600 mensagens da IA por mês (com trava automática)',
        'Escuta áudios e analisa imagens/prints enviados',
        'Todos os 14 templates prontos + Pix dinâmico',
        'Mini-Loja PWA completa + até 60 fotos de produtos',
        'Alerta automático ao atingir o limite ou pedir humano',
        'Renovação automática via Pix ou Cartão na Cakto',
      ],
      checkoutUrl: (env.CAKTO_PLAN_PRO_CHECKOUT_URL ?? '').trim() || null,
      caktoProductId: (env.CAKTO_PLAN_PRO_PRODUCT_ID ?? '').trim() || null,
      caktoOfferId: (env.CAKTO_PLAN_PRO_OFFER_ID ?? '').trim() || null,
    },
    {
      slug: 'escala',
      name: 'Plano Escala',
      tagline: 'Alto volume para empresas, delivery e múltiplos atendimentos',
      priceMonthly: 120.0,
      priceCents: 12000,
      messagesPerMonth: 3000,
      maxImages: 120,
      popular: false,
      badge: 'Alto Volume',
      features: [
        '3.000 mensagens da IA por mês (com trava automática)',
        'Escuta áudios e analisa imagens/prints enviados',
        'Todos os 14 templates + suporte prioritário no WhatsApp',
        'Mini-Loja PWA completa com link direto para o WhatsApp',
        'Até 120 fotos na loja + relatório de mensagens em tempo real',
        'Renovação automática via Pix ou Cartão na Cakto',
      ],
      checkoutUrl: (env.CAKTO_PLAN_ESCALA_CHECKOUT_URL ?? '').trim() || null,
      caktoProductId: (env.CAKTO_PLAN_ESCALA_PRODUCT_ID ?? '').trim() || null,
      caktoOfferId: (env.CAKTO_PLAN_ESCALA_OFFER_ID ?? '').trim() || null,
    },
  ];
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Validação fail-closed da autenticidade do webhook da Cakto:
 * aceita HMAC-SHA256 (`x-cakto-signature` + `x-cakto-timestamp`) OU
 * shared secret direto (`body.secret`, `x-webhook-secret` ou `?secret=`).
 */
export function verifyCaktoAuth(
  rawBody: string,
  headers: Record<string, unknown>,
  body: unknown,
  querySecret: string | undefined,
  secret: string | undefined,
  nowMs: number = Date.now(),
): { valid: boolean; reason?: string } {
  const cleanSecret = (secret ?? '').trim();
  if (!cleanSecret) return { valid: false, reason: 'missing_webhook_secret' };

  const sigHeader =
    typeof headers['x-cakto-signature'] === 'string'
      ? headers['x-cakto-signature'].trim()
      : '';
  const tsHeader =
    typeof headers['x-cakto-timestamp'] === 'string'
      ? headers['x-cakto-timestamp'].trim()
      : '';

  if (sigHeader && tsHeader) {
    const ts = Number(tsHeader);
    if (!Number.isFinite(ts) || ts <= 0) {
      return { valid: false, reason: 'invalid_timestamp' };
    }
    if (Math.abs(nowMs / 1000 - ts) > CAKTO_TIMESTAMP_TOLERANCE_SECONDS) {
      return { valid: false, reason: 'timestamp_out_of_tolerance' };
    }
    const v1Part = sigHeader
      .split(',')
      .map((part) => part.trim())
      .find((part) => part.startsWith('v1='));
    if (!v1Part) return { valid: false, reason: 'missing_v1_signature' };
    const receivedHex = v1Part.slice(3).trim();
    const expectedHex = crypto
      .createHmac('sha256', cleanSecret)
      .update(`${tsHeader}.${rawBody}`)
      .digest('hex');
    return timingSafeEqualStr(receivedHex, expectedHex)
      ? { valid: true }
      : { valid: false, reason: 'signature_mismatch' };
  }

  const hdrSecret =
    typeof headers['x-webhook-secret'] === 'string'
      ? headers['x-webhook-secret'].trim()
      : '';
  const bodySecret =
    body && typeof body === 'object' && typeof (body as Record<string, unknown>).secret === 'string'
      ? ((body as Record<string, unknown>).secret as string).trim()
      : '';
  const candidate = hdrSecret || bodySecret || (querySecret ?? '').trim();
  if (!candidate) return { valid: false, reason: 'missing_signature_or_secret' };
  return timingSafeEqualStr(candidate, cleanSecret)
    ? { valid: true }
    : { valid: false, reason: 'invalid_secret' };
}

function normalizePaymentMethod(raw: unknown): CaktoPaymentMethod | null {
  const val = String(raw ?? '').trim().toLowerCase();
  if (!val) return null;
  if (val.includes('pix')) return 'pix_automatico';
  if (val.includes('card') || val.includes('cartao') || val.includes('cartão') || val.includes('credit')) {
    return 'cartao_credito';
  }
  return null;
}

function mapAction(eventType: string, status: string): CaktoNormalizedAction {
  if (
    eventType === 'subscription_created' ||
    eventType === 'subscription_renewed' ||
    eventType === 'subscription_resumed' ||
    eventType === 'subscription_late_recovered' ||
    eventType === 'purchase_approved' ||
    status === 'paid' ||
    status === 'approved'
  ) {
    return 'activate';
  }
  if (eventType === 'subscription_renewal_refused' || eventType === 'subscription_late') {
    return 'mark_late';
  }
  if (eventType === 'subscription_paused') {
    return 'pause';
  }
  if (eventType === 'subscription_canceled' || status === 'canceled') {
    return 'cancel';
  }
  if (eventType === 'refund' || eventType === 'chargeback' || status === 'refunded') {
    return 'refund';
  }
  return 'ignore';
}

/**
 * Normaliza o valor da Cakto para centavos.
 *
 * A Cakto envia os valores em REAIS (`data.amount: 5.0` = R$ 5,00 —
 * ver docs.cakto.com.br/conceitos/webhooks). A heurística antiga tratava
 * valores >= 1000 como centavos, o que quebrava planos acima de R$ 1.000.
 */
function parseAmountCents(raw: unknown): number | null {
  const value = toNumber(raw);
  if (value === null || value <= 0) return null;
  return Math.round(value * 100);
}

/** Valor numérico cru do payload (sem converter reais -> centavos). */
function toNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const cleaned = Number(raw.replace(',', '.'));
    if (Number.isFinite(cleaned)) return cleaned;
  }
  return null;
}

export function parseCaktoEvent(rawBody: string, body: unknown): ParsedCaktoEvent | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const root = body as Record<string, unknown>;
  const dataRaw = Array.isArray(root.data) ? root.data[0] : (root.data ?? root);
  if (!dataRaw || typeof dataRaw !== 'object') return null;
  const data = dataRaw as Record<string, unknown>;

  const eventType = String(root.event ?? root.type ?? data.event ?? 'unknown').trim().toLowerCase();
  const status = String(data.status ?? root.status ?? '').trim().toLowerCase();

  const customer =
    data.customer && typeof data.customer === 'object'
      ? (data.customer as Record<string, unknown>)
      : {};
  const product =
    data.product && typeof data.product === 'object'
      ? (data.product as Record<string, unknown>)
      : {};
  const offer =
    data.offer && typeof data.offer === 'object'
      ? (data.offer as Record<string, unknown>)
      : {};
  const subscription =
    data.subscription && typeof data.subscription === 'object'
      ? (data.subscription as Record<string, unknown>)
      : {};

  const rawEventId = String(root.id ?? root.event_id ?? data.id ?? '').trim();
  const fallbackHash = crypto.createHash('sha256').update(rawBody).digest('hex').slice(0, 32);
  const eventId = rawEventId ? `${eventType}:${rawEventId}` : `${eventType}:${fallbackHash}`;

  const customerEmailRaw = String(customer.email ?? data.customer_email ?? '').trim().toLowerCase();
  const customerNameRaw = String(customer.name ?? data.customer_name ?? '').trim();
  const customerIdRaw = String(customer.id ?? data.customer_id ?? '').trim();
  const subscriptionIdRaw = String(subscription.id ?? data.subscription_id ?? '').trim();
  const productIdRaw = String(product.id ?? data.product_id ?? '').trim();
  const offerIdRaw = String(offer.id ?? data.offer_id ?? '').trim();
  const amountCents = parseAmountCents(data.amount ?? offer.price ?? product.price);
  const amountRaw = toNumber(data.amount ?? offer.price ?? product.price);

  const periodEndRaw = subscription.current_period_end ?? data.next_billing_at ?? data.expires_at;
  const parsedEnd = periodEndRaw ? new Date(String(periodEndRaw)) : null;

  return {
    eventId,
    eventType,
    action: mapAction(eventType, status),
    customerId: customerIdRaw || null,
    customerEmail: customerEmailRaw || null,
    customerName: customerNameRaw || null,
    subscriptionId: subscriptionIdRaw || null,
    productId: productIdRaw || null,
    offerId: offerIdRaw || null,
    amountCents,
    amountRaw,
    paymentMethod: normalizePaymentMethod(data.paymentMethod ?? data.payment_method),
    currentPeriodEnd: parsedEnd && Number.isFinite(parsedEnd.getTime()) ? parsedEnd : null,
  };
}

export function resolvePlanFromCaktoEvent(
  catalog: AtendentePlanCatalogItem[],
  event: Pick<ParsedCaktoEvent, 'productId' | 'offerId' | 'amountCents' | 'amountRaw'>,
): AtendentePlanCatalogItem | null {
  if (event.offerId) {
    const byOffer = catalog.find((p) => p.caktoOfferId && p.caktoOfferId === event.offerId);
    if (byOffer) return byOffer;
  }
  if (event.productId) {
    const byProduct = catalog.find((p) => p.caktoProductId && p.caktoProductId === event.productId);
    if (byProduct) return byProduct;
  }
  if (event.amountCents) {
    const byPrice = catalog.find((p) => Math.abs(p.priceCents - event.amountCents!) <= 5);
    if (byPrice) return byPrice;
  }
  // Plano B: se a Cakto passar a enviar centavos, o valor cru casa direto.
  if (event.amountRaw) {
    const byRawPrice = catalog.find((p) => Math.abs(p.priceCents - event.amountRaw!) <= 5);
    if (byRawPrice) return byRawPrice;
  }
  return null;
}

export function buildPrefilledCheckoutUrl(
  baseUrl: string | null,
  user?: { email?: string | null; name?: string | null; phone?: string | null } | null,
): string | null {
  if (!baseUrl) return null;
  try {
    const url = new URL(baseUrl);
    if (user?.email) url.searchParams.set('email', user.email);
    if (user?.name) url.searchParams.set('name', user.name);
    if (user?.phone) url.searchParams.set('phone', user.phone.replace(/\D/g, ''));
    return url.toString();
  } catch {
    return baseUrl;
  }
}

export function checkStoreMessageAllowance(
  store: {
    is_unlimited?: boolean | null;
    plan_status?: string | null;
    monthly_message_limit?: number | null;
    messages_used_cycle?: number | null;
    plan_period_end?: string | Date | null;
  },
  nowMs: number = Date.now(),
): MessageAllowanceResult {
  if (store.is_unlimited === true) {
    return { allowed: true, remaining: null };
  }
  if (store.plan_status === 'canceled') {
    return { allowed: false, reason: 'plan_canceled', remaining: 0 };
  }
  if (store.plan_period_end) {
    const endMs = new Date(store.plan_period_end).getTime();
    if (Number.isFinite(endMs) && endMs < nowMs) {
      return { allowed: false, reason: 'plan_expired', remaining: 0 };
    }
  }
  const limit = Number(store.monthly_message_limit ?? 0);
  const used = Number(store.messages_used_cycle ?? 0);
  const remaining = Math.max(0, limit - used);
  if (used >= limit) {
    return { allowed: false, reason: 'limit_reached', remaining: 0 };
  }
  return { allowed: true, remaining };
}
