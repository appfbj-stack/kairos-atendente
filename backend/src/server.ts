import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { config } from './config.js';
import { checkDbHealth, pool } from './db/pool.js';
import { startReservationExpiryCron } from './jobs/reservationExpiryCron.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { caktoRoutes } from './routes/cakto.js';
import { orderRoutes } from './routes/orders.js';
import { productRoutes } from './routes/products.js';
import { publicCatalogRoutes } from './routes/publicCatalog.js';
import { storeRoutes } from './routes/stores.js';
import { uploadRoutes } from './routes/uploads.js';
import { webhookRoutes } from './routes/webhooks.js';
import { collectProductionSecretProblems } from './utils/secretPolicy.js';

export function redactSensitiveUrl(rawUrl: string): string {
  return rawUrl.replace(/([?&](?:secret|token|apikey|api_key|key)=)[^&]+/gi, '$1[REDACTED]');
}

export async function buildServer() {
  const app = Fastify({
    logger:
      config.nodeEnv !== 'test'
        ? {
            serializers: {
              req(request) {
                return {
                  method: request.method,
                  url: typeof request.url === 'string' ? redactSensitiveUrl(request.url) : request.url,
                  host: request.headers?.host,
                  remoteAddress: request.ip,
                  remotePort: request.socket?.remotePort,
                };
              },
            },
          }
        : false,
    bodyLimit: 5 * 1024 * 1024,
    trustProxy: true,
  });

  await app.register(helmet, { contentSecurityPolicy: false });

  const allowedOrigins = new Set([
    config.publicAppUrl,
    'http://localhost:3252',
    'http://127.0.0.1:3252',
  ]);
  await app.register(cors, {
    credentials: true,
    origin: (origin, cb) => {
      if (!origin || allowedOrigins.has(origin.replace(/\/+$/, ''))) {
        cb(null, true);
        return;
      }
      cb(null, false);
    },
  });

  await app.register(rateLimit, {
    max: 120,
    timeWindow: '1 minute',
    keyGenerator: (req) => {
      const cfIp = req.headers['cf-connecting-ip'];
      if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
      return req.ip;
    },
  });

  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as unknown as { rawBody?: string }).rawBody = typeof body === 'string' ? body : String(body);
    try {
      const parsed = typeof body === 'string' && body.length > 0 ? JSON.parse(body) : {};
      done(null, parsed);
    } catch (err) {
      const badJsonErr = err as Error & { statusCode?: number };
      badJsonErr.statusCode = 400;
      done(badJsonErr, undefined);
    }
  });

  app.get('/health', async (_req, reply) => {
    const dbOk = await checkDbHealth();
    return reply.code(dbOk ? 200 : 503).send({
      status: dbOk ? 'ok' : 'degraded',
      service: 'kairos-vendedor-api',
      db: dbOk,
      whatsappProvider: config.whatsappProvider,
      pixProvider: config.pixProvider,
    });
  });

  await app.register(authRoutes);
  await app.register(adminRoutes);
  await app.register(caktoRoutes);
  await app.register(storeRoutes);
  await app.register(productRoutes);
  await app.register(orderRoutes);
  await app.register(publicCatalogRoutes);
  await app.register(uploadRoutes);
  await app.register(webhookRoutes);

  return app;
}

async function start() {
  if (config.nodeEnv === 'production') {
    const secretProblems = collectProductionSecretProblems({
      jwtSecret: config.jwtSecret,
      encryptionKeyHex: config.encryptionKeyHex,
    });
    if (secretProblems.length > 0) {
      throw new Error(
        `Segredos inseguros em producao: ${secretProblems.join(' | ')}. ` +
          'Gere valores aleatorios: JWT_SECRET com 64+ caracteres e ENCRYPTION_KEY com 64 hex (openssl rand -hex 32).',
      );
    }
    if (config.pixProvider === 'mock') {
      console.warn(
        '[kairos-vendedor-api] PIX_PROVIDER=mock em produção: nenhum Pix real será gerado (fail-closed).',
      );
    }
    if (config.webhookAllowLegacyGlobalSecret) {
      console.warn(
        '[kairos-vendedor-api] WEBHOOK_ALLOW_LEGACY_GLOBAL_SECRET ativo: o segredo global ainda valida para qualquer loja. Desligue após migrar as sessões WAHA.',
      );
    }
  }
  const app = await buildServer();
  const cron = startReservationExpiryCron(60_000);

  const shutdown = async () => {
    cron.stop();
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await app.listen({ port: config.port, host: '0.0.0.0' });
  console.log(`[kairos-vendedor-api] rodando na porta ${config.port}`);
}

const isDirectRun = process.argv[1]?.includes('server.');
if (isDirectRun) {
  void start();
}
