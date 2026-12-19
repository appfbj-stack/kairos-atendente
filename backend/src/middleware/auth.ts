import type { FastifyReply, FastifyRequest } from 'fastify';
import { verifyJwt, type AuthTokenPayload } from '../utils/crypto.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthTokenPayload;
  }
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    reply.code(401).send({ error: 'unauthorized', message: 'Token de autenticação ausente.' });
    return;
  }
  const token = header.slice(7).trim();
  try {
    req.auth = verifyJwt(token);
  } catch {
    reply.code(401).send({ error: 'invalid_token', message: 'Sessão expirada ou inválida.' });
  }
}
