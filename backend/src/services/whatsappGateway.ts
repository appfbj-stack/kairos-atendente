import { config } from '../config.js';
import { sanitizePhone } from '../utils/crypto.js';

export type WhatsAppProvider = 'waha';

export interface IncomingWhatsAppMessage {
  provider: WhatsAppProvider;
  instance: string;
  fromPhone: string;
  pushName: string | null;
  text: string | null;
  imageUrl: string | null;
  audioUrl: string | null;
  messageId: string | null;
  imageMessageId?: string | null;
  audioMessageId?: string | null;
}

export interface QrResult {
  connected: boolean;
  status: string;
  qrBase64: string | null;
  qrText: string | null;
  error?: string | null;
}

export interface ConnectionStatusResult {
  connected: boolean;
  status: string;
  phone: string | null;
}

export interface WahaWebhookConfig {
  url: string;
  events: string[];
  customHeaders?: { name: string; value: string }[];
}

/** Eventos do WAHA usados pelo Atendente (inclui mudança de status da sessão). */
export const WAHA_WEBHOOK_EVENTS = ['message.any', 'session.status'] as const;

export function normalizePhoneFromJid(jid: string | undefined | null): string {
  if (!jid) return '';
  const beforeAt = jid.split('@')[0] ?? '';
  const beforeDevice = beforeAt.split(':')[0] ?? '';
  return sanitizePhone(beforeDevice);
}

/**
 * Monta a configuração de webhook do WAHA.
 * O segredo da loja vai em `customHeaders` (header `x-webhook-secret`), e não
 * na URL: assim ele não aparece em log de proxy, histórico nem no painel do WAHA.
 */
export function buildWahaWebhookConfig(webhookUrl: string, secret?: string | null): WahaWebhookConfig {
  const cfg: WahaWebhookConfig = {
    url: webhookUrl,
    events: [...WAHA_WEBHOOK_EVENTS],
  };
  const clean = (secret ?? '').trim();
  if (clean) {
    cfg.customHeaders = [{ name: 'x-webhook-secret', value: clean }];
  }
  return cfg;
}

/**
 * Faz o parse do webhook do WAHA.
 * Ignora mensagens enviadas pela própria loja (fromMe), grupos (@g.us) e status.
 */
export function parseIncomingWebhook(
  body: unknown,
  fallbackInstance?: string,
): IncomingWhatsAppMessage | null {
  if (!body || typeof body !== 'object') return null;
  const payload = body as Record<string, any>;

  const event = typeof payload.event === 'string' ? payload.event : '';
  if (!event.startsWith('message')) return null;
  if (!payload.payload || typeof payload.payload !== 'object') return null;

  const p = payload.payload as Record<string, any>;
  if (p.fromMe === true) return null;

  const fromJid = pickBestJid([p.from, p.chatId]);
  if (!fromJid || fromJid.includes('@g.us') || fromJid === 'status@broadcast') return null;

  const fromPhone = normalizePhoneFromJid(fromJid);
  if (!fromPhone) return null;

  const instance = String(payload.session ?? fallbackInstance ?? 'default');
  const text = typeof p.body === 'string' && p.body.trim() ? p.body.trim() : null;
  const mediaUrl = typeof p.media?.url === 'string' ? p.media.url : null;
  const mimetype = String(p.media?.mimetype ?? '');
  const isImage = Boolean(p.hasMedia && (mimetype.startsWith('image/') || p.type === 'image'));
  const isAudio = Boolean(
    p.hasMedia && (mimetype.startsWith('audio/') || p.type === 'ptt' || p.type === 'audio'),
  );

  if (!text && !mediaUrl) return null;

  return {
    provider: 'waha',
    instance,
    fromPhone,
    pushName: typeof p._data?.notifyName === 'string' ? p._data.notifyName : null,
    text,
    imageUrl: isImage ? mediaUrl : null,
    audioUrl: isAudio ? mediaUrl : null,
    messageId: typeof p.id === 'string' ? p.id : null,
  };
}

/**
 * Escolhe o JID mais útil: o WhatsApp às vezes entrega o contato como `@lid`
 * (identificador opaco). Quando existe um JID com telefone real, ele ganha.
 */
function pickBestJid(candidates: unknown[]): string {
  const cleaned = candidates
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter((v) => v.length > 0);
  if (!cleaned.length) return '';
  if (cleaned.some((v) => v.includes('@g.us') || v === 'status@broadcast')) {
    return cleaned.find((v) => v.includes('@g.us') || v === 'status@broadcast') ?? '';
  }
  return cleaned.find((v) => !v.includes('@lid')) ?? cleaned[0] ?? '';
}

