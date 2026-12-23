import assert from 'node:assert/strict';
import test from 'node:test';
import { clampIncomingText, estimateCostUsd, isGreetingOnlyMessage, MAX_INCOMING_TEXT_CHARS, renderNichePrompt, buildAgentCustomizationBlock, shouldSendWelcomeMessage } from '../services/aiAgent.js';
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
  buildChatTargets,
  buildEvogoTargets,
  buildEvogoWebhookUrl,
  buildSendImagePayload,
  buildWahaWebhookConfig,
  extractSessionName,
  formatEvogoNumber,
  guessImageMimeType,
  imageFilenameFromUrl,
  isSafePublicHttpUrl,
  jidServerOf,
  normalizeChatJid,
  normalizePhoneFromJid,
  parseIncomingWebhook,
  parseIncomingWebhookDetailed,
  resolveWahaMediaUrl,
} from '../services/whatsappGateway.js';
import {
  decryptSecret,
  encryptSecret,
  generateWebhookSecret,
  timingSafeSecretMatch,
  verifyHmacSha256,
} from '../utils/crypto.js';
import {
  collectProductionSecretProblems,
  isWeakEncryptionKey,
  isWeakJwtSecret,
} from '../utils/secretPolicy.js';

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

test('parseIncomingWebhook aceita imagem e audio do WAHA', () => {
  const image = parseIncomingWebhook({
    event: 'message.any',
    session: 'loja_adega',
    payload: {
      id: 'waha-img-1',
      fromMe: false,
      from: '5515988882222@c.us',
      body: 'Tem esse?',
      hasMedia: true,
      media: { url: 'http://waha:3000/api/download/loja_adega/waha-img-1.jpg', mimetype: 'image/jpeg' },
    },
  });
  assert.ok(image);
  assert.equal(image.provider, 'waha');
  assert.equal(image.instance, 'loja_adega');
  assert.equal(image.imageUrl, 'http://waha:3000/api/download/loja_adega/waha-img-1.jpg');
  assert.equal(image.audioUrl, null);
  assert.equal(image.text, 'Tem esse?');

  const audio = parseIncomingWebhook({
    event: 'message.any',
    session: 'loja_adega',
    payload: {
      id: 'waha-audio-1',
      fromMe: false,
      from: '5515988882222@c.us',
      body: '',
      hasMedia: true,
      media: { url: 'http://waha:3000/api/download/loja_adega/waha-audio-1.ogg', mimetype: 'audio/ogg' },
    },
  });
  assert.ok(audio);
  assert.equal(audio.audioUrl, 'http://waha:3000/api/download/loja_adega/waha-audio-1.ogg');
  assert.equal(audio.imageUrl, null);
});

test('parseIncomingWebhook ignora eventos que não são mensagem (ex.: session.status)', () => {
  const status = parseIncomingWebhook({
    event: 'session.status',
    session: 'loja_tenis',
    payload: { id: 'loja_tenis', status: 'WORKING' },
  });
  assert.equal(status, null);
});

test('extractSessionName acha a sessão no corpo do WAHA e na query (legado)', () => {
  assert.equal(extractSessionName({ event: 'message.any', session: 'loja_kairos_demo' }), 'loja_kairos_demo');
  assert.equal(extractSessionName({ event: 'message.any' }, { instance: 'loja_legado' }), 'loja_legado');
  assert.equal(extractSessionName({}, {}), '');
});

test('buildWahaWebhookConfig manda o segredo em header, nunca na URL', () => {
  const cfg = buildWahaWebhookConfig('https://exemplo.com/api/webhooks/whatsapp', 'segredo_123');
  assert.equal(cfg.url, 'https://exemplo.com/api/webhooks/whatsapp');
  assert.equal(cfg.url.includes('segredo_123'), false);
  assert.deepEqual(cfg.customHeaders, [{ name: 'x-webhook-secret', value: 'segredo_123' }]);
  assert.ok(cfg.events.includes('message.any'));

  const semSegredo = buildWahaWebhookConfig('https://exemplo.com/api/webhooks/whatsapp', null);
  assert.equal(semSegredo.customHeaders, undefined);
});

test('resolveWahaMediaUrl reescreve host interno do WAHA e preserva o caminho', () => {
  const rewritten = resolveWahaMediaUrl('http://localhost:3000/api/download/loja_x/msg-1.jpg');
  assert.ok(rewritten);
  assert.equal(rewritten.endsWith('/api/download/loja_x/msg-1.jpg'), true);
  assert.equal(rewritten.includes('localhost'), false);

  const publica = resolveWahaMediaUrl('https://cdn.exemplo.com/foto.jpg');
  assert.equal(publica, 'https://cdn.exemplo.com/foto.jpg');
});

