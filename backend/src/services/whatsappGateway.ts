import { config } from '../config.js';
import { sanitizePhone } from '../utils/crypto.js';

export type WhatsAppProvider = 'orkesio' | 'evolution' | 'waha';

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

export function normalizePhoneFromJid(jid: string | undefined | null): string {
  if (!jid) return '';
  const beforeAt = jid.split('@')[0] ?? '';
  const beforeDevice = beforeAt.split(':')[0] ?? '';
  return sanitizePhone(beforeDevice);
}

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
 * Faz o parse unificado de webhooks vindos da Orkesio/UAZAPI, WAHA ou Evolution API.
 * Ignora mensagens enviadas pela própria loja (fromMe), grupos (@g.us) e status.
 */
export function parseIncomingWebhook(
  body: unknown,
  fallbackInstance?: string,
): IncomingWhatsAppMessage | null {
  if (!body || typeof body !== 'object') return null;
  const payload = body as Record<string, any>;

  // ---- Formato Orkesio v3 (type: "message.received") ----
  if (
    payload.type === 'message.received' &&
    payload.data &&
    typeof payload.data === 'object' &&
    payload.data.message &&
    typeof payload.data.message === 'object'
  ) {
    const m = payload.data.message as Record<string, any>;
    const chat = (payload.data.chat ?? {}) as Record<string, any>;
    if (m.direction && m.direction !== 'in') return null;
    if (chat.is_group === true) return null;

    const fromJid = pickBestJid([m.author?.phone, chat.phone, m.author?.id, chat.id]);
    if (!fromJid || fromJid.includes('@g.us') || fromJid === 'status@broadcast') return null;

    const fromPhone = normalizePhoneFromJid(fromJid);
    if (!fromPhone) return null;

    const msgType = String(m.type ?? '').toLowerCase();
    const text =
      (typeof m.text === 'string' && m.text.trim()) ||
      (typeof m.caption === 'string' && m.caption.trim()) ||
      null;
    const mediaUrl =
      typeof m.media_url === 'string'
        ? m.media_url
        : typeof m.media?.url === 'string'
          ? m.media.url
          : null;
    const imageUrl = msgType === 'image' ? mediaUrl : null;
    const audioUrl = msgType === 'audio' || msgType === 'ptt' ? mediaUrl : null;
    if (!text && !imageUrl && !audioUrl) return null;

    const instance =
      (fallbackInstance && fallbackInstance.trim()) ||
      String(payload.inbox?.name ?? payload.inbox?.id ?? 'default');

    return {
      provider: 'orkesio',
      instance,
      fromPhone,
      pushName:
        typeof m.author?.name === 'string'
          ? m.author.name
          : typeof chat.name === 'string'
            ? chat.name
            : null,
      text,
      imageUrl,
      audioUrl,
      messageId: typeof m.id === 'string' ? m.id : null,
    };
  }

  // ---- Formato UAZAPI v2 legado (EventType: "messages") ----
  if (
    String(payload.EventType ?? payload.event ?? '').toLowerCase() === 'messages' &&
    payload.message &&
    typeof payload.message === 'object'
  ) {
    const m = payload.message as Record<string, any>;
    const chat = (payload.chat ?? {}) as Record<string, any>;
    if (m.fromMe === true || m.wasSentByApi === true || m.isGroup === true || chat.wa_isGroup === true) {
      return null;
    }

    const fromJid = pickBestJid([m.sender_pn, chat.phone, m.chatid, chat.wa_chatid, m.sender]);
    if (!fromJid || fromJid.includes('@g.us') || fromJid === 'status@broadcast') return null;

    const fromPhone = normalizePhoneFromJid(fromJid);
    if (!fromPhone) return null;

    const messageId =
      typeof m.messageid === 'string' && m.messageid.trim()
        ? m.messageid.trim()
        : typeof m.id === 'string' && m.id.trim()
          ? m.id.trim()
          : null;
    const text =
      (typeof m.text === 'string' && m.text.trim()) ||
      (typeof m.content === 'string' && m.content.trim()) ||
      (typeof m.content?.caption === 'string' && m.content.caption.trim()) ||
      (typeof m.content?.text === 'string' && m.content.text.trim()) ||
      null;
    const msgType = `${String(m.messageType ?? '')} ${String(m.type ?? '')} ${String(m.mediaType ?? '')}`.toLowerCase();
    const isImage = msgType.includes('image');
    const isAudio = msgType.includes('audio') || msgType.includes('ptt');
    const mediaUrl =
      typeof m.fileURL === 'string' && m.fileURL.trim()
        ? m.fileURL.trim()
        : typeof m.mediaUrl === 'string' && m.mediaUrl.trim()
          ? m.mediaUrl.trim()
          : typeof m.content?.URL === 'string' && m.content.URL.trim()
            ? m.content.URL.trim()
            : null;
    const imageUrl = isImage ? (mediaUrl || (messageId ? 'orkesio:image' : null)) : null;
    const audioUrl = isAudio ? (mediaUrl || (messageId ? 'orkesio:audio' : null)) : null;
    if (!text && !imageUrl && !audioUrl) return null;

    const instance =
      (fallbackInstance && fallbackInstance.trim()) ||
      String(payload.instanceName ?? payload.instance ?? 'default');

    return {
      provider: 'orkesio',
      instance,
      fromPhone,
      pushName:
        typeof m.senderName === 'string'
          ? m.senderName
          : typeof chat.name === 'string'
            ? chat.name
            : null,
      text,
      imageUrl,
      audioUrl,
      messageId,
    };
  }

  // ---- Formato WAHA (event: "message" | "message.any") ----
  if (typeof payload.event === 'string' && payload.payload && typeof payload.payload === 'object') {
    if (payload.event !== 'message' && payload.event !== 'message.any') return null;
    const p = payload.payload as Record<string, any>;
    if (p.fromMe === true) return null;

    const fromJid = String(p.from ?? p.chatId ?? '');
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

  // ---- Formato Evolution API (event: "messages.upsert") ----
  if (
    typeof payload.event === 'string' &&
    payload.event.toLowerCase() === 'messages.upsert' &&
    payload.data &&
    typeof payload.data === 'object'
  ) {
    const d = payload.data as Record<string, any>;
    const key = (d.key ?? {}) as Record<string, any>;
    if (key.fromMe === true) return null;

    const remoteJid = String(key.remoteJid ?? '');
    if (!remoteJid || remoteJid.includes('@g.us') || remoteJid === 'status@broadcast') return null;

    const fromPhone = normalizePhoneFromJid(remoteJid);
    if (!fromPhone) return null;

    const instance = String(payload.instance ?? fallbackInstance ?? 'default');
    const msg = (d.message ?? {}) as Record<string, any>;

    const text =
      (typeof msg.conversation === 'string' && msg.conversation.trim()) ||
      (typeof msg.extendedTextMessage?.text === 'string' && msg.extendedTextMessage.text.trim()) ||
      (typeof msg.imageMessage?.caption === 'string' && msg.imageMessage.caption.trim()) ||
      null;

    const imageUrl =
      typeof msg.imageMessage?.url === 'string'
        ? msg.imageMessage.url
        : typeof d.message?.base64 === 'string' && msg.imageMessage
          ? `data:${msg.imageMessage.mimetype || 'image/jpeg'};base64,${d.message.base64}`
          : null;

    const audioUrl =
      typeof msg.audioMessage?.url === 'string'
        ? msg.audioMessage.url
        : typeof d.message?.base64 === 'string' && msg.audioMessage
          ? `data:${msg.audioMessage.mimetype || 'audio/ogg'};base64,${d.message.base64}`
          : null;

    if (!text && !imageUrl && !audioUrl) return null;

    return {
      provider: 'evolution',
      instance,
      fromPhone,
      pushName: typeof d.pushName === 'string' ? d.pushName : null,
      text: text || null,
      imageUrl,
      audioUrl,
      messageId: typeof key.id === 'string' ? key.id : null,
    };
  }

  return null;
}

function orkesioHeaders(token: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    token,
  };
}

