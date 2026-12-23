export interface NicheTemplate {
  niche: string;
  display_name: string;
  icon: string;
  variation_hint: string;
}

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

export interface Store {
  id: string;
  slug: string;
  name: string;
  niche: string;
  logo_url: string | null;
  primary_color: string;
  address: string | null;
  business_hours: string | null;
  instagram_url: string | null;
  delivery_fee: DeliveryFeeConfig;
  pix_provider: 'mock' | 'mercadopago' | 'asaas';
  pix_key_configured?: boolean;
  whatsapp_provider: 'waha' | 'evogo';
  webhook_secret_configured?: boolean;
  evolution_instance: string | null;
  ai_enabled: boolean;
  owner_phone: string;
  agent_instructions?: string | null;
  welcome_message?: string | null;
}

export interface Product {
  id: string;
  store_id?: string;
  name: string;
  description: string | null;
  price: number;
  image_url: string | null;
  product_url?: string | null;
  variations: ProductVariation[];
  active: boolean;
}

export interface OrderItem {
  productId: string;
  name: string;
  variation: string | null;
  quantity: number;
  unitPrice: number;
  subtotal: number;
}

export interface Order {
  id: string;
  customer_phone: string;
  customer_name: string | null;
  items: OrderItem[];
  delivery_type: 'retirada' | 'entrega';
  delivery_address: string | null;
  delivery_fee: number;
  total: number;
  status: 'pendente' | 'reservado' | 'pago' | 'entregue' | 'cancelado';
  pix_qr_code: string | null;
  pix_payment_id: string | null;
  reserved_until: string | null;
  paid_at: string | null;
  created_at: string;
}

export interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
  at: string;
}

export interface Conversation {
  id: string;
  customer_phone: string;
  customer_name: string | null;
  ai_paused: boolean;
  pause_reason: string | null;
  messages: ConversationMessage[];
  updated_at: string;
}

export interface UsageBucket {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface UsageLogRow {
  id: string;
  customer_phone: string | null;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number;
  created_at: string;
}

export interface PlanCatalogItem {
  slug: 'basico' | 'pro' | 'escala';
  name: string;
  tagline: string;
  priceMonthly: number;
  priceCents: number;
  messagesPerMonth: number;
  maxImages?: number;
  popular: boolean;
  badge: string;
  features: string[];
  checkoutUrl: string | null;
  caktoConfigured: boolean;
}

export interface PlansResponse {
  provider: 'cakto';
  trialMessages: number;
  trialDays?: number;
  salesWhatsappPhone: string;
  plans: PlanCatalogItem[];
}

export interface StorePlanState {
  slug: string;
  isUnlimited: boolean;
  status: string;
  messagesUsed: number;
  messageLimit: number | null;
  remainingMessages: number | null;
  periodEnd: string | null;
  blocked?: boolean;
  blockReason?: 'plan_expired' | 'limit_reached' | 'plan_canceled' | null;
  daysRemaining?: number | null;
  hasFeedback?: boolean;
}

export interface StoreUsageResponse {
  isMaster?: boolean;
  limitMode: 'unlimited' | 'capped' | string;
  activeModel?: string;
  fallbackModel?: string;
  usdToBrl?: number;
  plan?: StorePlanState;
  messages?: {
    today: number;
    last30Days: number;
    allTime: number;
    conversationsTotal: number;
  };
  storage?: {
    imagesUsed: number;
    imageLimit: number | null;
    remainingImages: number | null;
  };
  countingRule?: string;
  recentMessages?: Array<{
    id: string;
    customer_phone: string | null;
    created_at: string;
  }>;
  today?: UsageBucket;
  month?: UsageBucket;
  allTime?: UsageBucket;
  recent?: UsageLogRow[];
}

export interface AdminOverview {
  storesTotal: number;
  usersTotal: number;
  productsActive: number;
  ordersTotal: number;
  ordersPaid: number;
  revenuePaid: number;
  conversationsTotal: number;
  aiPausedCount: number;
}

export interface AdminStoreRow {
  id: string;
  slug: string;
  name: string;
  niche: string;
  owner_phone: string;
  owner_email: string | null;
  whatsapp_provider: string;
  evolution_instance: string | null;
  pix_provider: string;
  ai_enabled: boolean;
  plan_slug?: string;
  monthly_message_limit?: number | null;
  messages_used_cycle?: number;
  is_unlimited?: boolean;
  plan_status?: string;
  plan_period_end?: string | null;
  products_count: number;
  orders_count: number;
  created_at: string;
}

export interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  role: string;
  active: boolean;
  store_id: string;
  store_name: string;
  store_slug: string;
  created_at: string;
}

