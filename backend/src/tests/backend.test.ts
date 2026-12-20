import assert from 'node:assert/strict';
import test from 'node:test';
import { clampIncomingText, estimateCostUsd, MAX_INCOMING_TEXT_CHARS, renderNichePrompt } from '../services/aiAgent.js';
import {
  checkStoreMessageAllowance,
  getAtendentePlansCatalog,
  getStoreImageLimit,
  parseCaktoEvent,
  resolvePlanFromCaktoEvent,
  verifyCaktoAuth,
} from '../services/caktoService.js';
import { createDynamicPix, parsePixWebhook } from '../services/pixProvider.js';
import { calculateDeliveryFee } from '../services/stockService.js';
import { validateAndDecodeImageDataUrl } from '../routes/uploads.js';
import {
  isSafePublicHttpUrl,
  normalizePhoneFromJid,
  parseIncomingWebhook,
  resolveOrkesioToken,
} from '../services/whatsappGateway.js';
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

test('parseIncomingWebhook aceita UAZAPI v2 legado (EventType: messages)', () => {
  const valid = parseIncomingWebhook(
    {
      EventType: 'messages',
      instanceName: 'kairos_inst',
      message: {
        messageid: 'uaz-1',
        chatid: '5515977773333@c.us',
        sender: '5515977773333@c.us',
        senderName: 'Carlos',
        fromMe: false,
        wasSentByApi: false,
        isGroup: false,
        messageType: 'text',
        text: 'Quero criar um app de oficina',
      },
    },
    'kairos_demo',
  );
  assert.ok(valid);
  assert.equal(valid.provider, 'orkesio');
  assert.equal(valid.instance, 'kairos_demo');
  assert.equal(valid.fromPhone, '5515977773333');
  assert.equal(valid.text, 'Quero criar um app de oficina');

  const selfSent = parseIncomingWebhook({
    EventType: 'messages',
    message: { fromMe: false, wasSentByApi: true, sender: '5515977773333@c.us', text: 'eco' },
  });
  assert.equal(selfSent, null);
});

test('parseIncomingWebhook aceita Orkesio v3 (type: message.received)', () => {
  const valid = parseIncomingWebhook(
    {
      type: 'message.received',
      inbox: { id: 'inbox_1', name: 'ElOpVG' },
      data: {
        message: {
          id: 'ork-1',
          type: 'text',
          direction: 'in',
          text: 'Bom dia!',
          author: { phone: '5515966664444', name: 'Lucas' },
        },
        chat: { id: '5515966664444@c.us', is_group: false },
      },
    },
    'kairos_demo',
  );
  assert.ok(valid);
  assert.equal(valid.provider, 'orkesio');
  assert.equal(valid.instance, 'kairos_demo');
  assert.equal(valid.fromPhone, '5515966664444');
  assert.equal(valid.text, 'Bom dia!');

  const groupMsg = parseIncomingWebhook({
    type: 'message.received',
    data: {
      message: { type: 'text', direction: 'in', text: 'oi grupo', author: { phone: '5515966664444' } },
      chat: { id: '120363000@g.us', is_group: true },
    },
  });
  assert.equal(groupMsg, null);
});

test('normalizePhoneFromJid remove sufixo multi-device (:3) do WhatsApp', () => {
  assert.equal(normalizePhoneFromJid('5515991522240:3@s.whatsapp.net'), '5515991522240');
  assert.equal(normalizePhoneFromJid('5515992724313:12@c.us'), '5515992724313');
  assert.equal(normalizePhoneFromJid('5515991522240@s.whatsapp.net'), '5515991522240');
});

