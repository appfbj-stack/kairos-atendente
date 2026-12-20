import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { pool } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { getStoreImageLimit } from '../services/caktoService.js';

const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB por imagem
const ORPHAN_MAX_AGE_MS = 10 * 60_000; // 10 min de tolerância para rascunho não salvo
const SAFE_FILENAME_RE = /^[a-z0-9_-]+\.(jpg|jpeg|png|webp)$/i;
const UPLOAD_URL_FILENAME_RE = /\/api\/uploads\/([a-z0-9_-]+\.(?:jpg|jpeg|png|webp))$/i;

const uploadBodySchema = z.object({
  dataUrl: z.string().min(20).max(5 * 1024 * 1024),
});

export interface DecodedImageUpload {
  ext: 'jpg' | 'png' | 'webp';
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  buffer: Buffer;
}

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const resolvedUploadDir = path.resolve(config.uploadDir);

export function getStorePrefix(storeId: string): string {
  return storeId.replace(/[^a-z0-9]/gi, '').slice(0, 12).toLowerCase() || 'store';
}

export function extractOwnedUploadFilename(
  url: string | null | undefined,
  storeId: string,
): string | null {
  if (!url) return null;
  const match = UPLOAD_URL_FILENAME_RE.exec(url.trim());
  if (!match) return null;
  const filename = match[1]!;
  if (!SAFE_FILENAME_RE.test(filename)) return null;
  const prefix = `${getStorePrefix(storeId)}_`;
  return filename.toLowerCase().startsWith(prefix) ? filename : null;
}

