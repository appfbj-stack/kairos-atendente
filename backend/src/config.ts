import 'dotenv/config';

export const config = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3251),
  databaseUrl:
    process.env.DATABASE_URL ??
    'postgresql://vendedor:vendedor@localhost:5432/kairos_vendedor',
  jwtSecret: process.env.JWT_SECRET ?? 'dev_only_jwt_secret_change_in_prod_64chars',
  encryptionKeyHex:
    process.env.ENCRYPTION_KEY ??
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  publicAppUrl: (process.env.PUBLIC_APP_URL ?? 'https://atendente.kairostecnologia.cloud').replace(/\/+$/, ''),
  uploadDir: process.env.UPLOAD_DIR ?? './uploads',
  openRouterApiKey: process.env.OPENROUTER_API_KEY ?? '',
  openRouterModel: process.env.OPENROUTER_MODEL ?? 'google/gemini-2.5-flash-lite',
  openRouterFallbackModel: process.env.OPENROUTER_FALLBACK_MODEL ?? 'openai/gpt-4o-mini',
  whatsappProvider: (process.env.WHATSAPP_PROVIDER ?? 'orkesio') as 'orkesio' | 'evolution' | 'waha',
  salesWhatsappPhone: (process.env.SALES_WHATSAPP_PHONE ?? '5515991522240').replace(/\D/g, ''),
  caktoWebhookSecret: process.env.CAKTO_WEBHOOK_SECRET ?? '',
  trialMessageLimit: Number(process.env.TRIAL_MESSAGE_LIMIT ?? 500),
  trialDays: Number(process.env.TRIAL_DAYS ?? 10),
  orkesioApiUrl: (process.env.ORKESIO_API_URL ?? 'https://httpskairoscom.uazapi.com').replace(/\/+$/, ''),
  orkesioInstanceToken: process.env.ORKESIO_INSTANCE_TOKEN ?? '',
  wahaApiUrl: (process.env.WAHA_API_URL ?? 'http://127.0.0.1:8083').replace(/\/+$/, ''),
  wahaApiKey: process.env.WAHA_API_KEY ?? '',
  evolutionApiUrl: (process.env.EVOLUTION_API_URL ?? 'http://127.0.0.1:3253').replace(/\/+$/, ''),
  evolutionApiKey: process.env.EVOLUTION_API_KEY ?? '',
  webhookSecret: process.env.WEBHOOK_SECRET ?? '',
  pixProvider: (process.env.PIX_PROVIDER ?? 'mock') as 'mock' | 'mercadopago' | 'asaas',
  pixWebhookSecret: process.env.PIX_WEBHOOK_SECRET ?? '',
  reservationMinutes: Number(process.env.RESERVATION_MINUTES ?? 15),
  aiDebounceMs: Number(process.env.AI_DEBOUNCE_MS ?? 3000),
} as const;
