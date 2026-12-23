import { config } from '../config.js';
import { pool } from '../db/pool.js';
import { decryptSecret } from '../utils/crypto.js';
import { checkStoreMessageAllowance } from './caktoService.js';
import { createDynamicPix, type PixProviderName } from './pixProvider.js';
import {
  createReservation,
  formatDeliveryFeeText,
  searchProducts,
  type DeliveryFeeConfig,
  type ReservationItemInput,
} from './stockService.js';
import {
  downloadMediaBase64,
  guessImageMimeType,
  imageFilenameFromUrl,
  resolveLidToPhone,
  sendImage,
  sendText,
  type IncomingWhatsAppMessage,
  type WhatsAppProvider,
} from './whatsappGateway.js';

interface StoredMessage {
  role: 'user' | 'assistant';
  content: string;
  at: string;
}

interface PendingDebounce {
  timer: NodeJS.Timeout;
  merged: IncomingWhatsAppMessage;
  texts: string[];
}

const MAX_CONTEXT_MESSAGES = 10;
export const MAX_INCOMING_TEXT_CHARS = 2000;
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024; // ~2 min de áudio WhatsApp
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // 3 MB

export function clampIncomingText(
  text: string | null | undefined,
  maxChars = MAX_INCOMING_TEXT_CHARS,
): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  return trimmed.length > maxChars ? trimmed.slice(0, maxChars) : trimmed;
}

const debounceMap = new Map<string, PendingDebounce>();

const MODEL_RATES_USD_PER_1M: Record<string, { in: number; out: number }> = {
  'google/gemini-2.5-flash-lite': { in: 0.1, out: 0.4 },
  'google/gemini-2.5-flash': { in: 0.15, out: 0.6 },
  'openai/gpt-4o-mini': { in: 0.15, out: 0.6 },
};

export function estimateCostUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
  reportedCost?: unknown,
): number {
  if (typeof reportedCost === 'number' && Number.isFinite(reportedCost) && reportedCost > 0) {
    return reportedCost;
  }
  const normalized = model.toLowerCase();
  const matchedKey = Object.keys(MODEL_RATES_USD_PER_1M).find((k) => normalized.includes(k));
  const rate = matchedKey
    ? MODEL_RATES_USD_PER_1M[matchedKey]!
    : { in: 0.15, out: 0.6 };
  const p = Math.max(0, Number(promptTokens) || 0);
  const c = Math.max(0, Number(completionTokens) || 0);
  return (p * rate.in + c * rate.out) / 1_000_000;
}

const AI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'search_products',
      description: 'Busca produtos ativos da loja com preço, variações e estoque real.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Nome, modelo ou palavra-chave do produto' },
          variation: { type: 'string', description: 'Variação opcional (ex: tamanho 41, 100ml, 10kg)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_reservation',
      description: 'Valida estoque real, calcula total + frete e trava o estoque por 15 minutos.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                productId: { type: 'string' },
                variation: { type: 'string' },
                quantity: { type: 'number' },
              },
              required: ['productId', 'quantity'],
            },
          },
          delivery_type: { type: 'string', enum: ['retirada', 'entrega'] },
          address: { type: 'string', description: 'Endereço completo (obrigatório quando entrega)' },
        },
        required: ['items', 'delivery_type'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_pix',
      description: 'Gera o código Pix Copia e Cola para um pedido reservado.',
      parameters: {
        type: 'object',
        properties: {
          order_id: { type: 'string', description: 'UUID do pedido retornado por create_reservation' },
        },
        required: ['order_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_product_photo',
      description:
        'Envia a FOTO de um produto da loja para o cliente no WhatsApp. Use sempre que o cliente perguntar sobre um produto que tenha imagem cadastrada.',
      parameters: {
        type: 'object',
        properties: {
          productId: {
            type: 'string',
            description: 'ID do produto (campo productId retornado por search_products)',
          },
        },
        required: ['productId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pause_ai',
      description: 'Pausa a IA nesta conversa e notifica o lojista quando o cliente pedir atendimento humano ou relatar problema.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'Motivo resumido para avisar o lojista' },
        },
        required: ['reason'],
      },
    },
  },
];

