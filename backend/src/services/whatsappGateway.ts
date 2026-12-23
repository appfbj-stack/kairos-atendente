import crypto from 'node:crypto';
import { config } from '../config.js';
import { sanitizePhone } from '../utils/crypto.js';

export type WhatsAppProvider = 'waha' | 'evogo';

export interface IncomingWhatsAppMessage {
  provider: WhatsAppProvider;
  instance: string;
  fromPhone: string;
  /**
   * JID exato do chat de origem (ex.: `118412583911520@lid`).
   *
   * O WhatsApp migrou chats 1:1 para endereçamento LID: o contato passa a
   * chegar como `<lid>@lid` e o número do telefone some do payload. Responder
   * exige o JID preservado — montar `<lid>@c.us` (LID com sufixo de telefone)
   * cria um JID que não existe: o gateway aceita o envio, mas a mensagem nunca
   * chega ao cliente.
   */
  chatJid: string;
  /** true quando o contato chegou identificado por LID (sem telefone no payload). */
  isLid: boolean;
  pushName: string | null;
  text: string | null;
  imageUrl: string | null;
  audioUrl: string | null;
  /** true quando há mídia no payload, mas sem URL para baixar o arquivo. */
  unreadableMedia: boolean;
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

/** Servidor do JID: `c.us`, `lid`, `s.whatsapp.net`, `g.us`. */
export function jidServerOf(jid: string): string {
  const at = jid.indexOf('@');
  if (at < 0) return '';
  return (jid.slice(at + 1).split(':')[0] ?? '').trim();
}

/**
 * Normaliza o JID para o formato que o WAHA entende.
 * `s.whatsapp.net` vira `c.us`; `lid` é preservado (endereçamento LID).
 */
export function normalizeChatJid(jid: string): string {
  const at = jid.indexOf('@');
  if (at < 0) return '';
  const user = jid.slice(0, at).split(':')[0] ?? '';
  const server = jidServerOf(jid);
  if (!user || !server) return '';
  if (server === 's.whatsapp.net') return `${user}@c.us`;
  return `${user}@${server}`;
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

/** Resultado do parse do webhook: a mensagem (quando há) e o motivo do descarte. */
export interface IncomingParseResult {
  message: IncomingWhatsAppMessage | null;
  reason: string;
  detail: Record<string, unknown>;
}

/**
 * Faz o parse do webhook do WAHA.
 * Ignora mensagens enviadas pela própria loja (fromMe), grupos (@g.us) e status.
 *
 * Diferente de `parseIncomingWebhook`, devolve também o motivo do descarte —
 * é o que permite auditar "chegou mensagem e o bot não respondeu" sem
 * depender de log de payload cru.
 */
export function parseIncomingWebhookDetailed(
  body: unknown,
  fallbackInstance?: string,
): IncomingParseResult {
  const drop = (reason: string, detail: Record<string, unknown> = {}): IncomingParseResult => ({
    message: null,
    reason,
    detail,
  });

  if (!body || typeof body !== 'object') return drop('body_invalido');
  const payload = body as Record<string, any>;

  // ---- Formato Evolution Go (event: "Message", data: { Info, Message }) ----
  if (
    payload.event === 'Message' &&
    payload.data &&
    typeof payload.data === 'object' &&
    payload.data.Info &&
    typeof payload.data.Info === 'object' &&
    payload.data.Message &&
    typeof payload.data.Message === 'object'
  ) {
    const info = payload.data.Info as Record<string, any>;
    const msg = payload.data.Message as Record<string, any>;
    const rawChat = typeof info.Chat === 'string' ? info.Chat.trim() : '';
    const rawSender = typeof info.Sender === 'string' ? info.Sender.trim() : '';
    const detail: Record<string, unknown> = {
      provider: 'evogo',
      event: 'Message',
      chat: rawChat || null,
      sender: rawSender || null,
      isFromMe: info.IsFromMe === true,
      isGroup: info.IsGroup === true,
      hasBase64: typeof msg.base64 === 'string' && msg.base64.trim().length > 0,
      hasMediaUrl: typeof msg.mediaUrl === 'string' && msg.mediaUrl.trim().length > 0,
    };

    if (info.IsFromMe === true) return drop('from_me', detail);
    if (
      info.IsGroup === true ||
      rawChat.includes('@g.us') ||
      rawChat === 'status@broadcast'
    ) {
      return drop('grupo_ou_status', detail);
    }

    const originJid = rawChat || rawSender;
    if (!originJid) return drop('jid_ausente', detail);

    const bestPhoneJid = pickBestJid([info.SenderAlt, info.RecipientAlt, rawChat, rawSender]);
    const fromPhone = normalizePhoneFromJid(bestPhoneJid);
    if (!fromPhone) return drop('telefone_invalido', detail);

    const isLid = jidServerOf(rawChat || originJid) === 'lid';
    const chatJid = formatEvogoNumber(originJid) || `${fromPhone}@s.whatsapp.net`;
    const instance = String(payload.instanceName ?? payload.instance ?? fallbackInstance ?? 'default');
    const pushName =
      typeof info.PushName === 'string' && info.PushName.trim() ? info.PushName.trim() : null;
    const messageId = typeof info.ID === 'string' && info.ID.trim() ? info.ID.trim() : null;

    const text =
      (typeof msg.conversation === 'string' && msg.conversation.trim()) ||
      (typeof msg.extendedTextMessage?.text === 'string' && msg.extendedTextMessage.text.trim()) ||
      (typeof msg.imageMessage?.caption === 'string' && msg.imageMessage.caption.trim()) ||
      (typeof msg.videoMessage?.caption === 'string' && msg.videoMessage.caption.trim()) ||
      null;

    const rawBase64 = typeof msg.base64 === 'string' && msg.base64.trim() ? msg.base64.trim() : null;
    const rawMediaUrl =
      typeof msg.mediaUrl === 'string' && msg.mediaUrl.trim() ? msg.mediaUrl.trim() : null;

    let imageUrl: string | null = null;
    let audioUrl: string | null = null;
    if (msg.imageMessage && typeof msg.imageMessage === 'object') {
      const mime = String(msg.imageMessage.mimetype || 'image/jpeg').split(';')[0]!.trim() || 'image/jpeg';
      imageUrl = rawBase64 ? (rawBase64.startsWith('data:') ? rawBase64 : `data:${mime};base64,${rawBase64}`) : rawMediaUrl;
    } else if (msg.audioMessage && typeof msg.audioMessage === 'object') {
      const mime = String(msg.audioMessage.mimetype || 'audio/ogg').split(';')[0]!.trim() || 'audio/ogg';
      audioUrl = rawBase64 ? (rawBase64.startsWith('data:') ? rawBase64 : `data:${mime};base64,${rawBase64}`) : rawMediaUrl;
    }

    const base = {
      provider: 'evogo' as WhatsAppProvider,
      instance,
      fromPhone,
      chatJid,
      isLid,
      pushName,
      messageId,
    };

    if (!text && !imageUrl && !audioUrl) {
      if (
        msg.videoMessage ||
        msg.documentMessage ||
        msg.stickerMessage ||
        msg.imageMessage ||
        msg.audioMessage
      ) {
        return {
          message: {
            ...base,
            text: null,
            imageUrl: null,
            audioUrl: null,
            unreadableMedia: true,
          },
          reason: 'midia_sem_url',
          detail,
        };
      }
      return drop('sem_conteudo', detail);
    }

    return {
      message: {
        ...base,
        text,
        imageUrl,
        audioUrl,
        unreadableMedia: false,
      },
      reason: 'ok',
      detail,
    };
  }

  const event = typeof payload.event === 'string' ? payload.event : '';
  if (!event.startsWith('message')) return drop('evento_sem_mensagem', { event });

  if (!payload.payload || typeof payload.payload !== 'object') {
    return drop('payload_vazio', { event });
  }

  const p = payload.payload as Record<string, any>;

  // Campos seguros para log (sem corpo da mensagem e sem URL de mídia,
  // que carrega token do gateway).
  const detail: Record<string, unknown> = {
    event,
    from: typeof p.from === 'string' ? p.from : null,
    chatId: typeof p.chatId === 'string' ? p.chatId : null,
    fromMe: p.fromMe === true,
    type: typeof p.type === 'string' ? p.type : null,
    hasMedia: Boolean(p.media),
    bodyLen: typeof p.body === 'string' ? p.body.length : 0,
  };

  if (p.fromMe === true) return drop('from_me', detail);

  const fromJid = pickBestJid([p.from, p.chatId]);
  if (!fromJid) return drop('jid_ausente', detail);
  if (fromJid.includes('@g.us') || fromJid === 'status@broadcast') {
    return drop('grupo_ou_status', detail);
  }

  const fromPhone = normalizePhoneFromJid(fromJid);
  if (!fromPhone) return drop('telefone_invalido', detail);

  const instance = String(payload.session ?? fallbackInstance ?? 'default');
  const text = typeof p.body === 'string' && p.body.trim() ? p.body.trim() : null;
  const mediaUrl = typeof p.media?.url === 'string' ? p.media.url : null;
  const mimetype = String(p.media?.mimetype ?? '');
  const isImage = Boolean(p.hasMedia && (mimetype.startsWith('image/') || p.type === 'image'));
  const isAudio = Boolean(
    p.hasMedia && (mimetype.startsWith('audio/') || p.type === 'ptt' || p.type === 'audio'),
  );

  const pushName = typeof p._data?.notifyName === 'string' ? p._data.notifyName : null;
  const messageId = typeof p.id === 'string' ? p.id : null;
  const chatJid = normalizeChatJid(fromJid);
  const isLid = jidServerOf(fromJid) === 'lid';

  const base = {
    provider: 'waha' as WhatsAppProvider,
    instance,
    fromPhone,
    chatJid,
    isLid,
    pushName,
    messageId,
  };

  if (!text && !mediaUrl) {
    // Mídia presente sem URL para baixar: ainda é uma mensagem do cliente
    // (sticker, vídeo, documento). Devolvemos para o agente responder
    // pedindo o reenvio — antes o bot ficava em silêncio.
    if (p.media) {
      return {
        message: {
          ...base,
          text: null,
          imageUrl: null,
          audioUrl: null,
          unreadableMedia: true,
        },
        reason: 'midia_sem_url',
        detail,
      };
    }
    // Sem texto e sem mídia: confirmação de leitura, reação, revogação etc.
    return drop('sem_conteudo', detail);
  }

  return {
    message: {
      ...base,
      text,
      imageUrl: isImage ? mediaUrl : null,
      audioUrl: isAudio ? mediaUrl : null,
      unreadableMedia: false,
    },
    reason: 'ok',
    detail,
  };
}

/**
 * Versão enxuta do parse: devolve só a mensagem (ou null).
 */
export function parseIncomingWebhook(
  body: unknown,
  fallbackInstance?: string,
): IncomingWhatsAppMessage | null {
  return parseIncomingWebhookDetailed(body, fallbackInstance).message;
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
  const candidates = [b?.session, b?.payload?.session, b?.instanceName, b?.instance, q?.instance, q?.session];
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

function evogoHeaders(apiKey: string): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) h['apikey'] = apiKey;
  return h;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface EvogoInstanceInfo {
  id: string;
  name: string;
  token: string;
  jid?: string;
  connected?: boolean;
}

const evogoTokenCache = new Map<string, string>();

async function getEvogoInstance(instanceName: string): Promise<EvogoInstanceInfo | null> {
  if (!config.evogoApiKey) return null;
  const res = await fetch(`${config.evogoApiUrl}/instance/all`, {
    headers: evogoHeaders(config.evogoApiKey),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!res || !res.ok) return null;
  const json = (await res.json().catch(() => ({}))) as Record<string, any>;
  const list = Array.isArray(json.data) ? json.data : [];
  const found = list.find((item: any) => item && item.name === instanceName) as
    | EvogoInstanceInfo
    | undefined;
  if (found?.token) {
    evogoTokenCache.set(instanceName, found.token);
  }
  return found ?? null;
}

async function resolveEvogoToken(instanceName: string, forceRefresh = false): Promise<string> {
  if (!forceRefresh) {
    const cached = evogoTokenCache.get(instanceName);
    if (cached) return cached;
  }
  const inst = await getEvogoInstance(instanceName);
  return inst?.token ?? '';
}

async function ensureEvogoInstance(
  instanceName: string,
): Promise<{ instance: EvogoInstanceInfo | null; error: string | null }> {
  if (!config.evogoApiKey) {
    return {
      instance: null,
      error: 'EVOGO_API_KEY não configurada no servidor do Kairos Atendente.',
    };
  }
  const existing = await getEvogoInstance(instanceName);
  if (existing && existing.token) {
    return { instance: existing, error: null };
  }

  const newToken = crypto.randomBytes(24).toString('hex');
  const createRes = await fetch(`${config.evogoApiUrl}/instance/create`, {
    method: 'POST',
    headers: evogoHeaders(config.evogoApiKey),
    body: JSON.stringify({
      name: instanceName,
      token: newToken,
      advancedSettings: {
        ignoreGroups: true,
        ignoreStatus: true,
      },
    }),
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);

  if (!createRes) {
    return { instance: null, error: 'Servidor Evolution Go inacessível no momento.' };
  }
  if (createRes.status === 401 || createRes.status === 403) {
    return { instance: null, error: 'Chave EVOGO_API_KEY inválida ou sem permissão.' };
  }
  if (!createRes.ok) {
    const retry = await getEvogoInstance(instanceName);
    if (retry?.token) return { instance: retry, error: null };
    return {
      instance: null,
      error: `Falha ao criar instância na Evolution Go (HTTP ${createRes.status}).`,
    };
  }

  const json = (await createRes.json().catch(() => ({}))) as Record<string, any>;
  const data = (json.data ?? {}) as EvogoInstanceInfo;
  const token = data.token || newToken;
  evogoTokenCache.set(instanceName, token);
  return {
    instance: {
      id: data.id || '',
      name: data.name || instanceName,
      token,
      jid: data.jid,
      connected: Boolean(data.connected),
    },
    error: null,
  };
}

/**
 * A Evolution Go não envia headers customizados no webhook (`webhook_producer.go`),
 * então o segredo por loja e o nome da instância vão como query params.
 */
export function buildEvogoWebhookUrl(
  webhookUrl: string,
  instanceName: string,
  secret?: string | null,
): string {
  if (!webhookUrl) return '';
  try {
    const u = new URL(webhookUrl);
    u.searchParams.set('instance', instanceName);
    const cleanSecret = (secret ?? '').trim();
    if (cleanSecret) u.searchParams.set('secret', cleanSecret);
    return u.toString();
  } catch {
    return webhookUrl;
  }
}

/**
 * Formata o destino para a Evolution Go (`pkg/utils/utils.go` CreateJID).
 * `CreateJID` NÃO reconhece `@c.us`: convertemos `@c.us` em apenas dígitos
 * e preservamos `@lid` e `@s.whatsapp.net` (sem sufixo `:device`).
 */
export function formatEvogoNumber(target: string): string {
  const value = (target ?? '').trim();
  if (!value) return '';
  if (value.includes('@lid')) {
    const user = value.slice(0, value.indexOf('@')).split(':')[0]?.trim() ?? '';
    return user ? `${user}@lid` : '';
  }
  if (value.includes('@s.whatsapp.net')) {
    const user = value.slice(0, value.indexOf('@')).split(':')[0]?.trim() ?? '';
    return user ? `${user}@s.whatsapp.net` : '';
  }
  if (value.includes('@c.us')) {
    return sanitizePhone(value.slice(0, value.indexOf('@')).split(':')[0] ?? '');
  }
  return sanitizePhone(value);
}

export function buildEvogoTargets(target: string, fallbacks: string[] = []): string[] {
  const out: string[] = [];
  for (const raw of [target, ...fallbacks]) {
    const formatted = formatEvogoNumber(raw);
    if (formatted && !out.includes(formatted)) out.push(formatted);
  }
  return out;
}

function normalizeQrBase64(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:image/')) return trimmed;
  return `data:image/png;base64,${trimmed}`;
}

async function ensureEvogoSessionAndGetQr(
  instanceName: string,
  webhookUrl: string,
  webhookSecret?: string | null,
): Promise<QrResult> {
  const ensured = await ensureEvogoInstance(instanceName);
  if (!ensured.instance) {
    return {
      connected: false,
      status: 'ERROR',
      qrBase64: null,
      qrText: null,
      error: ensured.error ?? 'Falha ao inicializar instância Evolution Go.',
    };
  }

  const token = ensured.instance.token;
  const evogoWebhookUrl = buildEvogoWebhookUrl(webhookUrl, instanceName, webhookSecret);

  const statusBefore = await fetch(`${config.evogoApiUrl}/instance/status`, {
    headers: evogoHeaders(token),
    signal: AbortSignal.timeout(6000),
  }).catch(() => null);
  let alreadyConnected = false;
  if (statusBefore && statusBefore.ok) {
    const stJson = (await statusBefore.json().catch(() => ({}))) as Record<string, any>;
    alreadyConnected = Boolean(stJson.data?.Connected && stJson.data?.LoggedIn);
  }

  const connectRes = await fetch(`${config.evogoApiUrl}/instance/connect`, {
    method: 'POST',
    headers: evogoHeaders(token),
    body: JSON.stringify({
      webhookUrl: evogoWebhookUrl,
      subscribe: ['MESSAGE'],
      immediate: true,
    }),
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);

  if (!connectRes) {
    return {
      connected: false,
      status: 'ERROR',
      qrBase64: null,
      qrText: null,
      error: 'Servidor Evolution Go inacessível ao conectar sessão.',
    };
  }

  if (alreadyConnected) {
    return { connected: true, status: 'WORKING', qrBase64: null, qrText: null, error: null };
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await sleep(1500);

    const qrRes = await fetch(`${config.evogoApiUrl}/instance/qr`, {
      headers: evogoHeaders(token),
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);

    if (qrRes && qrRes.ok) {
      const json = (await qrRes.json().catch(() => ({}))) as Record<string, any>;
      const qrBase64 = normalizeQrBase64(json.data?.qrcode ?? json.data?.Qrcode);
      const rawCode = json.data?.code ?? json.data?.Code;
      const qrText = typeof rawCode === 'string' && rawCode.trim() ? rawCode.trim() : null;
      if (qrBase64 || qrText) {
        return {
          connected: false,
          status: 'SCAN_QR_CODE',
          qrBase64,
          qrText,
          error: null,
        };
      }
    }

    const stRes = await fetch(`${config.evogoApiUrl}/instance/status`, {
      headers: evogoHeaders(token),
      signal: AbortSignal.timeout(6000),
    }).catch(() => null);
    if (stRes && stRes.ok) {
      const stJson = (await stRes.json().catch(() => ({}))) as Record<string, any>;
      if (stJson.data?.Connected && stJson.data?.LoggedIn) {
        return { connected: true, status: 'WORKING', qrBase64: null, qrText: null, error: null };
      }
    }
  }

  return {
    connected: false,
    status: 'STARTING',
    qrBase64: null,
    qrText: null,
    error: 'A instância Evolution Go está iniciando. Clique em Gerar QR Code novamente em alguns segundos.',
  };
}

export async function ensureSessionAndGetQr(
  instanceName: string,
  webhookUrl: string,
  webhookSecret?: string | null,
  provider: WhatsAppProvider = 'waha',
): Promise<QrResult> {
  if (provider === 'evogo') {
    return ensureEvogoSessionAndGetQr(instanceName, webhookUrl, webhookSecret);
  }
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

export async function updateSessionWebhook(
  instanceName: string,
  webhookUrl: string,
  webhookSecret?: string | null,
  provider: WhatsAppProvider = 'waha',
): Promise<boolean> {
  if (!webhookUrl) return false;
  if (provider === 'evogo') {
    const token = await resolveEvogoToken(instanceName);
    if (!token) return false;
    const res = await fetch(`${config.evogoApiUrl}/instance/connect`, {
      method: 'POST',
      headers: evogoHeaders(token),
      body: JSON.stringify({
        webhookUrl: buildEvogoWebhookUrl(webhookUrl, instanceName, webhookSecret),
        subscribe: ['MESSAGE'],
        immediate: true,
      }),
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    return Boolean(res && res.ok);
  }
  return updateWahaSessionWebhook(instanceName, webhookUrl, webhookSecret);
}

export async function getConnectionStatus(
  instanceName: string,
  provider: WhatsAppProvider = 'waha',
): Promise<ConnectionStatusResult> {
  if (provider === 'evogo') {
    const inst = await getEvogoInstance(instanceName);
    if (!inst || !inst.token) {
      return { connected: false, status: 'DISCONNECTED', phone: null };
    }
    const res = await fetch(`${config.evogoApiUrl}/instance/status`, {
      headers: evogoHeaders(inst.token),
      signal: AbortSignal.timeout(6000),
    }).catch(() => null);
    if (!res || !res.ok) {
      return {
        connected: false,
        status: 'DISCONNECTED',
        phone: normalizePhoneFromJid(inst.jid) || null,
      };
    }
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    const connected = Boolean(json.data?.Connected && json.data?.LoggedIn);
    const status = connected
      ? 'WORKING'
      : json.data?.Connected
        ? 'CONNECTING'
        : 'DISCONNECTED';
    return {
      connected,
      status,
      phone: normalizePhoneFromJid(inst.jid) || null,
    };
  }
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

/**
 * Cache do mapeamento LID -> telefone.
 * O WAHA grava `lid-mapping-<lid>_reverse.json` com o telefone real do contato
 * no estado da sessão. Sem esse arquivo o app segue funcionando usando o LID
 * como identificador do contato (apenas a continuidade do histórico se perde).
 */
const lidPhoneCache = new Map<string, string | null>();

async function readLidMapping(instance: string, lid: string): Promise<string | null> {
  let raw: string;
  try {
    const { readFile } = await import('node:fs/promises');
    const candidates = [
      `${config.wahaSessionsDir}/noweb/${instance}/lid-mapping-${lid}_reverse.json`,
      `${config.wahaSessionsDir}/noweb/${instance}/lid-mapping-${lid}.json`,
      `${config.wahaSessionsDir}/${instance}/lid-mapping-${lid}_reverse.json`,
    ];
    raw = '';
    for (const path of candidates) {
      try {
        raw = await readFile(path, 'utf8');
        break;
      } catch {
        /* tenta o proximo caminho */
      }
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    const digits = typeof parsed === 'string' ? parsed.replace(/\D/g, '') : '';
    return digits.length >= 10 ? digits : null;
  } catch {
    return null;
  }
}

/**
 * Resolve o telefone por trás de um contato LID.
 * Sem o estado do WAHA montado (ou sem mapping) devolve null e o chamador
 * segue usando o LID como identificador do contato.
 */
export async function resolveLidToPhone(instance: string, lid: string): Promise<string | null> {
  if (!lid) return null;
  const key = `${instance}:${lid}`;
  const cached = lidPhoneCache.get(key);
  if (cached !== undefined) return cached;
  const phone = await readLidMapping(instance, lid);
  lidPhoneCache.set(key, phone);
  return phone;
}

/** Monta a lista de JIDs candidatos para o envio (o primeiro é o preferido). */
export function buildChatTargets(target: string, fallbacks: string[] = []): string[] {
  const out: string[] = [];
  const push = (raw: string | null | undefined): void => {
    if (!raw) return;
    const value = raw.trim();
    if (!value) return;
    if (value.includes('@')) {
      const jid = normalizeChatJid(value);
      if (jid && !out.includes(jid)) out.push(jid);
      return;
    }
    const digits = sanitizePhone(value);
    if (!digits) return;
    const jid = `${digits}@c.us`;
    if (!out.includes(jid)) out.push(jid);
  };

  push(target);
  for (const fallback of fallbacks) push(fallback);
  return out;
}

/**
 * Envia texto pelo WhatsApp.
 *
 * O destino precisa ser o JID real do chat: um contato LID tem de ser
 * respondido em `<lid>@lid` (ou no telefone, que o WAHA resolve de volta
 * para o LID). Montar `<lid>@c.us` faz o gateway aceitar o envio e a
 * mensagem nunca chegar.
 *
 * `fallbackTargets` só entra na fila quando o envio anterior falha de
 * verdade (erro do gateway) — não duplica mensagem.
 */
export async function sendText(
  instanceName: string,
  target: string,
  text: string,
  fallbackTargets: string[] = [],
  provider: WhatsAppProvider = 'waha',
): Promise<boolean> {
  if (!text.trim()) return false;

  if (provider === 'evogo') {
    const candidates = buildEvogoTargets(target, fallbackTargets);
    if (!candidates.length) return false;
    let token = await resolveEvogoToken(instanceName);
    if (!token) {
      console.warn('[evogo] token da instância não encontrado', { instance: instanceName });
      return false;
    }

    for (const number of candidates) {
      let res = await fetch(`${config.evogoApiUrl}/send/text`, {
        method: 'POST',
        headers: evogoHeaders(token),
        body: JSON.stringify({ number, text }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => null);

      if (res && res.status === 401) {
        const refreshed = await resolveEvogoToken(instanceName, true);
        if (refreshed && refreshed !== token) {
          token = refreshed;
          res = await fetch(`${config.evogoApiUrl}/send/text`, {
            method: 'POST',
            headers: evogoHeaders(token),
            body: JSON.stringify({ number, text }),
            signal: AbortSignal.timeout(8000),
          }).catch(() => null);
        }
      }

      if (res && res.ok) {
        console.info('[evogo] mensagem enviada', { instance: instanceName, number, status: res.status });
        return true;
      }

      console.warn('[evogo] falha ao enviar mensagem', {
        instance: instanceName,
        number,
        status: res?.status ?? null,
        erro: res ? `HTTP ${res.status}` : 'sem resposta do gateway',
      });
    }
    return false;
  }

  const candidates = buildChatTargets(target, fallbackTargets);
  if (!candidates.length) return false;

  for (const chatId of candidates) {
    const res = await fetch(`${config.wahaApiUrl}/api/sendText`, {
      method: 'POST',
      headers: wahaHeaders(),
      body: JSON.stringify({
        session: instanceName,
        chatId,
        text,
      }),
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);

    if (res && res.ok) {
      console.info('[waha] mensagem enviada', { instance: instanceName, chatId, status: res.status });
      return true;
    }

    console.warn('[waha] falha ao enviar mensagem', {
      instance: instanceName,
      chatId,
      status: res?.status ?? null,
      erro: res ? `HTTP ${res.status}` : 'sem resposta do gateway',
    });
  }

  return false;
}

export interface DownloadedMedia {
  base64: string;
  mimetype: string;
}

/**
 * Payload do `POST /api/sendImage` do WAHA.
 *
 * Formato conferido no build `devlikeapro/waha:noweb-2026.11.1` (NestJS):
 * a rota existe e herda `FileRequest` — o campo `file` é um `BinaryFile`
 * (`{ mimetype, filename?, data }` com `data` em base64) e aceita `caption`.
 */
export interface WahaImagePayload {
  session: string;
  chatId: string;
  file: { mimetype: string; filename?: string; data: string };
  caption?: string;
}

export function buildSendImagePayload(params: {
  instance: string;
  chatId: string;
  mimetype: string;
  filename?: string | null;
  data: string;
  caption?: string | null;
}): WahaImagePayload {
  const filename = (params.filename ?? '').trim();
  const payload: WahaImagePayload = {
    session: params.instance,
    chatId: params.chatId,
    file: {
      mimetype: params.mimetype,
      ...(filename ? { filename } : {}),
      data: params.data,
    },
  };
  const caption = (params.caption ?? '').trim();
  if (caption) payload.caption = caption;
  return payload;
}

/** MIME da imagem pela extensão da URL (uploads aceitam jpg/jpeg/png/webp). */
export function guessImageMimeType(url: string | null | undefined): string {
  const raw = String(url ?? '').split('?')[0].split('#')[0].toLowerCase();
  if (raw.endsWith('.png')) return 'image/png';
  if (raw.endsWith('.webp')) return 'image/webp';
  if (raw.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}

/** Nome do arquivo a partir da URL (o WAHA usa como nome do anexo). */
export function imageFilenameFromUrl(url: string | null | undefined): string {
  const raw = String(url ?? '').split('?')[0].split('#')[0];
  const base = raw.split('/').filter(Boolean).pop() ?? 'imagem.jpg';
  const clean = base.replace(/[^A-Za-z0-9._-]/g, '');
  return clean || 'imagem.jpg';
}

/**
 * Envia uma imagem pelo WhatsApp.
 *
 * Mesma política do `sendText`: o fallback só entra quando o envio anterior
 * falhou de verdade (erro do gateway), então a foto não é enviada duas vezes.
 */
export async function sendImage(
  instanceName: string,
  target: string,
  image: { mimetype: string; filename?: string | null; data: string },
  caption: string | null = null,
  fallbackTargets: string[] = [],
  provider: WhatsAppProvider = 'waha',
): Promise<boolean> {
  if (!image.data) return false;

  if (provider === 'evogo') {
    const candidates = buildEvogoTargets(target, fallbackTargets);
    if (!candidates.length) return false;
    let token = await resolveEvogoToken(instanceName);
    if (!token) {
      console.warn('[evogo] token da instância não encontrado', { instance: instanceName });
      return false;
    }
    // Evolution Go decodifica base64 cru (`base64.StdEncoding.DecodeString`), sem prefixo `data:...`.
    const rawBase64 = stripDataPrefix(image.data, image.mimetype || 'image/jpeg').base64;

    for (const number of candidates) {
      const payload = {
        number,
        type: 'image',
        url: rawBase64,
        caption: (caption ?? '').trim(),
        filename: (image.filename ?? '').trim() || 'imagem.jpg',
      };
      let res = await fetch(`${config.evogoApiUrl}/send/media`, {
        method: 'POST',
        headers: evogoHeaders(token),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20000),
      }).catch(() => null);

      if (res && res.status === 401) {
        const refreshed = await resolveEvogoToken(instanceName, true);
        if (refreshed && refreshed !== token) {
          token = refreshed;
          res = await fetch(`${config.evogoApiUrl}/send/media`, {
            method: 'POST',
            headers: evogoHeaders(token),
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(20000),
          }).catch(() => null);
        }
      }

      if (res && res.ok) {
        console.info('[evogo] imagem enviada', { instance: instanceName, number, status: res.status });
        return true;
      }

      console.warn('[evogo] falha ao enviar imagem', {
        instance: instanceName,
        number,
        status: res?.status ?? null,
        erro: res ? `HTTP ${res.status}` : 'sem resposta do gateway',
      });
    }
    return false;
  }

  const candidates = buildChatTargets(target, fallbackTargets);
  if (!candidates.length) return false;

  for (const chatId of candidates) {
    const body = buildSendImagePayload({
      instance: instanceName,
      chatId,
      mimetype: image.mimetype,
      filename: image.filename,
      data: image.data,
      caption,
    });
    const res = await fetch(`${config.wahaApiUrl}/api/sendImage`, {
      method: 'POST',
      headers: wahaHeaders(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    }).catch(() => null);

    if (res && res.ok) {
      console.info('[waha] imagem enviada', { instance: instanceName, chatId, status: res.status });
      return true;
    }

    console.warn('[waha] falha ao enviar imagem', {
      instance: instanceName,
      chatId,
      status: res?.status ?? null,
      erro: res ? `HTTP ${res.status}` : 'sem resposta do gateway',
    });
  }

  return false;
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