function matchesMagicBytes(buf: Buffer, kind: 'jpg' | 'png' | 'webp'): boolean {
  if (kind === 'jpg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (kind === 'png') {
    return (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  // WebP: RIFF....WEBP
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

/**
 * Decodifica e valida uma imagem em data URL verificando tipo MIME permitido,
 * tamanho máximo (2 MB) e assinatura binária real (magic bytes).
 */
export function validateAndDecodeImageDataUrl(dataUrl: string): DecodedImageUpload | null {
  const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!match) return null;

  const declared = match[1]!.toLowerCase();
  const base64Body = match[2]!.replace(/\s+/g, '');
  const buffer = Buffer.from(base64Body, 'base64');

  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) return null;

  let kind: 'jpg' | 'png' | 'webp';
  if (declared === 'jpeg' || declared === 'jpg') {
    kind = 'jpg';
  } else if (declared === 'png') {
    kind = 'png';
  } else if (declared === 'webp') {
    kind = 'webp';
  } else {
    return null;
  }

  if (!matchesMagicBytes(buffer, kind)) return null;

  const mime =
    kind === 'jpg' ? 'image/jpeg' : kind === 'png' ? 'image/png' : 'image/webp';

  return { ext: kind, mime, buffer };
}

/**
 * Conta quantas imagens pertencem à loja no disco e remove órfãs antigas (>10 min)
 * que não estão mais referenciadas em produtos nem na logo da loja.
 */
export async function countAndPruneStoreUploads(storeId: string): Promise<number> {
  let entries: string[];
  try {
    entries = await readdir(resolvedUploadDir);
  } catch (err: any) {
    if (err?.code === 'ENOENT') return 0;
    throw err;
  }

  const prefix = `${getStorePrefix(storeId)}_`;
  const ownedFiles = entries.filter((f) => f.toLowerCase().startsWith(prefix) && SAFE_FILENAME_RE.test(f));
  if (!ownedFiles.length) return 0;

  const [prodRes, storeRes] = await Promise.all([
    pool.query(`SELECT image_url FROM products WHERE store_id = $1 AND image_url IS NOT NULL`, [storeId]),
    pool.query(`SELECT logo_url FROM stores WHERE id = $1 AND logo_url IS NOT NULL LIMIT 1`, [storeId]),
  ]);

  const referenced = new Set<string>();
  for (const row of prodRes.rows) {
    const fn = extractOwnedUploadFilename(row.image_url as string | null, storeId);
    if (fn) referenced.add(fn.toLowerCase());
  }
  if (storeRes.rows[0]?.logo_url) {
    const fn = extractOwnedUploadFilename(storeRes.rows[0].logo_url as string | null, storeId);
    if (fn) referenced.add(fn.toLowerCase());
  }

  const now = Date.now();
  let remaining = 0;

  for (const file of ownedFiles) {
    if (referenced.has(file.toLowerCase())) {
      remaining++;
      continue;
    }
    const fullPath = path.resolve(resolvedUploadDir, file);
    if (!fullPath.startsWith(resolvedUploadDir + path.sep)) continue;
    try {
      const info = await stat(fullPath);
      if (now - info.mtimeMs > ORPHAN_MAX_AGE_MS) {
        await unlink(fullPath).catch(() => undefined);
      } else {
        remaining++;
      }
    } catch {
      // Arquivo já removido
    }
  }

  return remaining;
}

/**
 * Remove do disco uma imagem antiga da loja caso nenhum produto nem a logo
 * continuem referenciando essa URL.
 */
export async function cleanupUnusedStoreUpload(
  storeId: string,
  oldUrl: string | null | undefined,
): Promise<void> {
  const filename = extractOwnedUploadFilename(oldUrl, storeId);
  if (!filename) return;

  const [prodRef, storeRef] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::int AS cnt FROM products WHERE store_id = $1 AND image_url = $2`,
      [storeId, oldUrl],
    ),
    pool.query(
      `SELECT COUNT(*)::int AS cnt FROM stores WHERE id = $1 AND logo_url = $2`,
      [storeId, oldUrl],
    ),
  ]);

  const totalRefs =
    (Number(prodRef.rows[0]?.cnt) || 0) + (Number(storeRef.rows[0]?.cnt) || 0);
  if (totalRefs > 0) return;

  const fullPath = path.resolve(resolvedUploadDir, filename);
  if (!fullPath.startsWith(resolvedUploadDir + path.sep)) return;
  await unlink(fullPath).catch(() => undefined);
}

export async function uploadRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/api/uploads/image',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const parsed = uploadBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'validation_error',
          message: 'Imagem inválida ou ausente.',
        });
      }

      const decoded = validateAndDecodeImageDataUrl(parsed.data.dataUrl);
      if (!decoded) {
        return reply.code(400).send({
          error: 'invalid_image',
          message: 'Formato inválido ou arquivo acima de 2 MB. Envie JPG, PNG ou WebP.',
        });
      }

      const storeRes = await pool.query(
        `SELECT plan_slug, is_unlimited FROM stores WHERE id = $1 LIMIT 1`,
        [req.auth!.storeId],
      );
      const sRow = storeRes.rows[0];
      const isMaster = req.auth!.role === 'superadmin';
      const imageLimit = isMaster
        ? null
        : getStoreImageLimit(sRow?.plan_slug as string | undefined, Boolean(sRow?.is_unlimited));

      const used = await countAndPruneStoreUploads(req.auth!.storeId);
      if (imageLimit !== null && used >= imageLimit) {
        return reply.code(403).send({
          error: 'image_limit_reached',
          message: `Limite de ${imageLimit} imagens do seu plano atingido. Remova fotos antigas ou faça upgrade para liberar mais espaço.`,
          used,
          limit: imageLimit,
        });
      }

      const storePrefix = getStorePrefix(req.auth!.storeId);
      const filename = `${storePrefix}_${randomUUID()}.${decoded.ext}`;

      await mkdir(resolvedUploadDir, { recursive: true });
      await writeFile(path.join(resolvedUploadDir, filename), decoded.buffer);

      return reply.code(201).send({
        url: `${config.publicAppUrl}/api/uploads/${filename}`,
        filename,
        used: used + 1,
        limit: imageLimit,
      });
    },
  );

  app.get('/api/uploads/:filename', async (req, reply) => {
    const { filename } = req.params as { filename: string };
    if (!SAFE_FILENAME_RE.test(filename)) {
      return reply.code(400).send({ error: 'invalid_filename' });
    }

    const filePath = path.resolve(resolvedUploadDir, filename);
    if (!filePath.startsWith(resolvedUploadDir + path.sep)) {
      return reply.code(403).send({ error: 'forbidden' });
    }

    try {
      const data = await readFile(filePath);
      const ext = filename.split('.').pop()?.toLowerCase() ?? 'jpg';
      return reply
        .header('Content-Type', MIME_BY_EXT[ext] ?? 'application/octet-stream')
        .header('Cache-Control', 'public, max-age=31536000, immutable')
        .header('Cross-Origin-Resource-Policy', 'cross-origin')
        .send(data);
    } catch {
      return reply.code(404).send({ error: 'not_found' });
    }
  });
}