const GREETING_PHRASE =
  '(?:oi+|oie+|ola|opa|alo|bom dia|boa tarde|boa noite|e ai|eae|fala|salve|hello|hi|hey|tudo bem|tudo bom|td bem|td bom|como vai|blz|beleza|teste|testando)';
const GREETING_ONLY_RE = new RegExp(`^${GREETING_PHRASE}(?:\\s+${GREETING_PHRASE}){0,2}$`);

/**
 * Detecta se a mensagem do cliente é apenas uma saudação curta (sem dúvida real nem mídia),
 * evitando chamar a LLM logo após o envio da saudação verbatim do lojista.
 */
export function isGreetingOnlyMessage(
  text: string | null | undefined,
  hasMedia = false,
): boolean {
  if (hasMedia || !text) return false;
  const normalized = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return false;
  return GREETING_ONLY_RE.test(normalized);
}

/**
 * A saudão do lojista só é enviada no PRIMEIRO contato da conversa.
 *
 * O texto vai verbatim (sem passar pela IA) para os links irem intactos —
 * um modelo reescrevendo o menu quebra o endereço.
 */
export function shouldSendWelcomeMessage(input: {
  welcomeMessage?: string | null;
  historyLength: number;
}): boolean {
  const welcome = (input.welcomeMessage ?? '').trim();
  return welcome.length > 0 && input.historyLength === 0;
}

/**
 * Monta o bloco de personalização do lojista que entra no prompt do agente.
 *
 * `welcomeMessage` é a mensagem do primeiro contato (o lojista cola ali o
 * menu de links da própria empresa). `agentInstructions` são as regras extras
 * (ex.: "pergunte o que a pessoa procura e mande só o link certo").
 *
 * Fica como função pura para poder ser testada sem subir o servidor.
 */
export function buildAgentCustomizationBlock(input: {
  agentInstructions?: string | null;
  welcomeMessage?: string | null;
}): string {
  const welcome = (input.welcomeMessage ?? '').trim();
  const instructions = (input.agentInstructions ?? '').trim();
  const lines: string[] = [];

  if (welcome) {
    lines.push(
      `APRESENTAÇÃO JÁ FEITA: o cliente já recebeu a mensagem de boas-vindas do lojista como mensagem separada, exatamente assim: "${welcome}". Na sua resposta NÃO se apresente, NÃO se cumprimente de novo, NÃO repita essa saudação e NÃO repita o menu de links. Responda só ao que o cliente perguntou.`,
    );
  }
  if (instructions) {
    lines.push(
      `INSTRUÇÕES DO LOJISTA (têm prioridade alta sobre o resto do texto, siga à risca): ${instructions}`,
    );
  }

  return lines.join('\n');
}

export function renderNichePrompt(
  template: string,
  vars: {
    store_name: string;
    address: string;
    instagram_url: string;
    delivery_fee: string;
    business_hours: string;
    catalog_url: string;
  },
): string {
  return template
    .replaceAll('{{store_name}}', vars.store_name)
    .replaceAll('{{address}}', vars.address)
    .replaceAll('{{instagram_url}}', vars.instagram_url)
    .replaceAll('{{delivery_fee}}', vars.delivery_fee)
    .replaceAll('{{business_hours}}', vars.business_hours)
    .replaceAll('{{catalog_url}}', vars.catalog_url);
}

/**
 * Debounce curto por cliente (3s padrão): junta mensagens picadas em uma única chamada OpenRouter.
 */
