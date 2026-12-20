import { config } from '../config.js';
import { sanitizePhone } from '../utils/crypto.js';

export type WhatsAppProvider = 'waha' | 'evolution';

export interface IncomingWhatsAppMessage {
  provider: WhatsAppProvider;
  instance: string;
  fromPhone: string;
  pushName: string | null;
  text: string | null;
  imageUrl: string | null;
  audioUrl: string | null;
  messageId: string | null;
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

function normalizePhoneFromJid(jid: string | undefined | null): string {
  if (!jid) return '';
  return sanitizePhone(jid.split('@')[0] ?? '');
}

/**
 * Faz o parse unificado de webhooks vindos do WAHA ou da Evolution API.
 * Ignora mensagens enviadas pela própria loja (fromMe), grupos (@g.us) e status.
 */
export function parseIncomingWebhook(body: unknown): IncomingWhatsAppMessage | null {
  if (!body || typeof body !== 'object') return null;
  const payload = body as Record<string, any>;

  // ---- Formato WAHA (event: "message" | "message.any") ----
  if (typeof payload.event === 'string' && payload.payload && typeof payload.payload === 'object') {
    if (payload.event !== 'message' && payload.event !== 'message.any') return null;
    const p = payload.payload as Record<string, any>;
    if (p.fromMe === true) return null;

    const fromJid = String(p.from ?? p.chatId ?? '');
    if (!fromJid || fromJid.includes('@g.us') || fromJid === 'status@broadcast') return null;

    const fromPhone = normalizePhoneFromJid(fromJid);
    if (!fromPhone) return null;

    const instance = String(payload.session ?? 'default');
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

    const instance = String(payload.instance ?? 'default');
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

export async function ensureSessionAndGetQr(
  provider: WhatsAppProvider,
  instanceName: string,
  webhookUrl: string,
): Promise<QrResult> {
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
      return {
        connected: false,
        status: 'ERROR',
        qrBase64: null,
        qrText: null,
        error: 'WAHA Core aceita apenas 1 sessão. Troque o Gateway WhatsApp para Evolution API na aba Minha Loja.',
      };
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
): Promise<ConnectionStatusResult> {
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
): Promise<boolean> {
  const cleanPhone = sanitizePhone(phone);
  if (!cleanPhone || !text.trim()) return false;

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