/**
 * Extrai o nome da sessão WAHA do corpo do webhook.
 * O WAHA envia `session` no topo do corpo; a query string é apenas legado.
 */
export function extractSessionName(body: unknown, query?: unknown): string {
  const b = (body ?? {}) as Record<string, any>;
  const q = (query ?? {}) as Record<string, any>;
  const candidates = [b?.session, b?.payload?.session, q?.instance, q?.session];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return '';
}

const PRIVATE_IPV4_RE =
  /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/;
const INTERNAL_HOSTNAMES = new Set([
  'localhost',
  'postgres',
  'backend',
  'frontend',
  'waha',
  'redis',
  'host.docker.internal',
]);

/**
 * Bloqueia URLs internas/privadas/não-HTTP para prevenir SSRF ao baixar mídias.
 */
export function isSafePublicHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return false;
    if (INTERNAL_HOSTNAMES.has(host)) return false;
    if (host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
      return false;
    }
    if (PRIVATE_IPV4_RE.test(host)) return false;
    // Bloqueia hostnames internos de container sem ponto (ex.: "api", "db")
    if (!host.includes('.') && !host.includes(':')) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * O WAHA monta a URL de mídia com o próprio hostname (default `localhost`),
 * que é inalcançável a partir de outro container. Reescrevemos o host/porta
 * para a origem configurada do gateway preservando o caminho.
 * Retorna null quando a URL não é HTTP(S).
 */
export function resolveWahaMediaUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (isSafePublicHttpUrl(rawUrl)) return parsed.toString();

    const base = new URL(config.wahaApiUrl);
    const rewritten = new URL(base.toString());
    rewritten.pathname = parsed.pathname;
    rewritten.search = parsed.search;
    return rewritten.toString();
  } catch {
    return null;
  }
}

function wahaHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.wahaApiKey) h['X-Api-Key'] = config.wahaApiKey;
  return h;
}

function normalizeQrBase64(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:image/')) return trimmed;
  return `data:image/png;base64,${trimmed}`;
}