export function enqueueIncomingMessage(msg: IncomingWhatsAppMessage): void {
  const key = `${msg.instance}:${msg.fromPhone}`;
  const existing = debounceMap.get(key);

  if (existing) {
    clearTimeout(existing.timer);
    if (msg.text) existing.texts.push(msg.text);
    if (msg.imageUrl) {
      existing.merged.imageUrl = msg.imageUrl;
      existing.merged.imageMessageId = msg.messageId;
    }
    if (msg.audioUrl) {
      existing.merged.audioUrl = msg.audioUrl;
      existing.merged.audioMessageId = msg.messageId;
    }
    existing.merged.pushName = msg.pushName ?? existing.merged.pushName;
    existing.timer = setTimeout(() => {
      const done = debounceMap.get(key);
      debounceMap.delete(key);
      if (done) {
        done.merged.text = done.texts.join('\n') || null;
        void processCustomerTurn(done.merged).catch((err) =>
          console.error('[aiAgent] erro no turno:', err),
        );
      }
    }, config.aiDebounceMs);
    return;
  }

  const timer = setTimeout(() => {
    const done = debounceMap.get(key);
    debounceMap.delete(key);
    if (done) {
      done.merged.text = done.texts.join('\n') || null;
      void processCustomerTurn(done.merged).catch((err) =>
        console.error('[aiAgent] erro no turno:', err),
      );
    }
  }, config.aiDebounceMs);

  debounceMap.set(key, {
    timer,
    merged: {
      ...msg,
      imageMessageId: msg.imageUrl ? msg.messageId : null,
      audioMessageId: msg.audioUrl ? msg.messageId : null,
    },
    texts: msg.text ? [msg.text] : [],
  });
}

async function callOpenRouter(messages: any[], tools: any[]): Promise<any> {
  if (!config.openRouterApiKey) {
    throw new Error('OPENROUTER_API_KEY não configurada.');
  }

  const models = [config.openRouterModel, config.openRouterFallbackModel].filter(
    (m, i, arr) => Boolean(m) && arr.indexOf(m) === i,
  );

  let lastErr: unknown;
  for (const model of models) {
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.openRouterApiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': config.publicAppUrl,
          'X-Title': 'Kairos Vendedor Digital',
        },
        body: JSON.stringify({
          model,
          messages,
          tools,
          tool_choice: 'auto',
          temperature: 0.3,
          max_tokens: 600,
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`OpenRouter (${model}) HTTP ${res.status}: ${body.slice(0, 200)}`);
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      console.warn(`[aiAgent] fallback após falha no modelo ${model}:`, err);
    }
  }
  throw lastErr;
}

