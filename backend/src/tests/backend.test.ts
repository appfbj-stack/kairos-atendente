import assert from 'node:assert/strict';
import test from 'node:test';
import { renderNichePrompt } from '../services/aiAgent.js';
import { createDynamicPix, parsePixWebhook } from '../services/pixProvider.js';
import { calculateDeliveryFee } from '../services/stockService.js';
import { parseIncomingWebhook } from '../services/whatsappGateway.js';
import { decryptSecret, encryptSecret, verifyHmacSha256 } from '../utils/crypto.js';

test('encryptSecret e decryptSecret preservam texto com AES-256-GCM', () => {
  const secret = 'mp_live_chave_super_secreta_123';
  const encrypted = encryptSecret(secret);
  assert.notEqual(encrypted, secret);
  assert.equal(encrypted.split(':').length, 3);
  assert.equal(decryptSecret(encrypted), secret);
});

test('verifyHmacSha256 valida assinatura corretamente', async () => {
  const crypto = await import('node:crypto');
  const raw = '{"ok":true}';
  const key = 'segredo_webhook';
  const sig = crypto.createHmac('sha256', key).update(raw).digest('hex');
  assert.equal(verifyHmacSha256(raw, key, sig), true);
  assert.equal(verifyHmacSha256(raw, key, '0'.repeat(sig.length)), false);
});

test('parseIncomingWebhook aceita texto WAHA e ignora fromMe e grupos', () => {
  const valid = parseIncomingWebhook({
    event: 'message',
    session: 'loja_tenis',
    payload: {
      id: 'msg-1',
      fromMe: false,
      from: '5515999991111@c.us',
      body: 'Tem tênis 41?',
      _data: { notifyName: 'João' },
    },
  });
  assert.ok(valid);
  assert.equal(valid.provider, 'waha');
  assert.equal(valid.instance, 'loja_tenis');
  assert.equal(valid.fromPhone, '5515999991111');
  assert.equal(valid.text, 'Tem tênis 41?');

  const fromMe = parseIncomingWebhook({
    event: 'message',
    session: 'loja_tenis',
    payload: { fromMe: true, from: '5515999991111@c.us', body: 'oi' },
  });
  assert.equal(fromMe, null);

  const group = parseIncomingWebhook({
    event: 'message',
    session: 'loja_tenis',
    payload: { fromMe: false, from: '120363000000000@g.us', body: 'oi grupo' },
  });
  assert.equal(group, null);
});

test('parseIncomingWebhook aceita imagem Evolution API', () => {
  const valid = parseIncomingWebhook({
    event: 'messages.upsert',
    instance: 'loja_adega',
    data: {
      key: { remoteJid: '5515988882222@s.whatsapp.net', fromMe: false, id: 'evo-1' },
      pushName: 'Maria',
      message: {
        imageMessage: {
          url: 'https://example.com/foto.jpg',
          caption: 'Tem esse?',
        },
      },
    },
  });
  assert.ok(valid);
  assert.equal(valid.provider, 'evolution');
  assert.equal(valid.imageUrl, 'https://example.com/foto.jpg');
  assert.equal(valid.text, 'Tem esse?');
});

test('calculateDeliveryFee trata retirada, taxa fixa e bairro', () => {
  assert.equal(calculateDeliveryFee({ type: 'fixed', amount: 12 }, 'retirada'), 0);
  assert.equal(calculateDeliveryFee({ type: 'fixed', amount: 12 }, 'entrega'), 12);

  const nbConfig = {
    type: 'neighborhood' as const,
    default_amount: 15,
    fees: { Campolim: 8, Centro: 6 },
  };
  assert.equal(calculateDeliveryFee(nbConfig, 'entrega', 'Rua X, campolim'), 8);
  assert.equal(calculateDeliveryFee(nbConfig, 'entrega', 'Bairro distante'), 15);
});

test('renderNichePrompt substitui todas as variáveis', () => {
  const out = renderNichePrompt(
    'Loja {{store_name}} em {{address}} | {{instagram_url}} | {{delivery_fee}} | {{business_hours}} | {{catalog_url}}',
    {
      store_name: 'Kairós Shoes',
      address: 'Centro',
      instagram_url: '@kairos',
      delivery_fee: 'R$ 10,00',
      business_hours: '09h-18h',
      catalog_url: 'https://vendas.kairostecnologia.cloud/kairos-shoes',
    },
  );
  assert.equal(out.includes('{{'), false);
  assert.match(out, /Kairós Shoes/);
});

test('createDynamicPix e parsePixWebhook funcionam em modo mock', async () => {
  const pix = await createDynamicPix({
    provider: 'mock',
    apiKey: null,
    orderId: '11111111-2222-3333-4444-555555555555',
    amount: 199.9,
    description: 'Teste',
    customerName: 'Ana',
  });
  assert.equal(pix.provider, 'mock');
  assert.equal(pix.paymentId, 'mock_pix_11111111-2222-3333-4444-555555555555');
  assert.match(pix.qrCode, /KAIROS VENDEDOR/);

  const parsed = parsePixWebhook('mock', {
    event_id: 'evt-1',
    pix_payment_id: pix.paymentId,
    status: 'paid',
  });
  assert.ok(parsed);
  assert.equal(parsed.status, 'paid');
  assert.equal(parsed.externalId, 'evt-1');
});