test('parseIncomingWebhook UAZAPI prioriza telefone real sobre @lid', () => {
  const valid = parseIncomingWebhook(
    {
      EventType: 'messages',
      message: {
        messageid: 'uaz-lid-1',
        sender: '78971597271125@lid',
        chatid: '5515992724313@s.whatsapp.net',
        fromMe: false,
        wasSentByApi: false,
        isGroup: false,
        messageType: 'text',
        text: 'Oi, tudo bem?',
      },
    },
    'loja_kairos_demo',
  );
  assert.ok(valid);
  assert.equal(valid.fromPhone, '5515992724313');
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

test('estimateCostUsd calcula custo do Gemini Flash-Lite e prioriza valor reportado', () => {
  const est = estimateCostUsd('google/gemini-2.5-flash-lite', 1000, 500);
  assert.ok(Math.abs(est - (0.0001 + 0.0002)) < 1e-9);
  const reported = estimateCostUsd('google/gemini-2.5-flash-lite', 1000, 500, 0.00075);
  assert.equal(reported, 0.00075);
});

test('parseIncomingWebhook UAZAPI aceita AudioMessage sem fileURL usando messageid', () => {
  const valid = parseIncomingWebhook(
    {
      EventType: 'messages',
      message: {
        messageid: 'AUDIO123',
        chatid: '5515992724313@s.whatsapp.net',
        fromMe: false,
        wasSentByApi: false,
        isGroup: false,
        messageType: 'AudioMessage',
        fileURL: '',
        text: '',
      },
    },
    'loja_kairos_demo',
  );
  assert.ok(valid);
  assert.equal(valid.messageId, 'AUDIO123');
  assert.equal(valid.audioUrl, 'orkesio:audio');
});

test('parseIncomingWebhook UAZAPI aceita ImageMessage com content.caption', () => {
  const valid = parseIncomingWebhook(
    {
      EventType: 'messages',
      message: {
        messageid: 'IMG456',
        chatid: '5515992724313@s.whatsapp.net',
        fromMe: false,
        wasSentByApi: false,
        isGroup: false,
        messageType: 'ImageMessage',
        fileURL: '',
        content: { caption: 'Quanto custa esse modelo?' },
      },
    },
    'loja_kairos_demo',
  );
  assert.ok(valid);
  assert.equal(valid.messageId, 'IMG456');
  assert.equal(valid.imageUrl, 'orkesio:image');
  assert.equal(valid.text, 'Quanto custa esse modelo?');
});

test('verifyCaktoAuth valida HMAC-SHA256, shared secret e fail-closed sem secret', async () => {
  const crypto = await import('node:crypto');
  const raw = '{"event":"purchase_approved","data":{"amount":79.47}}';
  const secret = 'cakto_segredo_teste_123';
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = `v1=${crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex')}`;

  assert.equal(verifyCaktoAuth(raw, {}, {}, undefined, '').valid, false);
  assert.equal(
    verifyCaktoAuth(raw, { 'x-cakto-signature': sig, 'x-cakto-timestamp': ts }, {}, undefined, secret).valid,
    true,
  );
  assert.equal(
    verifyCaktoAuth(raw, { 'x-cakto-signature': 'v1=bad', 'x-cakto-timestamp': ts }, {}, undefined, secret).valid,
    false,
  );
  assert.equal(
    verifyCaktoAuth(raw, {}, { secret }, undefined, secret).valid,
    true,
  );
});

test('parseCaktoEvent e resolvePlanFromCaktoEvent casam os 3 planos (49,47 / 79,47 / 120,00)', () => {
  const catalog = getAtendentePlansCatalog({});
  for (const [amount, expectedSlug, expectedMsgs] of [
    [49.47, 'basico', 1000],
    [79.47, 'pro', 1600],
    [120.0, 'escala', 3000],
  ] as const) {
    const body = { event: 'purchase_approved', data: { id: `evt_${amount}`, amount, customer: { email: 'loja@teste.com' } } };
    const ev = parseCaktoEvent(JSON.stringify(body), body);
    assert.ok(ev);
    assert.equal(ev.action, 'activate');
    const matched = resolvePlanFromCaktoEvent(catalog, ev);
    assert.ok(matched);
    assert.equal(matched.slug, expectedSlug);
    assert.equal(matched.messagesPerMonth, expectedMsgs);
  }
});

test('checkStoreMessageAllowance respeita modo ilimitado e trava rigorosamente no limite', () => {
  assert.deepEqual(
    checkStoreMessageAllowance({ is_unlimited: true, monthly_message_limit: 0, messages_used_cycle: 99999 }),
    { allowed: true, remaining: null },
  );
  assert.deepEqual(
    checkStoreMessageAllowance({ is_unlimited: false, plan_status: 'active', monthly_message_limit: 1000, messages_used_cycle: 999 }),
    { allowed: true, remaining: 1 },
  );
  assert.deepEqual(
    checkStoreMessageAllowance({ is_unlimited: false, plan_status: 'active', monthly_message_limit: 1000, messages_used_cycle: 1000 }),
    { allowed: false, reason: 'limit_reached', remaining: 0 },
  );
});

test('validateAndDecodeImageDataUrl aceita PNG válido e rejeita arquivo falso/inválido', () => {
  const validPng1x1 =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const decoded = validateAndDecodeImageDataUrl(validPng1x1);
  assert.ok(decoded);
  assert.equal(decoded.ext, 'png');
  assert.equal(decoded.mime, 'image/png');
  assert.ok(decoded.buffer.length > 0);

  // Magic bytes inválidos (texto plano fingindo ser PNG)
  const fakePng = `data:image/png;base64,${Buffer.from('not-a-real-png').toString('base64')}`;
  assert.equal(validateAndDecodeImageDataUrl(fakePng), null);

  // Formato não permitido (SVG)
  assert.equal(
    validateAndDecodeImageDataUrl(`data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`),
    null,
  );
});

test('getStoreImageLimit aplica limite por plano e libera conta ilimitada', () => {
  assert.equal(getStoreImageLimit('ilimitado', true), null);
  assert.equal(getStoreImageLimit('basico', true), null);
  assert.equal(getStoreImageLimit('trial', false), 10);
  assert.equal(getStoreImageLimit('basico', false), 30);
  assert.equal(getStoreImageLimit('pro', false), 60);
  assert.equal(getStoreImageLimit('escala', false), 120);
  assert.equal(getStoreImageLimit(undefined, false), 10);
});

test('clampIncomingText trunca textos longos em 2000 caracteres', () => {
  assert.equal(clampIncomingText('  oi  '), 'oi');
  assert.equal(clampIncomingText('   '), null);
  assert.equal(clampIncomingText(null), null);
  const longText = 'A'.repeat(MAX_INCOMING_TEXT_CHARS + 500);
  const clamped = clampIncomingText(longText);
  assert.ok(clamped);
  assert.equal(clamped.length, MAX_INCOMING_TEXT_CHARS);
});

test('checkStoreMessageAllowance controla teste grátis de 10 dias / 500 mensagens e expiração', () => {
  const future = new Date(Date.now() + 10 * 86_400_000).toISOString();
  const past = new Date(Date.now() - 60_000).toISOString();

  assert.deepEqual(
    checkStoreMessageAllowance({
      is_unlimited: false,
      plan_status: 'active',
      monthly_message_limit: 500,
      messages_used_cycle: 120,
      plan_period_end: future,
    }),
    { allowed: true, remaining: 380 },
  );

  assert.deepEqual(
    checkStoreMessageAllowance({
      is_unlimited: false,
      plan_status: 'active',
      monthly_message_limit: 500,
      messages_used_cycle: 10,
      plan_period_end: past,
    }),
    { allowed: false, reason: 'plan_expired', remaining: 0 },
  );
});

test('isSafePublicHttpUrl permite HTTPS público e bloqueia URLs internas/privadas (SSRF)', () => {
  assert.equal(isSafePublicHttpUrl('https://cdn.example.com/foto.jpg'), true);
  assert.equal(isSafePublicHttpUrl('http://images.loja.com.br/a.png'), true);
  assert.equal(isSafePublicHttpUrl('http://127.0.0.1:3251/health'), false);
  assert.equal(isSafePublicHttpUrl('http://169.254.169.254/latest/meta-data'), false);
  assert.equal(isSafePublicHttpUrl('http://192.168.1.1/admin'), false);
  assert.equal(isSafePublicHttpUrl('http://10.0.0.1/internal'), false);
  assert.equal(isSafePublicHttpUrl('http://postgres:5432'), false);
  assert.equal(isSafePublicHttpUrl('file:///etc/passwd'), false);
});

test('resolveOrkesioToken isola lojas normais do token master do servidor', () => {
  assert.equal(resolveOrkesioToken('meu_token_proprio', false), 'meu_token_proprio');
  assert.equal(resolveOrkesioToken(null, false), '');
  assert.equal(resolveOrkesioToken('', false), '');
  // Quando allowServerDefault = true (conta master), pode usar o token configurado no env (ou vazio em teste)
  assert.equal(resolveOrkesioToken('proprio_master', true), 'proprio_master');
});
