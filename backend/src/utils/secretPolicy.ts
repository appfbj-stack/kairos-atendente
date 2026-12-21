/**
 * Política de segredos fracos.
 *
 * O fail-fast de produção (backend/src/server.ts) usa estas regras para recusar
 * o start quando JWT_SECRET ou ENCRYPTION_KEY ainda são placeholders de
 * exemplo. Sem isso, copiar o `.env.example` literal sobe o app com chave
 * previsível (ex.: `ENCRYPTION_KEY=000...0`), e todo dado criptografado vira
 * legível.
 */

/** Marcadores típicos de placeholder publicados no `.env.example`. */
const PLACEHOLDER_MARKERS = [
  'dev_only',
  'change_in_prod',
  'troque_por',
  'coloque_sua',
  'change_me',
  'changeme',
  'senha_forte',
  'placeholder',
];

/** Verdadeiro quando o valor parece um placeholder de exemplo. */
export function looksLikePlaceholder(value: string | undefined | null): boolean {
  const v = (value ?? '').trim().toLowerCase();
  if (!v) return true;
  return PLACEHOLDER_MARKERS.some((marker) => v.includes(marker));
}

/**
 * Verdadeiro quando o valor tem entropia baixa: poucos caracteres distintos ou
 * um bloco curto repetido (`0123456789abcdef` repetido 4x, `aaaa...`).
 */
export function looksLowEntropy(value: string | undefined | null): boolean {
  const v = (value ?? '').trim();
  if (!v) return true;
  if (new Set(v).size <= 2) return true;
  for (const size of [4, 8, 16, 32]) {
    if (v.length % size !== 0) continue;
    const block = v.slice(0, size);
    if (v === block.repeat(v.length / size)) return true;
  }
  return false;
}

/** Segredo do JWT: mínimo 32 caracteres, não é placeholder, tem entropia. */
export function isWeakJwtSecret(value: string | undefined | null): boolean {
  const v = (value ?? '').trim();
  if (v.length < 32) return true;
  if (looksLikePlaceholder(v)) return true;
  if (looksLowEntropy(v)) return true;
  return false;
}

/**
 * Chave de criptografia AES-256-GCM: exatamente 64 caracteres hexadecimais,
 * não é placeholder e não tem entropia baixa.
 */
export function isWeakEncryptionKey(value: string | undefined | null): boolean {
  const v = (value ?? '').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(v)) return true;
  if (looksLikePlaceholder(v)) return true;
  if (looksLowEntropy(v)) return true;
  return false;
}

/** Motivo (sem revelar o valor) pelo qual um segredo de JWT foi recusado. */
function jwtSecretProblem(value: string | undefined | null): string | null {
  const v = (value ?? '').trim();
  if (!v) return 'JWT_SECRET ausente';
  if (v.length < 32) return `JWT_SECRET tem apenas ${v.length} caracteres (minimo 32)`;
  if (looksLikePlaceholder(v)) return 'JWT_SECRET ainda e o placeholder do .env.example';
  if (looksLowEntropy(v)) return 'JWT_SECRET tem entropia baixa (valor previsivel)';
  return null;
}

/** Motivo (sem revelar o valor) pelo qual uma chave de criptografia foi recusada. */
function encryptionKeyProblem(value: string | undefined | null): string | null {
  const v = (value ?? '').trim();
  if (!v) return 'ENCRYPTION_KEY ausente';
  if (!/^[0-9a-fA-F]{64}$/.test(v)) return 'ENCRYPTION_KEY nao tem 64 caracteres hexadecimais';
  if (looksLikePlaceholder(v)) return 'ENCRYPTION_KEY ainda e o placeholder do .env.example';
  if (looksLowEntropy(v)) return 'ENCRYPTION_KEY tem entropia baixa (valor previsivel)';
  return null;
}

/**
 * Recusa o start em producao quando JWT_SECRET ou ENCRYPTION_KEY sao fracos.
 * Devolve a lista de problemas (vazia = tudo ok). Nunca inclui o valor do
 * segredo na mensagem.
 */
export function collectProductionSecretProblems(input: {
  jwtSecret: string | undefined | null;
  encryptionKeyHex: string | undefined | null;
}): string[] {
  const problems: string[] = [];
  const jwt = jwtSecretProblem(input.jwtSecret);
  if (jwt) problems.push(jwt);
  const enc = encryptionKeyProblem(input.encryptionKeyHex);
  if (enc) problems.push(enc);
  return problems;
}