export interface AdminOrderRow {
  id: string;
  store_id: string;
  store_name: string;
  store_slug: string;
  customer_phone: string;
  customer_name: string | null;
  items: OrderItem[];
  delivery_type: 'retirada' | 'entrega';
  delivery_address: string | null;
  total: number;
  status: Order['status'];
  created_at: string;
}

export interface PublicStoreResponse {
  store: {
    slug: string;
    name: string;
    niche: string;
    logoUrl: string | null;
    primaryColor: string;
    address: string | null;
    businessHours: string | null;
    instagramUrl: string | null;
    deliveryFee: DeliveryFeeConfig;
    whatsappPhone: string;
  };
  products: Array<{
    id: string;
    name: string;
    description: string | null;
    price: number;
    imageUrl: string | null;
    productUrl?: string | null;
    variations: ProductVariation[];
  }>;
}

const RAW_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:3251').replace(/\/+$/, '');
const API_BASE = RAW_BASE.endsWith('/api') ? RAW_BASE.slice(0, -4) : RAW_BASE;

const TOKEN_KEY = 'kairos_vendedor_token';

export function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  if (token) {
    window.localStorage.setItem(TOKEN_KEY, token);
  } else {
    window.localStorage.removeItem(TOKEN_KEY);
  }
}

async function apiRequest<T>(
  method: string,
  path: string,
  body?: unknown,
  auth = true,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth) {
    const token = getToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) {
    const error = new Error(data.message || data.error || `Erro HTTP ${res.status}`) as Error & {
      code?: string;
      status?: number;
      details?: Record<string, any>;
    };
    error.code = typeof data.error === 'string' ? data.error : undefined;
    error.status = res.status;
    error.details = data;
    throw error;
  }
  return data as T;
}

