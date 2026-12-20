import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { requireAuth } from '../middleware/auth.js';

const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // 3 MB
const SAFE_FILENAME_RE = /^[a-z0-9_-]+\.(jpg|jpeg|png|webp)$/i;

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
 * tamanho máximo (3 MB) e assinatura binária real (magic bytes).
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

export async function uploadRoutes(app: FastifyInstance): Promise<void> {
  const resolvedDir = path.resolve(config.uploadDir);

  app.post('/api/uploads/image', { preHandler: requireAuth }, async (req, reply) => {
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
        message: 'Formato inválido ou arquivo acima de 3 MB. Envie JPG, PNG ou WebP.',
      });
    }

    const storePrefix = req.auth!.storeId.replace(/[^a-z0-9]/gi, '').slice(0, 12).toLowerCase() || 'store';
    const filename = `${storePrefix}_${randomUUID()}.${decoded.ext}`;

    await mkdir(resolvedDir, { recursive: true });
    await writeFile(path.join(resolvedDir, filename), decoded.buffer);

    return reply.code(201).send({
      url: `${config.publicAppUrl}/api/uploads/${filename}`,
      filename,
    });
  });

  app.get('/api/uploads/:filename', async (req, reply) => {
    const { filename } = req.params as { filename: string };
    if (!SAFE_FILENAME_RE.test(filename)) {
      return reply.code(400).send({ error: 'invalid_filename' });
    }

    const filePath = path.resolve(resolvedDir, filename);
    if (!filePath.startsWith(resolvedDir + path.sep)) {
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
