/**
 * Diagnostico de segredos SEM expor valores.
 *
 * Imprime apenas vereditos (comprimento, placeholder, entropia, fraco).
 * Uso:
 *   node check-secrets.mjs              -> le do process.env
 *   node check-secrets.mjs <arquivo.env> -> le de um arquivo .env
 */

import { readFileSync } from 'node:fs';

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

function looksPlaceholder(value) {
  const v = (value ?? '').trim().toLowerCase();
  if (!v) return true;
  return PLACEHOLDER_MARKERS.some((m) => v.includes(m));
}

function lowEntropy(value) {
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

function weakJwt(v) {
  const s = (v ?? '').trim();
  return s.length < 32 || looksPlaceholder(s) || lowEntropy(s);
}

function weakEnc(v) {
  const s = (v ?? '').trim();
  return !/^[0-9a-fA-F]{64}$/.test(s) || looksPlaceholder(s) || lowEntropy(s);
}

function report(label, value, weak) {
  const s = (value ?? '').trim();
  console.log(`${label}_LEN=${s.length}`);
  console.log(`${label}_PLACEHOLDER=${looksPlaceholder(s)}`);
  console.log(`${label}_LOW_ENTROPY=${lowEntropy(s)}`);
  console.log(`${label}_WEAK=${weak(s)}`);
}

function parseEnvFile(file) {
  const fs = readFileSync(file, 'utf8');
  const out = {};
  for (const line of fs.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v;
  }
  return out;
}

const file = process.argv[2];
if (file) {
  const out = parseEnvFile(file);
  console.log('--- arquivo .env ---');
  report('FILE_JWT', out.JWT_SECRET, weakJwt);
  report('FILE_ENC', out.ENCRYPTION_KEY, weakEnc);
} else {
  console.log('--- env do processo ---');
  report('ENV_JWT', process.env.JWT_SECRET, weakJwt);
  report('ENV_ENC', process.env.ENCRYPTION_KEY, weakEnc);
}
