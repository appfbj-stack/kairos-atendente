import 'dotenv/config';

const nodeEnv = (process.env.NODE_ENV ?? 'development').trim();

export const config = {
  nodeEnv,
  isProduction: nodeEnv === 'production',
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
  /**
   * Gateways WhatsApp suportados: WAHA (padrão) e Evolution Go (`evogo`).
   * Cada loja escolhe o próprio provedor em `stores.whatsapp_provider`.
   */
  whatsappProvider: (process.env.WHATSAPP_PROVIDER === 'evogo' ? 'evogo' : 'waha') as 'waha' | 'evogo',
  salesWhatsappPhone: (process.env.SALES_WHATSAPP_PHONE ?? '5515991522240').replace(/\D/g, ''),
  caktoWebhookSecret: process.env.CAKTO_WEBHOOK_SECRET ?? '',
  trialMessageLimit: Number(process.env.TRIAL_MESSAGE_LIMIT ?? 500),
  trialDays: Number(process.env.TRIAL_DAYS ?? 10),
  wahaApiUrl: (process.env.WAHA_API_URL ?? 'http://127.0.0.1:8083').replace(/\/+$/, ''),
  wahaApiKey: process.env.WAHA_API_KEY ?? '',
  evogoApiUrl: (process.env.EVOGO_API_URL ?? 'https://evogo.kairostecnologia.cloud').replace(/\/+$/, ''),
  evogoApiKey: process.env.EVOGO_API_KEY ?? '',
  /**
   * Estado das sessões do WAHA montado em somente-leitura no backend.
   * É de onde sai o mapeamento LID -> telefone dos contatos (o WhatsApp
   * passou a endereçar chats 1:1 por LID). Opcional: sem ele o app continua
   * funcionando, apenas sem continuidade de histórico para contatos LID.
   */
  wahaSessionsDir: (process.env.WAHA_SESSIONS_DIR ?? '/waha-sessions').replace(/\/+$/, ''),
  /**
   * Segredo global legado do webhook. Aceito apenas durante a migração para o
   * segredo por loja; desligar com WEBHOOK_ALLOW_LEGACY_GLOBAL_SECRET=false
   * encerra a janela em que um único segredo serviria para todas as lojas.
   */
  webhookSecret: process.env.WEBHOOK_SECRET ?? '',
  webhookAllowLegacyGlobalSecret:
    (process.env.WEBHOOK_ALLOW_LEGACY_GLOBAL_SECRET ?? 'true').trim().toLowerCase() !== 'false',
  pixProvider: (process.env.PIX_PROVIDER ?? 'mock') as 'mock' | 'mercadopago' | 'asaas',
  pixWebhookSecret: process.env.PIX_WEBHOOK_SECRET ?? '',
  reservationMinutes: Number(process.env.RESERVATION_MINUTES ?? 15),
  aiDebounceMs: Number(process.env.AI_DEBOUNCE_MS ?? 3000),
} as const;
