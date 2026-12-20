import { config } from '../config.js';

export type PixProviderName = 'mock' | 'mercadopago' | 'asaas';

export interface CreatePixInput {
  provider: PixProviderName;
  apiKey: string | null;
  orderId: string;
  amount: number;
  description: string;
  customerName: string;
}

export interface CreatePixResult {
  paymentId: string;
  qrCode: string;
  provider: PixProviderName;
}

export interface NormalizedPixWebhook {
  externalId: string;
  pixPaymentId: string | null;
  orderId: string | null;
  status: 'paid' | 'pending' | 'cancelled';
}

function buildMockBrCode(orderId: string, amount: number): string {
  const compactId = orderId.replace(/-/g, '').slice(0, 20).toUpperCase();
  const formattedAmt = amount.toFixed(2);
  return `00020126580014BR.GOV.BCB.PIX0136kairos-mock-${compactId}520400005303986540${formattedAmt.length}${formattedAmt}5802BR5916KAIROS VENDEDOR6008SOROCABA62070503***6304MOCK`;
}

/**
 * Camada desacoplada para geração de Pix dinâmico (mock para testes, Mercado Pago ou Asaas).
 *
 * Fail-closed: em produção o mock NUNCA gera BR Code (seria um código falso e
 * impagável) e um provedor real sem chave também não — o erro sobe para a IA,
 * que avisa o cliente que o Pix está indisponível.
 */
export async function createDynamicPix(input: CreatePixInput): Promise<CreatePixResult> {
  const { provider, apiKey, orderId, amount, description, customerName } = input;

  if (provider === 'mock') {
    if (config.isProduction) {
      throw new Error(
        'Pix dinâmico indisponível: a loja ainda não configurou um provedor de pagamento real (Mercado Pago ou Asaas). Oriente o cliente a pagar por outro meio.',
      );
    }
    return {
      provider: 'mock',
      paymentId: `mock_pix_${orderId}`,
      qrCode: buildMockBrCode(orderId, amount),
    };
  }

  if (!apiKey || !apiKey.trim()) {
    throw new Error(
      `Pix dinâmico indisponível: falta a chave de API do provedor "${provider}". Configure a chave no painel da loja.`,
    );
  }

  if (provider === 'mercadopago') {
    const res = await fetch('https://api.mercadopago.com/v1/payments', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'X-Idempotency-Key': `kairos-${orderId}`,
      },
      body: JSON.stringify({
        transaction_amount: Number(amount.toFixed(2)),
        description,
        payment_method_id: 'pix',
        external_reference: orderId,
        payer: {
          email: `pedido.${orderId.slice(0, 8)}@kairos.local`,
          first_name: customerName || 'Cliente',
        },
      }),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Mercado Pago Pix falhou (${res.status}): ${txt.slice(0, 200)}`);
    }

    const data = (await res.json()) as Record<string, any>;
    const qrCode = String(data.point_of_interaction?.transaction_data?.qr_code ?? '');
    if (!qrCode) {
      throw new Error('Mercado Pago não retornou código Pix Copia e Cola.');
    }
    return {
      provider: 'mercadopago',
      paymentId: String(data.id),
      qrCode,
    };
  }

  if (provider === 'asaas') {
    const dueDate = new Date().toISOString().slice(0, 10);
    const chargeRes = await fetch('https://api.asaas.com/v3/payments', {
      method: 'POST',
      headers: {
        access_token: apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        billingType: 'PIX',
        value: Number(amount.toFixed(2)),
        dueDate,
        description,
        externalReference: orderId,
      }),
    });

    if (!chargeRes.ok) {
      const txt = await chargeRes.text().catch(() => '');
      throw new Error(`Asaas Pix falhou (${chargeRes.status}): ${txt.slice(0, 200)}`);
    }

    const charge = (await chargeRes.json()) as Record<string, any>;
    const paymentId = String(charge.id);

    const qrRes = await fetch(`https://api.asaas.com/v3/payments/${encodeURIComponent(paymentId)}/pixQrCode`, {
      headers: { access_token: apiKey },
    });
    if (!qrRes.ok) {
      throw new Error(`Asaas não retornou QR Code Pix (${qrRes.status}).`);
    }
    const qrJson = (await qrRes.json()) as Record<string, any>;
    return {
      provider: 'asaas',
      paymentId,
      qrCode: String(qrJson.payload ?? ''),
    };
  }

  throw new Error(`Provedor de Pix não suportado: ${provider}`);
}

/**
 * Normaliza o payload de webhook Pix vindo de Mock, Mercado Pago ou Asaas.
 */
export function parsePixWebhook(provider: PixProviderName, body: unknown): NormalizedPixWebhook | null {
  if (!body || typeof body !== 'object') return null;
  const p = body as Record<string, any>;

  if (provider === 'mercadopago') {
    const rawId = p.data?.id ?? p.id ?? null;
    if (!rawId) return null;
    const action = String(p.action ?? p.status ?? '').toLowerCase();
    const isPaid = action.includes('approved') || action.includes('paid');
    const isCancelled = action.includes('cancelled') || action.includes('refunded') || action.includes('rejected');
    return {
      externalId: String(p.id ?? `mp_${rawId}_${action}`),
      pixPaymentId: String(rawId),
      orderId: typeof p.external_reference === 'string' ? p.external_reference : null,
      status: isPaid ? 'paid' : isCancelled ? 'cancelled' : 'pending',
    };
  }

  if (provider === 'asaas') {
    const payment = (p.payment ?? {}) as Record<string, any>;
    const paymentId = payment.id ?? null;
    const event = String(p.event ?? '').toUpperCase();
    if (!paymentId) return null;
    const isPaid = event === 'PAYMENT_RECEIVED' || event === 'PAYMENT_CONFIRMED';
    const isCancelled =
      event === 'PAYMENT_OVERDUE' || event === 'PAYMENT_DELETED' || event === 'PAYMENT_REFUNDED';
    return {
      externalId: String(p.id ?? `asaas_${paymentId}_${event}`),
      pixPaymentId: String(paymentId),
      orderId: typeof payment.externalReference === 'string' ? payment.externalReference : null,
      status: isPaid ? 'paid' : isCancelled ? 'cancelled' : 'pending',
    };
  }

  // Mock / genérico
  const paymentId = p.pix_payment_id ?? p.paymentId ?? null;
  const orderId = p.order_id ?? p.orderId ?? null;
  // Sem status explícito o pagamento NÃO é considerado pago (fail-closed):
  // antes, um payload vazio marcava o pedido como pago.
  const rawStatus = String(p.status ?? '').toLowerCase();
  if (!paymentId && !orderId) return null;
  const status = ['paid', 'pago', 'approved', 'confirmed'].includes(rawStatus)
    ? 'paid'
    : ['cancelled', 'cancelado', 'refunded'].includes(rawStatus)
      ? 'cancelled'
      : 'pending';

  return {
    externalId: String(p.event_id ?? p.externalId ?? `mock_${paymentId ?? orderId}_${status}`),
    pixPaymentId: paymentId ? String(paymentId) : null,
    orderId: orderId ? String(orderId) : null,
    status,
  };
}
