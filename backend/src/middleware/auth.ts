import type { FastifyReply, FastifyRequest } from 'fastify';
import { pool } from '../db/pool.js';
import { verifyJwt, type AuthTokenPayload } from '../utils/crypto.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthTokenPayload;
  }
}

/**
 * Autenticação com revalidação no banco.
 *
 * O JWT sozinho não basta: um usuário desativado (ou de uma loja removida)
 * continuava operando por até 7 dias, enquanto o token não expirasse.
 * Aqui conferimos `store_users.active` e `stores.deleted_at` a cada requisição.
 */
export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    reply.code(401).send({ error: 'unauthorized', message: 'Token de autenticação ausente.' });
    return;
  }
  const token = header.slice(7).trim();

  let payload: AuthTokenPayload;
  try {
    payload = verifyJwt(token);
  } catch {
    reply.code(401).send({ error: 'invalid_token', message: 'Sessão expirada ou inválida.' });
    return;
  }

  let active = false;
  try {
    const res = await pool.query(
      `SELECT 1
       FROM store_users u
       JOIN stores s ON s.id = u.store_id
       WHERE u.id = $1
         AND u.store_id = $2
         AND u.active = TRUE
         AND s.deleted_at IS NULL
       LIMIT 1`,
      [payload.userId, payload.storeId],
    );
    active = res.rows.length > 0;
  } catch {
    // Falha de banco não pode virar "conta desativada": devolve erro de infra.
    reply.code(503).send({ error: 'auth_unavailable', message: 'Não foi possível validar a sessão agora.' });
    return;
  }

  if (!active) {
    reply.code(401).send({
      error: 'account_inactive',
      message: 'Esta conta foi desativada ou a loja foi removida. Fale com o suporte.',
    });
    return;
  }

  req.auth = payload;
}

export async function requireSuperAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(req, reply);
  if (reply.sent) return;
  if (req.auth?.role !== 'superadmin') {
    reply.code(403).send({ error: 'forbidden', message: 'Acesso restrito ao Super Admin.' });
  }
}