export async function ensureSessionAndGetQr(
  instanceName: string,
  webhookUrl: string,
  webhookSecret?: string | null,
): Promise<QrResult> {
  const body = {
    name: instanceName,
    config: {
      webhooks: webhookUrl ? [buildWahaWebhookConfig(webhookUrl, webhookSecret)] : [],
    },
  };

  const startRes = await fetch(`${config.wahaApiUrl}/api/sessions/start`, {
    method: 'POST',
    headers: wahaHeaders(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);

  if (!startRes) {
    return {
      connected: false,
      status: 'ERROR',
      qrBase64: null,
      qrText: null,
      error: 'Gateway WAHA inacessível. Verifique se o serviço do WhatsApp está no ar.',
    };
  }

  if (startRes.status === 422) {
    // 422 aqui = "a sessão JÁ existe (ou já está started)" — NÃO é limite de
    // sessões do WAHA Core. Conferido contra o WAHA 2026.11.1:
    //   POST /api/sessions/start -> 422 {"Session 'x' is already started."}
    // A sessão continua válida; o que falta é o pareamento. Segue para o QR.
    const existingRes = await fetch(
      `${config.wahaApiUrl}/api/sessions/${encodeURIComponent(instanceName)}`,
      { headers: wahaHeaders(), signal: AbortSignal.timeout(6000) },
    ).catch(() => null);
    if (existingRes && existingRes.ok) {
      const existing = (await existingRes.json().catch(() => ({}))) as Record<string, any>;
      if (existing.status === 'WORKING') {
        return { connected: true, status: 'WORKING', qrBase64: null, qrText: null, error: null };
      }
    }
  }

  if (startRes.ok) {
    const data = (await startRes.json().catch(() => ({}))) as Record<string, any>;
    if (data.status === 'WORKING') {
      return { connected: true, status: 'WORKING', qrBase64: null, qrText: null, error: null };
    }
  }

  const qrRes = await fetch(
    `${config.wahaApiUrl}/api/${encodeURIComponent(instanceName)}/auth/qr?format=image`,
    { headers: wahaHeaders(), signal: AbortSignal.timeout(8000) },
  ).catch(() => null);

  if (qrRes && qrRes.ok) {
    const ct = qrRes.headers.get('content-type') ?? '';
    if (ct.startsWith('image/')) {
      const buf = Buffer.from(await qrRes.arrayBuffer());
      return {
        connected: false,
        status: 'SCAN_QR_CODE',
        qrBase64: `data:${ct};base64,${buf.toString('base64')}`,
        qrText: null,
        error: null,
      };
    }
    const json = (await qrRes.json().catch(() => ({}))) as Record<string, any>;
    return {
      connected: false,
      status: 'SCAN_QR_CODE',
      qrBase64: normalizeQrBase64(json.data),
      qrText: typeof json.value === 'string' ? json.value : null,
      error: null,
    };
  }

  return {
    connected: false,
    status: 'STARTING',
    qrBase64: null,
    qrText: null,
    error: 'A sessão WAHA está iniciando. Clique em Gerar QR Code novamente em alguns segundos.',
  };
}

/**
 * Atualiza o webhook de uma sessão EXISTENTE sem recriar a sessão.
 * `PUT /api/sessions/:session` reinicia a sessão, mas preserva as credenciais
 * (ou seja: não exige novo pareamento do WhatsApp).
 */
export async function updateWahaSessionWebhook(
  instanceName: string,
  webhookUrl: string,
  webhookSecret?: string | null,
): Promise<boolean> {
  if (!webhookUrl) return false;
  const res = await fetch(
    `${config.wahaApiUrl}/api/sessions/${encodeURIComponent(instanceName)}`,
    {
      method: 'PUT',
      headers: wahaHeaders(),
      body: JSON.stringify({
        config: { webhooks: [buildWahaWebhookConfig(webhookUrl, webhookSecret)] },
      }),
      signal: AbortSignal.timeout(20000),
    },
  ).catch(() => null);
  return Boolean(res && res.ok);
}

export async function getConnectionStatus(instanceName: string): Promise<ConnectionStatusResult> {
  const res = await fetch(
    `${config.wahaApiUrl}/api/sessions/${encodeURIComponent(instanceName)}`,
    { headers: wahaHeaders(), signal: AbortSignal.timeout(6000) },
  ).catch(() => null);
  if (!res || !res.ok) {
    return { connected: false, status: 'DISCONNECTED', phone: null };
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, any>;
  const status = String(json.status ?? 'UNKNOWN');
  const meId = typeof json.me?.id === 'string' ? json.me.id : null;
  return {
    connected: status === 'WORKING',
    status,
    phone: meId ? normalizePhoneFromJid(meId) : null,
  };
}

export async function sendText(
  instanceName: string,
  phone: string,
  text: string,
): Promise<boolean> {
  const cleanPhone = sanitizePhone(phone);
  if (!cleanPhone || !text.trim()) return false;

  const res = await fetch(`${config.wahaApiUrl}/api/sendText`, {
    method: 'POST',
    headers: wahaHeaders(),
    body: JSON.stringify({
      session: instanceName,
      chatId: `${cleanPhone}@c.us`,
      text,
    }),
    signal: AbortSignal.timeout(6000),
  }).catch(() => null);
  return Boolean(res && res.ok);
}

export interface DownloadedMedia {
  base64: string;
  mimetype: string;
}

function stripDataPrefix(raw: string, defaultMime: string): DownloadedMedia {
  const m = raw.trim().match(/^data:([^;]+)(?:;[^,]*)?;base64,(.+)$/s);
  if (m && m[1] && m[2]) {
    return { mimetype: m[1].trim(), base64: m[2].trim() };
  }
  return { mimetype: defaultMime, base64: raw.trim() };
}

/**
 * Baixa a mídia de uma mensagem.
 * URL interna do WAHA -> reescreve para a origem do gateway e usa a chave da API.
 * URL pública -> busca direta (sem credencial).
 */
export async function downloadMediaBase64(
  _instanceName: string,
  _messageId: string | null,
  kind: 'audio' | 'image',
  fallbackUrl?: string | null,
): Promise<DownloadedMedia | null> {
  const defaultMime = kind === 'audio' ? 'audio/mpeg' : 'image/jpeg';

  if (fallbackUrl && fallbackUrl.startsWith('data:')) {
    return stripDataPrefix(fallbackUrl, defaultMime);
  }

  if (fallbackUrl) {
    const resolved = resolveWahaMediaUrl(fallbackUrl);
    if (resolved) {
      const isInternal = !isSafePublicHttpUrl(fallbackUrl);
      const res = await fetch(resolved, {
        headers: isInternal ? wahaHeaders() : {},
        signal: AbortSignal.timeout(15000),
      }).catch(() => null);
      if (res && res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 0 && buf.length <= 10 * 1024 * 1024) {
          const ct = (res.headers.get('content-type') ?? defaultMime).split(';')[0]!.trim();
          return { base64: buf.toString('base64'), mimetype: ct || defaultMime };
        }
      }
    }
  }

  return null;
}