export async function processCustomerTurn(msg: IncomingWhatsAppMessage): Promise<void> {
  const storeRes = await pool.query(
    `SELECT s.*, t.system_prompt
     FROM stores s
     JOIN niche_templates t ON t.niche = s.niche
     WHERE s.evolution_instance = $1
       AND s.deleted_at IS NULL
     LIMIT 1`,
    [msg.instance],
  );
  if (!storeRes.rows.length) return;

  const store = storeRes.rows[0];
  if (!store.ai_enabled) return;
  const provider: WhatsAppProvider = store.whatsapp_provider === 'evogo' ? 'evogo' : 'waha';
  if (msg.provider !== provider) {
    console.info('[aiAgent] ignorando mensagem de provedor inativo', {
      instance: msg.instance,
      recebido: msg.provider,
      ativo: provider,
    });
    return;
  }

  /**
   * O WhatsApp endereça chats 1:1 por LID: o contato chega como `<lid>@lid` e o
   * telefone pode sumir do payload. No WAHA resolvemos pelo arquivo da sessão;
   * na Evolution Go o próprio webhook já traz `SenderAlt`.
   */
  const lidDigits = msg.isLid ? msg.fromPhone : null;
  const resolvedPhone =
    provider === 'waha' && lidDigits ? await resolveLidToPhone(msg.instance, lidDigits) : null;
  const contactKey = resolvedPhone ?? msg.fromPhone;
  const sendTargets = [
    msg.chatJid,
    resolvedPhone ? `${resolvedPhone}@c.us` : '',
    lidDigits ? `${lidDigits}@lid` : '',
  ]
    .filter((v): v is string => Boolean(v))
    .filter((v, i, arr) => arr.indexOf(v) === i);
  const primaryTarget = sendTargets[0] ?? contactKey;
  const fallbackTargets = sendTargets.slice(1);

  const allowance = checkStoreMessageAllowance(store);
  if (!allowance.allowed) {
    const nextStatus =
      allowance.reason === 'plan_canceled'
        ? 'canceled'
        : allowance.reason === 'plan_expired'
          ? 'expired'
          : 'limit_reached';
    await pool.query(
      `UPDATE stores SET plan_status = $1, updated_at = NOW() WHERE id = $2 AND is_unlimited = FALSE`,
      [nextStatus, store.id],
    );
    const notifyRes = await pool.query(
      `UPDATE stores SET limit_notified_at = NOW() WHERE id = $1 AND limit_notified_at IS NULL RETURNING id`,
      [store.id],
    );
    if (notifyRes.rows.length > 0 && store.owner_phone) {
      const alertText =
        allowance.reason === 'plan_expired'
          ? `⏰ *Seu teste grátis de ${config.trialDays} dias terminou!*\n\n` +
            `Loja: *${store.name}*\n` +
            `A IA foi pausada automaticamente. Escolha seu plano (Pix ou Cartão) no painel para continuar vendendo 24h:\n${config.publicAppUrl}/painel`
          : `⚠️ *Limite de mensagens atingido*\n\n` +
            `Loja: *${store.name}*\n` +
            `Você utilizou *${store.messages_used_cycle ?? 0}/${store.monthly_message_limit ?? 0}* mensagens do seu plano atual e a IA foi pausada automaticamente para evitar gastos extras.\n\n` +
            `Para liberar na hora, renove ou faça upgrade no seu painel:\n${config.publicAppUrl}/painel`;
      void sendText(msg.instance, String(store.owner_phone), alertText, [], provider);
    }
    return;
  }

  const convRes = await pool.query(
    `INSERT INTO conversations (store_id, customer_phone, customer_name, ai_paused, messages)
     VALUES ($1, $2, $3, false, '[]'::jsonb)
     ON CONFLICT (store_id, customer_phone)
     DO UPDATE SET customer_name = COALESCE(EXCLUDED.customer_name, conversations.customer_name),
                   updated_at = NOW()
     RETURNING id, ai_paused, messages`,
    [store.id, contactKey, msg.pushName],
  );

  const conv = convRes.rows[0];
  if (conv.ai_paused) return;

  const history: StoredMessage[] = Array.isArray(conv.messages)
    ? (conv.messages as StoredMessage[]).slice(-MAX_CONTEXT_MESSAGES)
    : [];

  const safeText = clampIncomingText(msg.text);
  // Saudação do lojista: enviada VERBATIM pelo backend (links intactos),
  // só no primeiro contato da conversa. A IA não reescreve o menu.
  const welcomeMessage = String(store.welcome_message ?? '').trim();
  if (shouldSendWelcomeMessage({ welcomeMessage, historyLength: history.length })) {
    const welcomeSent = await sendText(
      msg.instance,
      primaryTarget,
      welcomeMessage,
      fallbackTargets,
      provider,
    );
    console.info('[aiAgent] saudação de boas-vindas enviada', {
      instance: msg.instance,
      chatId: primaryTarget,
      sent: welcomeSent,
    });
    const hasIncomingMedia = Boolean(msg.audioUrl || msg.imageUrl || msg.unreadableMedia);
    if (welcomeSent && isGreetingOnlyMessage(safeText, hasIncomingMedia)) {
      const nowIso = new Date().toISOString();
      const initialHistory: StoredMessage[] = [
        { role: 'user', content: safeText ?? 'Oi', at: nowIso },
        { role: 'assistant', content: welcomeMessage, at: nowIso },
      ];
      await pool.query(
        `UPDATE conversations SET messages = $1::jsonb, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(initialHistory), conv.id],
      );
      console.info('[aiAgent] primeiro contato apenas saudação — encerrando após welcome verbatim', {
        instance: msg.instance,
        chatId: primaryTarget,
      });
      return;
    }
  }

  const systemPrompt = renderNichePrompt(String(store.system_prompt), {
    store_name: String(store.name),
    address: String(store.address ?? 'Consulte no WhatsApp'),
    instagram_url: String(store.instagram_url ?? 'Não informado'),
    delivery_fee: formatDeliveryFeeText(store.delivery_fee as DeliveryFeeConfig),
    business_hours: String(store.business_hours ?? 'Consulte horário de atendimento'),
    catalog_url: `${config.publicAppUrl}/${store.slug}`,
  });
  const customization = buildAgentCustomizationBlock({
    agentInstructions: store.agent_instructions as string | null,
    welcomeMessage: store.welcome_message as string | null,
  });
  const multimodalSystemPrompt = [
    systemPrompt,
    customization,
    'CAPACIDADES MULTIMODAIS: Você CONSEGUE ouvir áudios e visualizar imagens, fotos e prints enviados pelo cliente no WhatsApp. Nunca diga que não consegue ouvir áudios ou ver imagens — responda diretamente ao conteúdo recebido. Sempre que apresentar um produto retornado por search_products, envie também de forma natural o link próprio dele (productUrl) se existir, ou o link do catálogo/mini-loja (catalogLink) para o cliente conferir os detalhes.',
    'FOTOS DE PRODUTO: Quando o cliente perguntar sobre um produto que tem imagem cadastrada, chame send_product_photo para enviar a foto real no WhatsApp e só então escreva o texto (preço, prazo, link). Chame a ferramenta uma vez por produto.',
  ]
    .filter(Boolean)
    .join('\n\n');

  const userContentParts: any[] = [];
  let textEmbeddedInAudio = false;

  if (msg.audioUrl) {
    const audioId = msg.audioMessageId ?? msg.messageId;
    const audioMedia = await downloadMediaBase64(
      msg.instance,
      audioId,
      'audio',
      msg.audioUrl,
    );
    console.info('[aiAgent] media audio', {
      provider,
      hasId: Boolean(audioId),
      downloaded: Boolean(audioMedia),
      mime: audioMedia?.mimetype ?? null,
    });
    const audioBytes = audioMedia ? Math.floor(audioMedia.base64.length * 0.75) : 0;
    if (audioMedia && audioBytes > MAX_AUDIO_BYTES) {
      userContentParts.push({
        type: 'text',
        text: '[O cliente enviou um áudio muito longo (acima de 2 minutos). Peça educadamente para resumir em um áudio mais curto ou por texto.]',
      });
    } else if (audioMedia) {
      const mimeLower = audioMedia.mimetype.toLowerCase();
      const fmt =
        mimeLower.includes('mpeg') || mimeLower.includes('mp3')
          ? 'mp3'
          : mimeLower.includes('wav')
            ? 'wav'
            : 'ogg';
      userContentParts.push({
        type: 'input_audio',
        input_audio: { data: audioMedia.base64, format: fmt },
      });
      userContentParts.push({
        type: 'text',
        text: safeText
          ? `O cliente enviou este áudio junto com o texto: "${safeText}". Ouça o áudio e responda naturalmente.`
          : 'O cliente enviou este áudio no WhatsApp. Ouça atentamente o que ele falou e responda de forma natural e objetiva.',
      });
      textEmbeddedInAudio = true;
    } else if (!safeText) {
      userContentParts.push({
        type: 'text',
        text: '[Não foi possível carregar este áudio agora. Peça gentilmente para o cliente reenviar o áudio ou escrever em texto.]',
      });
    }
  }

  if (msg.imageUrl) {
    const imageId = msg.imageMessageId ?? msg.messageId;
    const imgMedia = await downloadMediaBase64(
      msg.instance,
      imageId,
      'image',
      msg.imageUrl,
    );
    console.info('[aiAgent] media image', {
      provider,
      hasId: Boolean(imageId),
      downloaded: Boolean(imgMedia),
      mime: imgMedia?.mimetype ?? null,
    });
    const imgBytes = imgMedia ? Math.floor(imgMedia.base64.length * 0.75) : 0;
    if (imgMedia && imgBytes > MAX_IMAGE_BYTES) {
      userContentParts.push({
        type: 'text',
        text: '[O cliente enviou uma imagem muito pesada (acima de 3 MB). Peça educadamente para enviar uma foto mais leve ou print da tela.]',
      });
    } else {
      const imgDataUrl = imgMedia
        ? `data:${imgMedia.mimetype};base64,${imgMedia.base64}`
        : msg.imageUrl.startsWith('http') && !msg.imageUrl.toLowerCase().includes('.enc')
          ? msg.imageUrl
          : null;
      if (imgDataUrl) {
        userContentParts.push({ type: 'image_url', image_url: { url: imgDataUrl } });
        if (!safeText) {
          userContentParts.push({
            type: 'text',
            text: 'O cliente enviou esta imagem/print no WhatsApp. Analise o que aparece na imagem e responda de acordo com o contexto da conversa (consulte search_products se for um produto).',
          });
        }
      } else if (!safeText) {
        userContentParts.push({
          type: 'text',
          text: '[Não foi possível abrir esta imagem agora. Peça gentilmente para o cliente reenviar a foto.]',
        });
      }
    }
  }

  if (safeText && !textEmbeddedInAudio) {
    userContentParts.push({ type: 'text', text: safeText });
  }
  if (!userContentParts.length) {
    // O cliente mandou mídia que não conseguimos abrir (sticker, vídeo ou
    // documento sem URL). Antes o bot ficava em silêncio — o que o cliente
    // lia como "não funciona". Agora pede o reenvio em texto.
    const unreadableReply =
      'Recebi sua mensagem, mas não consegui abrir o conteúdo aqui. Pode me escrever em texto? 😊';
    await sendText(msg.instance, primaryTarget, unreadableReply, fallbackTargets, provider);
    return;
  }

  const llmMessages: any[] = [
    { role: 'system', content: multimodalSystemPrompt },
    ...history.map((m) => ({ role: m.role, content: m.content })),
    {
      role: 'user',
      content: userContentParts.length === 1 && userContentParts[0].type === 'text'
        ? userContentParts[0].text
        : userContentParts,
    },
  ];

  let finalReply = '';
  let llmRounds = 0;

  for (let round = 0; round < 5; round++) {
    llmRounds += 1;
    const completion = await callOpenRouter(llmMessages, AI_TOOLS);
    const usage = (completion?.usage ?? {}) as Record<string, unknown>;
    const promptTokens = Number(usage.prompt_tokens) || 0;
    const completionTokens = Number(usage.completion_tokens) || 0;
    const totalTokens = Number(usage.total_tokens) || promptTokens + completionTokens;
    const usedModel = String(completion?.model || config.openRouterModel);
    const costUsd = estimateCostUsd(usedModel, promptTokens, completionTokens, usage.cost);
    if (totalTokens > 0 || costUsd > 0) {
      try {
        await pool.query(
          `INSERT INTO ai_usage_logs
             (store_id, conversation_id, customer_phone, model, prompt_tokens, completion_tokens, total_tokens, cost_usd)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            store.id,
            conv.id,
            contactKey,
            usedModel.slice(0, 120),
            promptTokens,
            completionTokens,
            totalTokens,
            costUsd,
          ],
        );
      } catch (logErr) {
        console.warn('[aiAgent] falha ao registrar uso de tokens:', logErr);
      }
    }
    const choice = completion.choices?.[0]?.message;
    if (!choice) break;

    const toolCalls = Array.isArray(choice.tool_calls) ? choice.tool_calls : [];
    if (!toolCalls.length) {
      finalReply = typeof choice.content === 'string' ? choice.content.trim() : '';
      break;
    }

    llmMessages.push(choice);

    for (const tc of toolCalls) {
      const fnName = tc.function?.name as string;
      let args: Record<string, any> = {};
      try {
        args = JSON.parse(tc.function?.arguments ?? '{}');
      } catch {
        args = {};
      }

      let toolOutput: unknown;
      try {
        if (fnName === 'search_products') {
          toolOutput = await searchProducts(
            store.id,
            store.slug,
            String(args.query ?? ''),
            args.variation ? String(args.variation) : undefined,
          );
        } else if (fnName === 'create_reservation') {
          toolOutput = await createReservation({
            storeId: store.id,
            customerPhone: msg.fromPhone,
            customerName: msg.pushName,
            items: (Array.isArray(args.items) ? args.items : []) as ReservationItemInput[],
            deliveryType: args.delivery_type === 'entrega' ? 'entrega' : 'retirada',
            deliveryAddress: args.address ? String(args.address) : null,
          });
        } else if (fnName === 'generate_pix') {
          const orderId = String(args.order_id ?? '');
          const ordRes = await pool.query(
            `SELECT id, total, status FROM orders WHERE id = $1 AND store_id = $2 LIMIT 1`,
            [orderId, store.id],
          );
          if (!ordRes.rows.length) {
            throw new Error('Pedido não encontrado para esta loja.');
          }
          const ord = ordRes.rows[0];
          const pixProvider = (store.pix_provider || config.pixProvider) as PixProviderName;
          const apiKey = decryptSecret(store.pix_api_key_enc as string | null);
          const pix = await createDynamicPix({
            provider: pixProvider,
            apiKey,
            orderId: ord.id,
            amount: Number(ord.total),
            description: `Pedido ${store.name} #${String(ord.id).slice(0, 8)}`,
            customerName: msg.pushName ?? 'Cliente',
          });
          await pool.query(
            `UPDATE orders SET pix_qr_code = $1, pix_payment_id = $2, updated_at = NOW() WHERE id = $3 AND store_id = $4`,
            [pix.qrCode, pix.paymentId, ord.id, store.id],
          );
          toolOutput = {
            orderId: ord.id,
            amount: Number(ord.total),
            pixCopiaECola: pix.qrCode,
            paymentId: pix.paymentId,
            provider: pix.provider,
          };
        } else if (fnName === 'send_product_photo') {
          const productId = String(args.productId ?? '').trim();
          const prodRes = await pool.query(
            `SELECT id, name, image_url FROM products WHERE id = $1 AND store_id = $2 AND active = true LIMIT 1`,
            [productId, store.id],
          );
          if (!prodRes.rows.length) {
            throw new Error('Produto não encontrado nesta loja.');
          }
          const prod = prodRes.rows[0];
          const imageUrl = String(prod.image_url ?? '').trim();
          if (!imageUrl) {
            throw new Error(`O produto "${prod.name}" não tem foto cadastrada.`);
          }
          // Reusa o downloader do gateway (proteção contra SSRF e limite de tamanho).
          const media = await downloadMediaBase64(msg.instance, null, 'image', imageUrl);
          if (!media) {
            throw new Error(`Não consegui carregar a foto de "${prod.name}" agora.`);
          }
          const sent = await sendImage(
            msg.instance,
            primaryTarget,
            {
              mimetype: media.mimetype || guessImageMimeType(imageUrl),
              filename: imageFilenameFromUrl(imageUrl),
              data: media.base64,
            },
            null,
            fallbackTargets,
            provider,
          );
          toolOutput = sent
            ? { sent: true, product: String(prod.name) }
            : { sent: false, error: 'O WhatsApp recusou o envio da foto.' };
        } else if (fnName === 'pause_ai') {
          const reason = String(args.reason ?? 'Solicitou atendimento humano');
          await pool.query(
            `UPDATE conversations SET ai_paused = true, pause_reason = $1, updated_at = NOW() WHERE id = $2`,
            [reason, conv.id],
          );
          await sendText(
            msg.instance,
            String(store.owner_phone),
            `⚠️ *Atendimento Humano Solicitado*\nLoja: ${store.name}\nCliente: ${msg.pushName ?? msg.fromPhone} (${msg.fromPhone})\nMotivo: ${reason}\nA IA foi pausada nessa conversa.`,
            [],
            provider,
          );
          toolOutput = { paused: true, reason };
        } else {
          toolOutput = { error: `Ferramenta desconhecida: ${fnName}` };
        }
      } catch (err) {
        toolOutput = { error: err instanceof Error ? err.message : String(err) };
      }

      llmMessages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(toolOutput),
      });
    }
  }

  if (!finalReply) return;

  const userSummary = safeText || (msg.imageUrl ? '[Imagem enviada]' : '[Áudio enviado]');
  const updatedHistory: StoredMessage[] = [
    ...history,
    { role: 'user' as const, content: userSummary, at: new Date().toISOString() },
    { role: 'assistant' as const, content: finalReply, at: new Date().toISOString() },
  ].slice(-MAX_CONTEXT_MESSAGES);

  await pool.query(
    `UPDATE conversations SET messages = $1::jsonb, updated_at = NOW() WHERE id = $2`,
    [JSON.stringify(updatedHistory), conv.id],
  );

  const sentOk = await sendText(msg.instance, primaryTarget, finalReply, fallbackTargets, provider);
  if (sentOk) {
    // A cota acompanha o custo: cada rodada de LLM consumida (inclusive as
    // rodadas extras de ferramenta) conta como 1 mensagem. Antes contava só o
    // turno, então um turno com 5 rodadas custava 5x e era cobrado 1x.
    const units = Math.max(1, llmRounds);
    await pool.query(
      `UPDATE stores SET messages_used_cycle = messages_used_cycle + $2, updated_at = NOW() WHERE id = $1`,
      [store.id, units],
    );
  }
}