export function resolveOrkesioToken(
  instanceToken?: string | null,
  allowServerDefault = false,
): string {
  const own = (instanceToken ?? '').trim();
  if (own) return own;
  return allowServerDefault ? config.orkesioInstanceToken.trim() : '';
}

const PRIVATE_IPV4_RE =
  /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/;
const INTERNAL_HOSTNAMES = new Set([
  'localhost',
  'postgres',
  'backend',
  'frontend',
  'evolution',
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

function wahaHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.wahaApiKey) h['X-Api-Key'] = config.wahaApiKey;
  return h;
}

function evolutionHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.evolutionApiKey) h['apikey'] = config.evolutionApiKey;
  return h;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeQrBase64(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:image/')) return trimmed;
  return `data:image/png;base64,${trimmed}`;
}

function parseOrkesioStatus(json: Record<string, any>): {
  connected: boolean;
  status: string;
  qrBase64: string | null;
  qrText: string | null;
  phone: string | null;
} {
  const connected = Boolean(
    json.status?.connected === true || json.instance?.status === 'connected',
  );
  const status = String(
    json.instance?.status ?? (connected ? 'connected' : 'disconnected'),
  );
  const qrBase64 = normalizeQrBase64(json.instance?.qrcode ?? json.qrcode ?? json.base64);
  const rawPair = json.instance?.paircode ?? json.paircode;
  const qrText = typeof rawPair === 'string' && rawPair.trim() ? rawPair.trim() : null;
  const rawPhone = String(json.status?.jid ?? json.instance?.owner ?? '');
  const phone = normalizePhoneFromJid(rawPhone) || null;
  return { connected, status, qrBase64, qrText, phone };
}