test('normalizePhoneFromJid remove sufixo multi-device (:3) do WhatsApp', () => {
  assert.equal(normalizePhoneFromJid('5515991522240:3@s.whatsapp.net'), '5515991522240');
  assert.equal(normalizePhoneFromJid('5515992724313:12@c.us'), '5515992724313');
  assert.equal(normalizePhoneFromJid('5515991522240@s.whatsapp.net'), '5515991522240');
});

test('parseIncomingWebhook prioriza telefone real sobre @lid', () => {
  const valid = parseIncomingWebhook({
    event: 'message.any',
    session: 'loja_kairos_demo',
    payload: {
      id: 'waha-lid-1',
      fromMe: false,
      from: '78971597271125@lid',
      chatId: '5515992724313@s.whatsapp.net',
      body: 'Oi, tudo bem?',
    },
  });
  assert.ok(valid);
  assert.equal(valid.fromPhone, '5515992724313');
});

test('contato LID preserva o JID do chat e marca isLid', () => {
  const parsed = parseIncomingWebhookDetailed({
    event: 'message.any',
    session: 'loja_kairos_demo',
    payload: {
      id: 'waha-lid-2',
      fromMe: false,
      from: '118412583911520@lid',
      chatId: '118412583911520@lid',
      body: 'Oi',
    },
  });

  assert.equal(parsed.reason, 'ok');
  assert.ok(parsed.message);
  // Responder exige o JID exato: "118412583911520@c.us" nao existe no WhatsApp.
  assert.equal(parsed.message.chatJid, '118412583911520@lid');
  assert.equal(parsed.message.isLid, true);
  assert.equal(parsed.message.fromPhone, '118412583911520');
});

test('JID de telefone normaliza s.whatsapp.net para c.us', () => {
  assert.equal(jidServerOf('118412583911520@lid'), 'lid');
  assert.equal(jidServerOf('5515992724313@s.whatsapp.net'), 's.whatsapp.net');
  assert.equal(normalizeChatJid('5515992724313@s.whatsapp.net'), '5515992724313@c.us');
  assert.equal(normalizeChatJid('118412583911520@lid'), '118412583911520@lid');
  assert.equal(normalizeChatJid('sem-jid'), '');
});

test('buildChatTargets monta o JID exato e os fallbacks sem duplicar', () => {
  assert.deepEqual(
    buildChatTargets('118412583911520@lid', ['5515992724313@c.us', '118412583911520@lid']),
    ['118412583911520@lid', '5515992724313@c.us'],
  );
  assert.deepEqual(buildChatTargets('5515992724313', []), ['5515992724313@c.us']);
  assert.deepEqual(buildChatTargets('', ['5515992724313@c.us']), ['5515992724313@c.us']);
});

test('parseIncomingWebhookDetailed explica o motivo do descarte', () => {
  const ack = parseIncomingWebhookDetailed({
    event: 'message.any',
    session: 'loja_kairos_demo',
    payload: { id: 'x', fromMe: false, from: '5515992724313@c.us', ack: 2 },
  });
  assert.equal(ack.message, null);
  assert.equal(ack.reason, 'sem_conteudo');

  const echo = parseIncomingWebhookDetailed({
    event: 'message.any',
    session: 'loja_kairos_demo',
    payload: { id: 'x', fromMe: true, from: '5515991522240@c.us', body: 'resposta' },
  });
  assert.equal(echo.reason, 'from_me');

  const status = parseIncomingWebhookDetailed({
    event: 'session.status',
    session: 'loja_kairos_demo',
    payload: { status: 'WORKING' },
  });
  assert.equal(status.reason, 'evento_sem_mensagem');
});

