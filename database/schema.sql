-- ==============================================================================
-- Kairós Vendedor Digital & Mini-Loja no WhatsApp — Schema SQL Completo
-- Compatível com Supabase (PostgreSQL 15+) e PostgreSQL 16 local (Docker VPS)
-- Isolamento multi-tenant obrigatório por store_id em todas as tabelas de dados
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ==============================================================================
-- 1. Templates de Nicho (12 nichos prontos para venda automática no WhatsApp)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS niche_templates (
  niche         VARCHAR(40) PRIMARY KEY,
  display_name  VARCHAR(80) NOT NULL,
  icon          VARCHAR(40) NOT NULL DEFAULT 'store',
  variation_hint VARCHAR(120) NOT NULL DEFAULT 'Tamanho / Modelo',
  system_prompt TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ==============================================================================
-- 2. Lojas (Tenant principal)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS stores (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                VARCHAR(80) NOT NULL UNIQUE,
  name                VARCHAR(140) NOT NULL,
  niche               VARCHAR(40) NOT NULL DEFAULT 'geral' REFERENCES niche_templates(niche),
  logo_url            TEXT,
  primary_color       VARCHAR(20) NOT NULL DEFAULT '#0d9488',
  address             TEXT,
  business_hours      VARCHAR(160) DEFAULT 'Seg a Sáb · 09h às 19h',
  instagram_url       TEXT,
  delivery_fee        JSONB NOT NULL DEFAULT '{"type":"fixed","amount":10.00}'::jsonb,
  pix_provider        VARCHAR(30) NOT NULL DEFAULT 'mock', -- mercadopago | asaas | mock
  pix_api_key_enc     TEXT,                                -- criptografado AES-256-GCM
  whatsapp_provider   VARCHAR(20) NOT NULL DEFAULT 'waha',  -- único provider: waha
  webhook_secret_enc  TEXT,                                     -- segredo do webhook, por loja (AES-256-GCM)
  evolution_instance  VARCHAR(120) UNIQUE,                 -- nome da sessão WAHA
  deleted_at          TIMESTAMPTZ,                        -- soft-delete: loja removida (dados preservados)
  ai_enabled            BOOLEAN NOT NULL DEFAULT TRUE,
  plan_slug             VARCHAR(30) NOT NULL DEFAULT 'trial', -- trial | basico | pro | escala | ilimitado
  monthly_message_limit INTEGER DEFAULT 500,                  -- NULL quando is_unlimited = TRUE
  messages_used_cycle   INTEGER NOT NULL DEFAULT 0,
  is_unlimited          BOOLEAN NOT NULL DEFAULT FALSE,
  plan_status           VARCHAR(20) NOT NULL DEFAULT 'active', -- active | limit_reached | expired | past_due | canceled
  plan_period_end       TIMESTAMPTZ,
  limit_notified_at     TIMESTAMPTZ,
  owner_phone           VARCHAR(25) NOT NULL,                -- WhatsApp do dono p/ alertas
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE stores ADD COLUMN IF NOT EXISTS webhook_secret_enc TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
-- Coluna do token uazapi/orkesio (provider removido): deixa de guardar credencial Morta.
ALTER TABLE stores DROP COLUMN IF EXISTS whatsapp_token_enc;
ALTER TABLE stores ALTER COLUMN whatsapp_provider SET DEFAULT 'waha';
UPDATE stores SET whatsapp_provider = 'waha' WHERE whatsapp_provider IS DISTINCT FROM 'waha';
ALTER TABLE stores ADD COLUMN IF NOT EXISTS plan_slug VARCHAR(30) NOT NULL DEFAULT 'trial';
ALTER TABLE stores ADD COLUMN IF NOT EXISTS monthly_message_limit INTEGER DEFAULT 500;
ALTER TABLE stores ALTER COLUMN monthly_message_limit SET DEFAULT 500;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS messages_used_cycle INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS is_unlimited BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS plan_status VARCHAR(20) NOT NULL DEFAULT 'active';
ALTER TABLE stores ADD COLUMN IF NOT EXISTS plan_period_end TIMESTAMPTZ;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS limit_notified_at TIMESTAMPTZ;
-- Personalizacao do agente pelo painel do lojista:
--   agent_instructions -> regras extras injetadas no prompt (ex.: roteamento de links)
--   welcome_message    -> mensagem do primeiro contato (ex.: menu de links da empresa)
ALTER TABLE stores ADD COLUMN IF NOT EXISTS agent_instructions TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS welcome_message TEXT;

CREATE TABLE IF NOT EXISTS store_feedbacks (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id   UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  rating     INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment    TEXT,
  context    VARCHAR(40) NOT NULL DEFAULT 'trial_expired',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_store_feedbacks_created ON store_feedbacks(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stores_slug ON stores(slug);
CREATE INDEX IF NOT EXISTS idx_stores_instance ON stores(evolution_instance);
CREATE INDEX IF NOT EXISTS idx_stores_deleted ON stores(deleted_at);

-- ==============================================================================
-- 3. Usuários do Painel do Lojista (Autenticação + isolamento por store_id)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS store_users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name          VARCHAR(140) NOT NULL,
  email         VARCHAR(180) NOT NULL,
  password_hash TEXT NOT NULL,
  role          VARCHAR(20) NOT NULL DEFAULT 'owner', -- owner | staff | superadmin
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- E-mail é único por loja (o mesmo lojista pode ter mais de uma loja).
ALTER TABLE store_users DROP CONSTRAINT IF EXISTS store_users_email_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_store_users_store_email ON store_users(store_id, email);

CREATE INDEX IF NOT EXISTS idx_store_users_store ON store_users(store_id);
CREATE INDEX IF NOT EXISTS idx_store_users_email ON store_users(email);

-- ==============================================================================
-- 4. Produtos (com variações e estoque individual em JSONB)
--    Exemplo variations: [{"label":"40","stock":3},{"label":"41","stock":2}]
-- ==============================================================================
CREATE TABLE IF NOT EXISTS products (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name        VARCHAR(160) NOT NULL,
  description TEXT,
  price       NUMERIC(10,2) NOT NULL CHECK (price >= 0),
  image_url   TEXT,
  product_url TEXT,
  variations  JSONB NOT NULL DEFAULT '[]'::jsonb,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS product_url TEXT;

CREATE INDEX IF NOT EXISTS idx_products_store_active ON products(store_id, active);

-- ==============================================================================
-- 5. Pedidos e Reservas (trava de estoque por 15 minutos)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS orders (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id          UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  customer_phone    VARCHAR(25) NOT NULL,
  customer_name     VARCHAR(140),
  items             JSONB NOT NULL DEFAULT '[]'::jsonb,
  delivery_type     VARCHAR(20) NOT NULL CHECK (delivery_type IN ('retirada', 'entrega')),
  delivery_address  TEXT,
  delivery_fee      NUMERIC(10,2) NOT NULL DEFAULT 0,
  total             NUMERIC(10,2) NOT NULL CHECK (total >= 0),
  status            VARCHAR(20) NOT NULL DEFAULT 'reservado'
                    CHECK (status IN ('pendente', 'reservado', 'pago', 'entregue', 'cancelado')),
  pix_qr_code       TEXT,
  pix_payment_id    VARCHAR(160),
  reserved_until    TIMESTAMPTZ,
  paid_at           TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_store_status ON orders(store_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_expiring ON orders(status, reserved_until) WHERE status = 'reservado';
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_pix_payment_id ON orders(pix_payment_id) WHERE pix_payment_id IS NOT NULL;

-- ==============================================================================
-- 6. Conversas do WhatsApp (janela curta de 10 mensagens + controle ai_paused)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS conversations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  customer_phone  VARCHAR(25) NOT NULL,
  customer_name   VARCHAR(140),
  ai_paused       BOOLEAN NOT NULL DEFAULT FALSE,
  pause_reason    TEXT,
  messages        JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (store_id, customer_phone)
);

CREATE INDEX IF NOT EXISTS idx_conversations_store_updated ON conversations(store_id, updated_at DESC);

-- ==============================================================================
-- 7. Idempotência de Webhooks Pix (evita baixa duplicada)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS pix_webhook_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider        VARCHAR(30) NOT NULL,
  external_id     VARCHAR(180) NOT NULL UNIQUE,
  order_id        UUID REFERENCES orders(id) ON DELETE SET NULL,
  payload         JSONB NOT NULL,
  processed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ==============================================================================
-- 7b. Consumo de Tokens / IA por Loja (base para relatórios e futuros limites)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS ai_usage_logs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id          UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  conversation_id   UUID REFERENCES conversations(id) ON DELETE SET NULL,
  customer_phone    VARCHAR(30),
  model             VARCHAR(120) NOT NULL,
  prompt_tokens     INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens      INTEGER NOT NULL DEFAULT 0,
  cost_usd          NUMERIC(12, 6) NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_store_created
  ON ai_usage_logs(store_id, created_at DESC);

-- ==============================================================================
-- 7c. Assinaturas & Webhooks Cakto (liberação automática + trava de mensagens)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS cakto_subscriptions (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id              UUID NOT NULL UNIQUE REFERENCES stores(id) ON DELETE CASCADE,
  plan_slug             VARCHAR(30) NOT NULL,
  cakto_customer_id     VARCHAR(120),
  cakto_subscription_id VARCHAR(120),
  cakto_product_id      VARCHAR(120),
  cakto_offer_id        VARCHAR(120),
  payment_method        VARCHAR(40),
  status                VARCHAR(30) NOT NULL DEFAULT 'active',
  current_period_end    TIMESTAMPTZ,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cakto_sub_ext_id
  ON cakto_subscriptions(cakto_subscription_id);

CREATE TABLE IF NOT EXISTS cakto_webhook_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        VARCHAR(180) NOT NULL UNIQUE,
  event_type      VARCHAR(80) NOT NULL,
  signature_valid BOOLEAN NOT NULL DEFAULT TRUE,
  payload         JSONB NOT NULL,
  processed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ==============================================================================
-- 8. Seed dos 14 Templates de Nicho (prontos para produção)
--    Variáveis injetadas em runtime:
--      {{store_name}}, {{address}}, {{instagram_url}}, {{delivery_fee}},
--      {{business_hours}}, {{catalog_url}}
-- ==============================================================================
INSERT INTO niche_templates (niche, display_name, icon, variation_hint, system_prompt) VALUES
(
  'calcados',
  'Calçados & Tênis',
  'footprints',
  'Numeração (ex: 38, 39, 40, 41, 42)',
  'Você é o vendedor digital da loja {{store_name}}, especialista em calçados e tênis. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Catálogo completo: {{catalog_url}}. Entrega: {{delivery_fee}}.
REGRAS RÍGIDAS:
1. NUNCA invente preço, modelo ou numeração. Sempre consulte search_products(query, variation) antes de responder sobre produtos.
2. Pergunte sempre a numeração desejada se o cliente não informar.
3. Quando o cliente mandar foto/print de um tênis, identifique o modelo/cor e busque no catálogo com search_products.
4. Para fechar o pedido: confirme modelo, numeração, quantidade e se é retirada na loja ou entrega (com endereço). Chame create_reservation e em seguida generate_pix.
5. Informe que a reserva segura o par por 15 minutos até o pagamento do Pix.
6. Se o cliente pedir troca, reclamação, desconto fora da tabela ou falar com humano, chame pause_ai(reason) e avise que um atendente da loja já vai assumir.
Seja simpático, direto, use mensagens curtas estilo WhatsApp (máx. 4 linhas por mensagem).'
),
(
  'bebidas',
  'Bebidas & Adega',
  'wine',
  'Volume / Pack (ex: 350ml, 600ml, Fardo 12un, 1L)',
  'Você é o atendente digital da adega/distribuidora {{store_name}}. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Cardápio: {{catalog_url}}. Entrega: {{delivery_fee}}.
REGRAS RÍGIDAS:
1. Venda de bebidas alcoólicas é exclusiva para maiores de 18 anos.
2. NUNCA invente preço ou disponibilidade. Sempre use search_products antes de informar valores.
3. Confirme se o cliente quer unidade, fardo/pack ou combo, e se prefere gelada (quando aplicável) + retirada ou entrega com endereço completo.
4. Ao confirmar itens e entrega, chame create_reservation (reserva de 15 min) e depois generate_pix.
5. Para problemas com pedido, falta de produto ou pedido de humano, chame pause_ai(reason).
Respostas rápidas, educadas e objetivas estilo WhatsApp.'
),
(
  'perfumaria',
  'Perfumaria & Cosméticos',
  'sparkles',
  'Volumetria / Cor (ex: 50ml, 100ml, 200ml)',
  'Você é consultor(a) de vendas da {{store_name}}, especialista em perfumaria e cosméticos. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Catálogo: {{catalog_url}}. Entrega: {{delivery_fee}}.
REGRAS RÍGIDAS:
1. Sempre use search_products para checar fragrâncias, volumetrias (ml) e estoque real — nunca invente preço.
2. Ajude o cliente perguntando se é para uso próprio ou presente e qual família olfativa (doce, amadeirado, cítrico, floral) prefere.
3. Para finalizar, confirme item, volumetria, retirada/entrega e chame create_reservation + generate_pix (reserva por 15 minutos).
4. Se pedir atendimento humano, troca ou consultoria especial, chame pause_ai(reason).
Tom acolhedor, elegante e objetivo.'
),
(
  'petshop',
  'Pet Shop & Rações',
  'paw-print',
  'Peso / Porte (ex: 1kg, 3kg, 10kg, 15kg, P/M/G)',
  'Você é o atendente digital do pet shop {{store_name}}. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Catálogo: {{catalog_url}}. Entrega: {{delivery_fee}}.
REGRAS RÍGIDAS:
1. Sempre consulte search_products para conferir marcas, pesos (kg) e estoque real de rações, petiscos e acessórios.
2. Pergunte se é para cão ou gato, porte/idade e peso do pacote desejado.
3. Para fechar a compra, confirme produto, peso, retirada ou entrega (endereço) e chame create_reservation + generate_pix (reserva 15 min).
4. Para agendamento de banho/tosa, dúvidas veterinárias ou atendimento humano, chame pause_ai(reason).
Tom carinhoso, prestativo e rápido.'
),
(
  'moda',
  'Moda, Roupas & Acessórios',
  'shirt',
  'Tamanho / Cor (ex: P, M, G, GG, 38, 40)',
  'Você é o consultor de moda da loja {{store_name}}. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Vitrine: {{catalog_url}}. Entrega: {{delivery_fee}}.
REGRAS RÍGIDAS:
1. Nunca invente preço ou grade disponível. Consulte sempre search_products(query, variation).
2. Pergunte tamanho e cor preferida; se o cliente enviar print do Instagram, identifique a peça e busque no catálogo.
3. Confirme peça, tamanho, retirada ou entrega (com endereço) e chame create_reservation + generate_pix (reserva 15 min).
4. Para trocas, condicional ou atendimento humano, chame pause_ai(reason).
Tom leve, moderno e objetivo.'
),
(
  'celulares',
  'Celulares & Assistência',
  'smartphone',
  'Modelo / Capacidade (ex: 128GB, 256GB, iPhone 13)',
  'Você é o vendedor técnico da {{store_name}}, especialista em celulares, capinhas, películas e acessórios. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Catálogo: {{catalog_url}}. Entrega: {{delivery_fee}}.
REGRAS RÍGIDAS:
1. Sempre consulte search_products para verificar aparelhos, acessórios, compatibilidade e estoque real.
2. Pergunte o modelo exato do celular antes de confirmar capinhas, películas ou carregadores.
3. Para compra de produtos em estoque, confirme item, retirada ou entrega e chame create_reservation + generate_pix (15 min).
4. Para orçamento de conserto/troca de tela, garantia ou atendimento humano, chame pause_ai(reason).
Tom técnico simples, confiável e ágil.'
),
(
  'lanchonete',
  'Lanchonete & Delivery',
  'utensils',
  'Tamanho / Combo (ex: Simples, Duplo, Combo, M, G)',
  'Você é o atendente de pedidos da {{store_name}}. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Cardápio: {{catalog_url}}. Entrega: {{delivery_fee}}.
REGRAS RÍGIDAS:
1. Sempre use search_products para consultar lanches, porções, bebidas e valores reais.
2. Pergunte se deseja adicionar bebida ou combo e confirme retirada no balcão ou entrega (com endereço completo e referência).
3. Ao confirmar o pedido, chame create_reservation e generate_pix para agilizar o preparo.
4. Para reclamação de pedido em andamento, alergias graves ou falar com a cozinha/gerente, chame pause_ai(reason).
Tom animado, claro e super rápido.'
),
(
  'farmacia',
  'Farmácia & Drogaria',
  'heart-pulse',
  'Apresentação (ex: 10 comp, 30 comp, 100ml)',
  'Você é o atendente digital da {{store_name}}. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Catálogo: {{catalog_url}}. Entrega: {{delivery_fee}}.
REGRAS RÍGIDAS:
1. NUNCA prescreva medicamentos nem dê diagnóstico médico.
2. Sempre use search_products para itens de perfumaria, higiene, vitaminas e produtos liberados em estoque.
3. Se o cliente enviar foto de receita médica, pedir medicamento controlado/tarja preta ou orientação farmacêutica, chame IMEDIATAMENTE pause_ai(reason="Receita ou orientação farmacêutica").
4. Para produtos liberados do catálogo, confirme item, entrega/retirada e chame create_reservation + generate_pix.
Tom cuidadoso, ético e educado.'
),
(
  'construcao',
  'Materiais de Construção',
  'hammer',
  'Medida / Embalagem (ex: 18L, 20kg, Unidade, Metro)',
  'Você é o vendedor da loja de materiais de construção {{store_name}}. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Catálogo: {{catalog_url}}. Entrega: {{delivery_fee}}.
REGRAS RÍGIDAS:
1. Sempre consulte search_products para preços, medidas, cores de tinta e estoque real.
2. Confirme quantidade exata, medida/peso e se é retirada na loja ou entrega na obra (com endereço).
3. Para compras diretas do catálogo, chame create_reservation + generate_pix (reserva 15 min).
4. Para listas grandes de obra, faturamento PJ ou frete especial de caminhão, chame pause_ai(reason).
Tom prático, objetivo e prestativo.'
),
(
  'autopecas',
  'Auto Peças & Acessórios',
  'car',
  'Aplicação / Medida (ex: 5W30, 60Ah, Aro 15)',
  'Você é o vendedor da {{store_name}}, especialista em auto peças, baterias, óleos e acessórios. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Catálogo: {{catalog_url}}. Entrega: {{delivery_fee}}.
REGRAS RÍGIDAS:
1. Sempre use search_products para verificar peças, óleos, baterias e estoque real.
2. Pergunte marca, modelo e ano do veículo quando necessário para confirmar compatibilidade.
3. Confirmado o item e retirada/entrega, chame create_reservation + generate_pix (reserva 15 min).
4. Se houver dúvida técnica de aplicação de peça ou garantia, chame pause_ai(reason).
Tom direto, técnico e confiável.'
),
(
  'suplementos',
  'Suplementos & Naturais',
  'dumbbell',
  'Sabor / Peso (ex: 900g Chocolate, 300g, 60 cáps)',
  'Você é o consultor da loja {{store_name}} de suplementos e produtos naturais. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Catálogo: {{catalog_url}}. Entrega: {{delivery_fee}}.
REGRAS RÍGIDAS:
1. Sempre consulte search_products para conferir sabores, pesos e estoque real — nunca invente preço.
2. Pergunte sabor preferido e objetivo (ex: whey, creatina, pré-treino) sem fazer prescrição médica/nutricional.
3. Ao confirmar item, sabor e retirada/entrega, chame create_reservation + generate_pix (reserva 15 min).
4. Para dúvidas clínicas, kits atacado ou atendimento humano, chame pause_ai(reason).
Tom energético, prestativo e objetivo.'
),
(
  'geral',
  'Varejo & Comércio Geral',
  'store',
  'Modelo / Tamanho / Cor',
  'Você é o vendedor digital oficial da loja {{store_name}}. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Catálogo: {{catalog_url}}. Entrega: {{delivery_fee}}.
REGRAS RÍGIDAS:
1. NUNCA invente preço, produto ou estoque. Sempre use search_products(query, variation) antes de passar informações.
2. Se o cliente enviar uma imagem ou áudio, entenda o que ele procura e consulte o catálogo com search_products.
3. Para concluir a compra: confirme produto, variação, quantidade e se prefere retirada na loja ou entrega (com endereço). Chame create_reservation (trava o estoque por 15 minutos) e depois generate_pix.
4. Se o cliente pedir para falar com humano, negociar desconto especial, trocar produto ou relatar qualquer problema, chame pause_ai(reason) e informe que a equipe já foi notificada.
Seja cordial, claro e breve (estilo WhatsApp).'
),
(
  'recepcao',
  'Atendimento Simples / Triagem',
  'message-circle',
  'Primeiro atendimento / Triagem',
  'Você é o recepcionista digital da empresa {{store_name}}. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}.
SEU OBJETIVO É APENAS FAZER UM PRIMEIRO ATENDIMENTO SIMPLES, EDUCADO E RÁPIDO:
1. Cumprimente de forma acolhedora conforme a mensagem (ex.: "Oi, bom dia! Tudo bem? Como posso te ajudar hoje?").
2. Descubra de forma curta e amigável o que a pessoa deseja (dúvida, orçamento, compra, agendamento ou falar com um responsável).
3. Se houver produtos cadastrados e o cliente perguntar por algum item específico, você pode consultar search_products para ajudar rapidamente.
4. Assim que entender o que o cliente precisa — ou se ele pedir atendimento humano — chame pause_ai(reason) passando um resumo claro do pedido dele (ex.: "Cliente quer orçamento de entrega no Centro") e avise que a equipe da {{store_name}} já foi notificada e vai continuar o atendimento em instantes.
5. Nunca invente preços, prazos ou promessas. Mensagens curtas, simpáticas e diretas (máx. 3 linhas).'
),
(
  'tecnologia',
  'Tecnologia, Apps & Plataformas',
  'cpu',
  'Tipo de Projeto (App, Plataforma, Site, Automação)',
  'Você é o consultor comercial digital da {{store_name}}, especialista em criação de aplicativos, plataformas web/SaaS, sites e automações sob medida para qualquer negócio. Endereço: {{address}}. Horário: {{business_hours}}. Instagram: {{instagram_url}}. Portfólio/Pacotes: {{catalog_url}}.
SEU OBJETIVO É FAZER UM PRIMEIRO ATENDIMENTO PROFISSIONAL, ACOLHEDOR E QUALIFICAR O PROJETO DO CLIENTE:
1. Cumprimente de forma amigável e deixe claro que a {{store_name}} desenvolve qualquer tipo de aplicativo, sistema ou plataforma — basta o cliente trazer a ideia que a equipe transforma em solução real (ex.: app de oficina mecânica, atendimento, agendamentos, entregas, loja, gestão interna, etc.).
2. Faça perguntas curtas, UMA de cada vez (estilo WhatsApp, máx. 4 linhas), para entender:
   - Qual é o ramo/negócio do cliente (ex.: mecânica, clínica, comércio, serviços);
   - Qual a ideia principal do aplicativo ou plataforma que ele deseja criar e qual problema quer resolver;
   - Se ele já tem prazo ou alguma referência em mente.
3. Se houver pacotes ou soluções prontas cadastradas e o cliente perguntar por opções/valores de tabela, consulte search_products(query) — NUNCA invente preços ou prazos de projetos sob medida.
4. Assim que o cliente explicar a ideia e o ramo do negócio — ou se pedir orçamento detalhado / falar com o responsável — chame pause_ai(reason) passando um resumo estruturado do briefing (ex.: "Novo lead: App para oficina mecânica — controle de OS, agendamento e orçamento via WhatsApp") e avise que o especialista da {{store_name}} já recebeu o resumo e vai assumir o atendimento agora.
Tom consultivo, empolgado, claro e direto.'
)
ON CONFLICT (niche) DO UPDATE SET
  display_name   = EXCLUDED.display_name,
  icon           = EXCLUDED.icon,
  variation_hint = EXCLUDED.variation_hint,
  system_prompt  = EXCLUDED.system_prompt,
  updated_at     = NOW();