export const api = {
  niches: () => apiRequest<{ niches: NicheTemplate[] }>('GET', '/api/niches', undefined, false),
  plans: () => apiRequest<PlansResponse>('GET', '/api/plans', undefined, true),

  auth: {
    register: (payload: {
      ownerName: string;
      email: string;
      password: string;
      storeName: string;
      slug: string;
      niche: string;
      ownerPhone: string;
    }) => apiRequest<{ token: string; user: any; store: Store }>('POST', '/api/auth/register', payload, false),
    login: (email: string, password: string, storeSlug?: string) =>
      apiRequest<{ token: string; user: any; store: Store }>(
        'POST',
        '/api/auth/login',
        { email, password, ...(storeSlug ? { storeSlug } : {}) },
        false,
      ),
    me: () => apiRequest<{ user: any }>('GET', '/api/auth/me'),
  },

  store: {
    get: () => apiRequest<{ store: Store }>('GET', '/api/store'),
    update: (payload: Record<string, unknown>) =>
      apiRequest<{ store: Store }>('PUT', '/api/store', payload),
    generateQr: () =>
      apiRequest<{
        provider: 'waha' | 'evogo';
        instance: string;
        connected: boolean;
        status: string;
        qrBase64: string | null;
        qrText: string | null;
        error?: string | null;
      }>('POST', '/api/store/whatsapp/qr'),
    whatsappStatus: () =>
      apiRequest<{
        provider: 'waha' | 'evogo';
        instance: string;
        connected: boolean;
        status: string;
        phone: string | null;
      }>('GET', '/api/store/whatsapp/status'),
    webhook: () =>
      apiRequest<{
        provider: 'waha' | 'evogo';
        instance: string;
        webhookUrl: string;
        secret: string | null;
        header: string;
        configured: boolean;
      }>('GET', '/api/store/whatsapp/webhook'),
    rotateWebhookSecret: () =>
      apiRequest<{
        ok: boolean;
        provider: 'waha' | 'evogo';
        instance: string;
        webhookUrl: string;
        secret: string;
        header: string;
        appliedToGateway: boolean;
      }>('POST', '/api/store/whatsapp/webhook/rotate'),
    usage: () => apiRequest<StoreUsageResponse>('GET', '/api/store/usage'),
    sendFeedback: (payload: { rating: number; comment?: string | null; context?: string }) =>
      apiRequest<{ ok: boolean }>('POST', '/api/store/feedback', payload),
  },

  uploads: {
    image: (dataUrl: string) =>
      apiRequest<{ url: string; filename: string; used?: number; limit?: number | null }>(
        'POST',
        '/api/uploads/image',
        { dataUrl },
      ),
  },

  products: {
    list: () => apiRequest<{ products: Product[] }>('GET', '/api/products'),
    create: (payload: {
      name: string;
      description?: string | null;
      price: number;
      imageUrl?: string | null;
      productUrl?: string | null;
      variations: ProductVariation[];
      active: boolean;
    }) => apiRequest<{ product: Product }>('POST', '/api/products', payload),
    update: (id: string, payload: Record<string, unknown>) =>
      apiRequest<{ product: Product }>('PUT', `/api/products/${encodeURIComponent(id)}`, payload),
    remove: (id: string) =>
      apiRequest<{ ok: boolean }>('DELETE', `/api/products/${encodeURIComponent(id)}`),
  },

  orders: {
    list: () => apiRequest<{ orders: Order[] }>('GET', '/api/orders'),
    updateStatus: (id: string, status: Order['status']) =>
      apiRequest<{ order: Order }>('PATCH', `/api/orders/${encodeURIComponent(id)}/status`, { status }),
  },

  conversations: {
    list: () => apiRequest<{ conversations: Conversation[] }>('GET', '/api/conversations'),
    toggleAi: (id: string, aiPaused: boolean, reason?: string) =>
      apiRequest<{ conversation: Conversation }>(
        'PATCH',
        `/api/conversations/${encodeURIComponent(id)}/ai`,
        { aiPaused, reason },
      ),
  },

  publicStore: (slug: string) =>
    apiRequest<PublicStoreResponse>('GET', `/api/public/stores/${encodeURIComponent(slug)}`, undefined, false),

  admin: {
    overview: () => apiRequest<{ overview: AdminOverview }>('GET', '/api/admin/overview'),
    stores: () => apiRequest<{ stores: AdminStoreRow[] }>('GET', '/api/admin/stores'),
    toggleStoreAi: (id: string, aiEnabled: boolean) =>
      apiRequest<{ store: { id: string; ai_enabled: boolean } }>(
        'PATCH',
        `/api/admin/stores/${encodeURIComponent(id)}/ai`,
        { aiEnabled },
      ),
    updateStorePlan: (
      id: string,
      payload: {
        planSlug?: 'trial' | 'basico' | 'pro' | 'escala' | 'ilimitado';
        isUnlimited?: boolean;
        monthlyMessageLimit?: number | null;
        resetCycle?: boolean;
      },
    ) =>
      apiRequest<{ store: Partial<AdminStoreRow> }>(
        'PATCH',
        `/api/admin/stores/${encodeURIComponent(id)}/plan`,
        payload,
      ),
    deleteStore: (id: string) =>
      apiRequest<{ ok: boolean }>('DELETE', `/api/admin/stores/${encodeURIComponent(id)}`),
    users: () => apiRequest<{ users: AdminUserRow[] }>('GET', '/api/admin/users'),
    setUserStatus: (id: string, active: boolean) =>
      apiRequest<{ user: { id: string; active: boolean } }>(
        'PATCH',
        `/api/admin/users/${encodeURIComponent(id)}/status`,
        { active },
      ),
    orders: () => apiRequest<{ orders: AdminOrderRow[] }>('GET', '/api/admin/orders'),
  },
};

export function formatBrl(value: number | string): string {
  const num = Number(value) || 0;
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