test('mídia sem URL nao fica em silencio (pede o reenvio em texto)', () => {
  const parsed = parseIncomingWebhookDetailed({
    event: 'message.any',
    session: 'loja_kairos_demo',
    payload: {
      id: 'waha-sticker',
      fromMe: false,
      from: '5515992724313@c.us',
      chatId: '5515992724313@c.us',
      type: 'sticker',
      hasMedia: true,
      media: { mimetype: 'image/webp' },
    },
  });

  assert.equal(parsed.reason, 'midia_sem_url');
  assert.ok(parsed.message);
  assert.equal(parsed.message.unreadableMedia, true);
  assert.equal(parsed.message.text, null);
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

test('parseCaktoEvent trata valores em reais (Cakto envia reais, nao centavos)', () => {
  const body = { event: 'purchase_approved', data: { id: 'evt_grande', amount: 1500.5 } };
  const ev = parseCaktoEvent(JSON.stringify(body), body);
  assert.ok(ev);
  assert.equal(ev.amountCents, 150050);
  assert.equal(ev.amountRaw, 1500.5);

  const stringBody = { event: 'purchase_approved', data: { id: 'evt_str', amount: '49.47' } };
  const evStr = parseCaktoEvent(JSON.stringify(stringBody), stringBody);
  assert.ok(evStr);
  assert.equal(evStr.amountCents, 4947);
});

test('resolvePlanFromCaktoEvent aceita o payload em centavos como plano B', () => {
  const catalog = getAtendentePlansCatalog({});
  // Plano B: se a Cakto passar a enviar centavos, o valor cru casa com priceCents.
  const ev = { productId: null, offerId: null, amountCents: 494700, amountRaw: 4947 };
  const matched = resolvePlanFromCaktoEvent(catalog, ev);
  assert.ok(matched);
  assert.equal(matched.slug, 'basico');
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

test('timingSafeSecretMatch compara segredos e rejeita vazios', () => {
  assert.equal(timingSafeSecretMatch('abc', 'abc'), true);
  assert.equal(timingSafeSecretMatch(' abc ', 'abc'), true);
  assert.equal(timingSafeSecretMatch('abc', 'abd'), false);
  assert.equal(timingSafeSecretMatch('', 'abc'), false);
  assert.equal(timingSafeSecretMatch('abc', ''), false);
});

test('generateWebhookSecret devolve segredo aleatorio de 48 hex', () => {
  const a = generateWebhookSecret();
  const b = generateWebhookSecret();
  assert.equal(a.length, 48);
  assert.match(a, /^[0-9a-f]{48}$/);
  assert.notEqual(a, b);
});

test('createDynamicPix recusa provedor real sem chave (fail-closed) e mock sem status', async () => {
  await assert.rejects(
    () =>
      createDynamicPix({
        provider: 'mercadopago',
        apiKey: null,
        orderId: '22222222-2222-3333-4444-555555555555',
        amount: 10,
        description: 'Teste',
        customerName: 'Ana',
      }),
    /Mercado Pago|chave de API/i,
  );

  await assert.rejects(
    () =>
      createDynamicPix({
        provider: 'asaas',
        apiKey: '   ',
        orderId: '33333333-2222-3333-4444-555555555555',
        amount: 10,
        description: 'Teste',
        customerName: 'Ana',
      }),
    /Asaas|chave de API/i,
  );

  // Payload Pix sem status explícito NÃO pode marcar o pedido como pago.
  const semStatus = parsePixWebhook('mock', { pix_payment_id: 'mock_pix_1' });
  assert.ok(semStatus);
  assert.equal(semStatus.status, 'pending');
});

test('fail-fast de producao recusa os placeholders do .env.example', () => {
  // JWT_SECRET do .env.example: 27 caracteres, placeholder.
  assert.equal(
    isWeakJwtSecret('TROQUE_POR_SEGREDO_64_CHARS'),
    true,
    'placeholder do .env.example deve ser recusado',
  );
  // ENCRYPTION_KEY do .env.example: 64 zeros (baixa entropia).
  assert.equal(
    isWeakEncryptionKey('0000000000000000000000000000000000000000000000000000000000000000'),
    true,
    'chave de 64 zeros deve ser recusada',
  );
  // Default de desenvolvimento em config.ts.
  assert.equal(isWeakJwtSecret('dev_only_jwt_secret_change_in_prod_64chars'), true);
  assert.equal(
    isWeakEncryptionKey('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    true,
  );

  const problemas = collectProductionSecretProblems({
    jwtSecret: 'TROQUE_POR_SEGREDO_64_CHARS',
    encryptionKeyHex: '0'.repeat(64),
  });
  assert.equal(problemas.length, 2);
  assert.match(problemas.join(' | '), /JWT_SECRET/);
  assert.match(problemas.join(' | '), /ENCRYPTION_KEY/);
  // A mensagem nunca pode vazar o valor do segredo.
  assert.doesNotMatch(problemas.join(' | '), /TROQUE_POR_SEGREDO_64_CHARS/);
});

test('fail-fast de producao aceita segredos reais e recusa segredos fracos', () => {
  const jwtOk = 'ddb646aade47041f7f9820f10d03ab42c4d5997a21a60a40ad18875d3f4c05ed';
  const encOk = 'b7b52ac9a0bec53939ee3744ccad550d773893d4880b2d4936c08d707451e36c';

  assert.equal(isWeakJwtSecret(jwtOk), false);
  assert.equal(isWeakEncryptionKey(encOk), false);
  assert.deepEqual(
    collectProductionSecretProblems({ jwtSecret: jwtOk, encryptionKeyHex: encOk }),
    [],
  );

  assert.equal(isWeakJwtSecret(undefined), true);
  assert.equal(isWeakJwtSecret('   '), true);
  assert.equal(isWeakJwtSecret('curto'), true);
  assert.equal(isWeakEncryptionKey(undefined), true);
  assert.equal(isWeakEncryptionKey('abc123'), true);
  assert.equal(isWeakEncryptionKey('z'.repeat(64)), true, 'caractere repetido tem entropia baixa');
});

test('buildSendImagePayload monta o arquivo no formato do WAHA (BinaryFile + caption opcional)', () => {
  const payload = buildSendImagePayload({
    instance: 'loja_kairos_demo',
    chatId: '118412583911520@lid',
    mimetype: 'image/jpeg',
    filename: 'tenis.jpg',
    data: 'BASE64',
    caption: 'Tênis Runner',
  });
  assert.equal(payload.session, 'loja_kairos_demo');
  assert.equal(payload.chatId, '118412583911520@lid');
  assert.equal(payload.file.mimetype, 'image/jpeg');
  assert.equal(payload.file.filename, 'tenis.jpg');
  assert.equal(payload.file.data, 'BASE64');
  assert.equal(payload.caption, 'Tênis Runner');

  const semCaption = buildSendImagePayload({
    instance: 'x',
    chatId: 'y@c.us',
    mimetype: 'image/png',
    filename: null,
    data: 'B',
    caption: '   ',
  });
  assert.equal(semCaption.caption, undefined);
  assert.equal(semCaption.file.filename, undefined);
});

test('guessImageMimeType e imageFilenameFromUrl derivam mime e nome do upload', () => {
  assert.equal(guessImageMimeType('https://x/api/uploads/loja_a.png'), 'image/png');
  assert.equal(guessImageMimeType('https://x/api/uploads/loja_a.webp?x=1'), 'image/webp');
  assert.equal(guessImageMimeType('https://x/api/uploads/loja_a.jpg'), 'image/jpeg');
  assert.equal(guessImageMimeType(null), 'image/jpeg');
  assert.equal(imageFilenameFromUrl('https://x/api/uploads/loja_a-1.png'), 'loja_a-1.png');
  assert.equal(imageFilenameFromUrl(''), 'imagem.jpg');
});

test('buildAgentCustomizationBlock injeta saudação e instruções do lojista', () => {
  const bloco = buildAgentCustomizationBlock({
    welcomeMessage: 'Ola! Sou o KAIROS. Me conta o que voce procura.',
    agentInstructions: 'Mande so o link certo.',
  });
  assert.match(bloco, /APRESENTAÇÃO JÁ FEITA/);
  assert.match(bloco, /Me conta o que voce procura\./);
  assert.match(bloco, /INSTRUÇÕES DO LOJISTA/);
  assert.match(bloco, /Mande so o link certo\./);

  assert.equal(buildAgentCustomizationBlock({}), '');
  assert.equal(buildAgentCustomizationBlock({ welcomeMessage: '   ' }), '');
});

test('shouldSendWelcomeMessage só envia a saudação no primeiro contato', () => {
  assert.equal(shouldSendWelcomeMessage({ welcomeMessage: 'Olá', historyLength: 0 }), true);
  assert.equal(shouldSendWelcomeMessage({ welcomeMessage: 'Olá', historyLength: 1 }), false);
  assert.equal(shouldSendWelcomeMessage({ welcomeMessage: '   ', historyLength: 0 }), false);
  assert.equal(shouldSendWelcomeMessage({ historyLength: 0 }), false);
});

test('parseIncomingWebhookDetailed aceita texto, @lid+SenderAlt, imagem e áudio da Evolution Go', () => {
  const txt = parseIncomingWebhookDetailed({
    event: 'Message',
    instanceName: 'loja_kairos_demo',
    data: {
      Info: {
        ID: 'EVOGO-1',
        Chat: '118412583911520@lid',
        Sender: '118412583911520:2@lid',
        SenderAlt: '5515992724313@s.whatsapp.net',
        IsFromMe: false,
        IsGroup: false,
        PushName: 'Borges',
      },
      Message: {
        conversation: 'Olá, quero testar a Evolution Go',
      },
    },
  });
  assert.equal(txt.reason, 'ok');
  assert.ok(txt.message);
  assert.equal(txt.message.provider, 'evogo');
  assert.equal(txt.message.instance, 'loja_kairos_demo');
  assert.equal(txt.message.fromPhone, '5515992724313');
  assert.equal(txt.message.chatJid, '118412583911520@lid');
  assert.equal(txt.message.isLid, true);
  assert.equal(txt.message.pushName, 'Borges');
  assert.equal(txt.message.text, 'Olá, quero testar a Evolution Go');

  const img = parseIncomingWebhookDetailed({
    event: 'Message',
    instanceName: 'loja_kairos_demo',
    data: {
      Info: {
        ID: 'EVOGO-2',
        Chat: '5515999991111@s.whatsapp.net',
        Sender: '5515999991111@s.whatsapp.net',
        IsFromMe: false,
        IsGroup: false,
      },
      Message: {
        imageMessage: { mimetype: 'image/jpeg', caption: 'Tem esse?' },
        base64: 'AAAA',
      },
    },
  });
  assert.equal(img.reason, 'ok');
  assert.equal(img.message?.imageUrl, 'data:image/jpeg;base64,AAAA');
  assert.equal(img.message?.text, 'Tem esse?');

  const aud = parseIncomingWebhookDetailed({
    event: 'Message',
    instanceName: 'loja_kairos_demo',
    data: {
      Info: {
        ID: 'EVOGO-3',
        Chat: '5515999991111@s.whatsapp.net',
        Sender: '5515999991111@s.whatsapp.net',
        IsFromMe: false,
        IsGroup: false,
      },
      Message: {
        audioMessage: { mimetype: 'audio/ogg; codecs=opus' },
        base64: 'BBBB',
      },
    },
  });
  assert.equal(aud.reason, 'ok');
  assert.equal(aud.message?.audioUrl, 'data:audio/ogg;base64,BBBB');

  const fromMe = parseIncomingWebhookDetailed({
    event: 'Message',
    instanceName: 'loja_kairos_demo',
    data: {
      Info: { ID: 'EVOGO-4', Chat: '5515999991111@s.whatsapp.net', IsFromMe: true, IsGroup: false },
      Message: { conversation: 'eco' },
    },
  });
  assert.equal(fromMe.message, null);
  assert.equal(fromMe.reason, 'from_me');

  const grp = parseIncomingWebhookDetailed({
    event: 'Message',
    instanceName: 'loja_kairos_demo',
    data: {
      Info: { ID: 'EVOGO-5', Chat: '1203630000@g.us', IsFromMe: false, IsGroup: true },
      Message: { conversation: 'grupo' },
    },
  });
  assert.equal(grp.message, null);
  assert.equal(grp.reason, 'grupo_ou_status');
});

test('extractSessionName, formatEvogoNumber e buildEvogoWebhookUrl funcionam para Evolution Go', () => {
  assert.equal(extractSessionName({ event: 'Message', instanceName: 'loja_kairos_demo' }), 'loja_kairos_demo');
  assert.equal(formatEvogoNumber('5515992724313@c.us'), '5515992724313');
  assert.equal(formatEvogoNumber('5515992724313:4@s.whatsapp.net'), '5515992724313@s.whatsapp.net');
  assert.equal(formatEvogoNumber('118412583911520:2@lid'), '118412583911520@lid');
  assert.deepEqual(
    buildEvogoTargets('118412583911520:2@lid', ['5515992724313@c.us', '5515992724313']),
    ['118412583911520@lid', '5515992724313'],
  );
  const url = buildEvogoWebhookUrl(
    'https://atendente.kairostecnologia.cloud/api/webhooks/whatsapp',
    'loja_kairos_demo',
    'segredo123',
  );
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('instance'), 'loja_kairos_demo');
  assert.equal(parsed.searchParams.get('secret'), 'segredo123');
});

test('isGreetingOnlyMessage identifica saudações puras sem bloquear dúvidas reais ou mídia', () => {
  assert.equal(isGreetingOnlyMessage('Oi'), true);
  assert.equal(isGreetingOnlyMessage('Olá!'), true);
  assert.equal(isGreetingOnlyMessage('Bom dia, tudo bem?'), true);
  assert.equal(isGreetingOnlyMessage('Boa tarde 😊'), true);
  assert.equal(isGreetingOnlyMessage('teste'), true);
  assert.equal(isGreetingOnlyMessage('Oi, quero criar um aplicativo'), false);
  assert.equal(isGreetingOnlyMessage('quanto custa?'), false);
  assert.equal(isGreetingOnlyMessage('Oi', true), false);
  assert.equal(isGreetingOnlyMessage(null), false);
});