export async function ensureSessionAndGetQr(
  provider: WhatsAppProvider,
  instanceName: string,
  webhookUrl: string,
  instanceToken?: string | null,
  allowDefaultOrkesio = false,
): Promise<QrResult> {
  if (provider === 'orkesio') {
    const token = resolveOrkesioToken(instanceToken, allowDefaultOrkesio);
    if (!token) {
      return {
        connected: false,
        status: 'ERROR',
        qrBase64: null,
        qrText: null,
        error:
          'Informe seu token próprio da Orkesio na aba Minha Loja ou selecione Evolution API (QR Code grátis incluso).',
      };
    }

    const configureWebhook = async () => {
      if (!webhookUrl) return;
      await fetch(`${config.orkesioApiUrl}/webhook`, {
        method: 'POST',
        headers: orkesioHeaders(token),
        body: JSON.stringify({
          enabled: true,
          url: webhookUrl,
          events: ['messages', 'connection'],
          excludeMessages: ['wasSentByApi', 'isGroupYes'],
          addUrlEvents: false,
          addUrlTypesMessages: false,
        }),
        signal: AbortSignal.timeout(6000),
      }).catch(() => null);
    };

    const statusRes = await fetch(`${config.orkesioApiUrl}/instance/status`, {
      headers: orkesioHeaders(token),
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);

    if (!statusRes) {
      return {
        connected: false,
        status: 'ERROR',
        qrBase64: null,
        qrText: null,
        error: 'Servidor Orkesio/UAZAPI inacessível no momento.',
      };
    }

    if (statusRes.status === 401 || statusRes.status === 403) {
      return {
        connected: false,
        status: 'ERROR',
        qrBase64: null,
        qrText: null,
        error: 'Token Orkesio/UAZAPI inválido ou expirado.',
      };
    }

    if (statusRes.ok) {
      const statusJson = (await statusRes.json().catch(() => ({}))) as Record<string, any>;
      const parsed = parseOrkesioStatus(statusJson);
      await configureWebhook();
      if (parsed.connected) {
        return {
          connected: true,
          status: 'connected',
          qrBase64: null,
          qrText: null,
          error: null,
        };
      }
      if (parsed.qrBase64 || parsed.qrText) {
        return {
          connected: false,
          status: 'SCAN_QR_CODE',
          qrBase64: parsed.qrBase64,
          qrText: parsed.qrText,
          error: null,
        };
      }
    } else {
      await configureWebhook();
    }

    const connectRes = await fetch(`${config.orkesioApiUrl}/instance/connect`, {
      method: 'POST',
      headers: orkesioHeaders(token),
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);

    if (connectRes && connectRes.ok) {
      const json = (await connectRes.json().catch(() => ({}))) as Record<string, any>;
      const parsed = parseOrkesioStatus(json);
      if (parsed.connected) {
        return { connected: true, status: 'connected', qrBase64: null, qrText: null, error: null };
      }
      if (parsed.qrBase64 || parsed.qrText) {
        return {
          connected: false,
          status: 'SCAN_QR_CODE',
          qrBase64: parsed.qrBase64,
          qrText: parsed.qrText,
          error: null,
        };
      }
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await sleep(1500);
      const pollRes = await fetch(`${config.orkesioApiUrl}/instance/status`, {
        headers: orkesioHeaders(token),
        signal: AbortSignal.timeout(8000),
      }).catch(() => null);
      if (!pollRes || !pollRes.ok) continue;
      const pollJson = (await pollRes.json().catch(() => ({}))) as Record<string, any>;
      const parsed = parseOrkesioStatus(pollJson);
      if (parsed.connected) {
        return { connected: true, status: 'connected', qrBase64: null, qrText: null, error: null };
      }
      if (parsed.qrBase64 || parsed.qrText) {
        return {
          connected: false,
          status: 'SCAN_QR_CODE',
          qrBase64: parsed.qrBase64,
          qrText: parsed.qrText,
          error: null,
        };
      }
    }

    return {
      connected: false,
      status: 'STARTING',
      qrBase64: null,
      qrText: null,
      error: 'Orkesio iniciando geração do QR Code. Clique em Gerar QR Code novamente em 5 segundos.',
    };
  }

  if (provider === 'waha') {
    const startUrl = `${config.wahaApiUrl}/api/sessions/start`;
    const body = {
      name: instanceName,
      config: {
        webhooks: webhookUrl
          ? [{ url: webhookUrl, events: ['message'] }]
          : [],
      },
    };
    const startRes = await fetch(startUrl, {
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
        error: 'Gateway WAHA inacessível. Recomenda-se usar Evolution API nas configurações da loja.',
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

  // ---- Evolution API ----
  const stateRes = await fetch(
    `${config.evolutionApiUrl}/instance/connectionState/${encodeURIComponent(instanceName)}`,
    { headers: evolutionHeaders(), signal: AbortSignal.timeout(5000) },
  ).catch(() => null);

  if (stateRes && stateRes.ok) {
    const stateJson = (await stateRes.json().catch(() => ({}))) as Record<string, any>;
    if (stateJson.instance?.state === 'open') {
      return { connected: true, status: 'open', qrBase64: null, qrText: null, error: null };
    }
  }

  const createRes = await fetch(`${config.evolutionApiUrl}/instance/create`, {
    method: 'POST',
    headers: evolutionHeaders(),
    body: JSON.stringify({
      instanceName,
      qrcode: true,
      integration: 'WHATSAPP-BAILEYS',
      webhook: webhookUrl
        ? { url: webhookUrl, byEvents: false, base64: true, events: ['MESSAGES_UPSERT'] }
        : undefined,
    }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);

  if (!createRes) {
    return {
      connected: false,
      status: 'ERROR',
      qrBase64: null,
      qrText: null,
      error: 'Gateway Evolution API inacessível. Verifique se o serviço está ativo.',
    };
  }

  if (createRes.status === 401) {
    return {
      connected: false,
      status: 'ERROR',
      qrBase64: null,
      qrText: null,
      error: 'Chave de autenticação do gateway WhatsApp inválida.',
    };
  }

  if (createRes.ok) {
    const json = (await createRes.json().catch(() => ({}))) as Record<string, any>;
    const qrBase64 = normalizeQrBase64(json.qrcode?.base64 ?? json.base64);
    const qrText =
      typeof json.qrcode?.code === 'string'
        ? json.qrcode.code
        : typeof json.code === 'string'
          ? json.code
          : null;
    if (qrBase64 || qrText) {
      return { connected: false, status: 'SCAN_QR_CODE', qrBase64, qrText, error: null };
    }
  } else if ((createRes.status === 403 || createRes.status === 409) && webhookUrl) {
    await fetch(`${config.evolutionApiUrl}/webhook/set/${encodeURIComponent(instanceName)}`, {
      method: 'POST',
      headers: evolutionHeaders(),
      body: JSON.stringify({
        webhook: {
          enabled: true,
          url: webhookUrl,
          webhookByEvents: false,
          webhookBase64: true,
          events: ['MESSAGES_UPSERT'],
        },
      }),
      signal: AbortSignal.timeout(6000),
    }).catch(() => null);
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(1500);

    const connectRes = await fetch(
      `${config.evolutionApiUrl}/instance/connect/${encodeURIComponent(instanceName)}`,
      { headers: evolutionHeaders(), signal: AbortSignal.timeout(8000) },
    ).catch(() => null);

    if (connectRes && connectRes.ok) {
      const json = (await connectRes.json().catch(() => ({}))) as Record<string, any>;
      if (json.instance?.state === 'open') {
        return { connected: true, status: 'open', qrBase64: null, qrText: null, error: null };
      }
      const qrBase64 = normalizeQrBase64(json.base64 ?? json.qrcode?.base64);
      const qrText =
        typeof json.code === 'string'
          ? json.code
          : typeof json.qrcode?.code === 'string'
            ? json.qrcode.code
            : null;
      if (qrBase64 || qrText) {
        return {
          connected: false,
          status: String(json.instance?.state ?? 'SCAN_QR_CODE'),
          qrBase64,
          qrText,
          error: null,
        };
      }
    }
  }

  return {
    connected: false,
    status: 'STARTING',
    qrBase64: null,
    qrText: null,
    error: 'A sessão WhatsApp está iniciando. Clique em Gerar QR Code novamente em 5 segundos.',
  };
}

export async function getConnectionStatus(
  provider: WhatsAppProvider,
  instanceName: string,
  instanceToken?: string | null,
  allowDefaultOrkesio = false,
): Promise<ConnectionStatusResult> {
  if (provider === 'orkesio') {
    const token = resolveOrkesioToken(instanceToken, allowDefaultOrkesio);
    if (!token) {
      return { connected: false, status: 'TOKEN_MISSING', phone: null };
    }
    const res = await fetch(`${config.orkesioApiUrl}/instance/status`, {
      headers: orkesioHeaders(token),
      signal: AbortSignal.timeout(6000),
    }).catch(() => null);
    if (!res || !res.ok) {
      return { connected: false, status: 'DISCONNECTED', phone: null };
    }
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    const parsed = parseOrkesioStatus(json);
    return {
      connected: parsed.connected,
      status: parsed.status,
      phone: parsed.phone,
    };
  }

  if (provider === 'waha') {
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

  const res = await fetch(
    `${config.evolutionApiUrl}/instance/connectionState/${encodeURIComponent(instanceName)}`,
    { headers: evolutionHeaders(), signal: AbortSignal.timeout(6000) },
  ).catch(() => null);
  if (!res || !res.ok) {
    return { connected: false, status: 'DISCONNECTED', phone: null };
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, any>;
  const state = String(json.instance?.state ?? 'close');
  return { connected: state === 'open', status: state, phone: null };
}

export async function sendText(
  provider: WhatsAppProvider,
  instanceName: string,
  phone: string,
  text: string,
  instanceToken?: string | null,
  allowDefaultOrkesio = false,
): Promise<boolean> {
  const cleanPhone = sanitizePhone(phone);
  if (!cleanPhone || !text.trim()) return false;

  if (provider === 'orkesio') {
    const token = resolveOrkesioToken(instanceToken, allowDefaultOrkesio);
    if (!token) return false;
    const res = await fetch(`${config.orkesioApiUrl}/send/text`, {
      method: 'POST',
      headers: orkesioHeaders(token),
      body: JSON.stringify({
        number: cleanPhone,
        text,
      }),
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    return Boolean(res && res.ok);
  }

  if (provider === 'waha') {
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

  const res = await fetch(
    `${config.evolutionApiUrl}/message/sendText/${encodeURIComponent(instanceName)}`,
    {
      method: 'POST',
      headers: evolutionHeaders(),
      body: JSON.stringify({
        number: cleanPhone,
        text,
      }),
      signal: AbortSignal.timeout(6000),
    },
  ).catch(() => null);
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

export async function downloadMediaBase64(
  provider: WhatsAppProvider,
  _instanceName: string,
  messageId: string | null,
  kind: 'audio' | 'image',
  fallbackUrl?: string | null,
  instanceToken?: string | null,
  allowDefaultOrkesio = false,
): Promise<DownloadedMedia | null> {
  const defaultMime = kind === 'audio' ? 'audio/mpeg' : 'image/jpeg';

  if (fallbackUrl && fallbackUrl.startsWith('data:')) {
    return stripDataPrefix(fallbackUrl, defaultMime);
  }

  if (provider === 'orkesio' && messageId) {
    const token = resolveOrkesioToken(instanceToken, allowDefaultOrkesio);
    if (token) {
      const payload =
        kind === 'audio'
          ? { id: messageId, return_base64: true, generate_mp3: true, return_link: false, transcribe: false }
          : { id: messageId, return_base64: true, return_link: false };
      const res = await fetch(`${config.orkesioApiUrl}/message/download`, {
        method: 'POST',
        headers: orkesioHeaders(token),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      }).catch(() => null);

      if (res && res.ok) {
        const json = (await res.json().catch(() => ({}))) as Record<string, any>;
        const raw = json.base64Data ?? json.base64;
        const rawMime =
          typeof json.mimetype === 'string' && json.mimetype.trim()
            ? json.mimetype.trim().split(';')[0]!.trim()
            : defaultMime;
        if (typeof raw === 'string' && raw.trim().length > 20) {
          return stripDataPrefix(raw, rawMime || defaultMime);
        }
      }
    }
  }

  if (
    fallbackUrl &&
    isSafePublicHttpUrl(fallbackUrl) &&
    !fallbackUrl.toLowerCase().includes('.enc')
  ) {
    const res = await fetch(fallbackUrl, { signal: AbortSignal.timeout(10000) }).catch(() => null);
    if (res && res.ok) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 0 && buf.length <= 10 * 1024 * 1024) {
        const ct = (res.headers.get('content-type') ?? defaultMime).split(';')[0]!.trim();
        return { base64: buf.toString('base64'), mimetype: ct || defaultMime };
      }
    }
  }

  return null;
}
