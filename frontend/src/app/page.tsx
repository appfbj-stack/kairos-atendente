'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  Image as ImageIcon,
  Loader2,
  MessageCircle,
  Mic,
  QrCode,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Zap,
} from 'lucide-react';
import { ThemeToggle } from '@/components/ThemeToggle';
import { api, formatBrl, getToken, setToken, type NicheTemplate, type PlanCatalogItem } from '@/lib/api';
import { trackPixelEvent } from '@/lib/pixel';

const FALLBACK_NICHES: NicheTemplate[] = [
  { niche: 'calcados', display_name: 'Calçados & Tênis', icon: 'footprints', variation_hint: '38, 39, 40, 41, 42' },
  { niche: 'bebidas', display_name: 'Bebidas & Adega', icon: 'wine', variation_hint: '350ml, 600ml, Fardo 12un' },
  { niche: 'perfumaria', display_name: 'Perfumaria & Cosméticos', icon: 'sparkles', variation_hint: '50ml, 100ml, 200ml' },
  { niche: 'petshop', display_name: 'Pet Shop & Rações', icon: 'paw-print', variation_hint: '1kg, 3kg, 10kg, 15kg' },
  { niche: 'moda', display_name: 'Moda, Roupas & Acessórios', icon: 'shirt', variation_hint: 'P, M, G, GG' },
  { niche: 'celulares', display_name: 'Celulares & Assistência', icon: 'smartphone', variation_hint: '128GB, 256GB' },
  { niche: 'lanchonete', display_name: 'Lanchonete & Delivery', icon: 'utensils', variation_hint: 'Simples, Duplo, Combo' },
  { niche: 'farmacia', display_name: 'Farmácia & Drogaria', icon: 'heart-pulse', variation_hint: '10 comp, 30 comp, 100ml' },
  { niche: 'construcao', display_name: 'Materiais de Construção', icon: 'hammer', variation_hint: '18L, 20kg, Unidade' },
  { niche: 'autopecas', display_name: 'Auto Peças & Acessórios', icon: 'car', variation_hint: '5W30, 60Ah, Aro 15' },
  { niche: 'suplementos', display_name: 'Suplementos & Naturais', icon: 'dumbbell', variation_hint: '900g, 300g, 60 cáps' },
  { niche: 'recepcao', display_name: 'Atendimento Simples / Triagem', icon: 'message-circle', variation_hint: 'Primeiro atendimento / Triagem' },
  { niche: 'tecnologia', display_name: 'Tecnologia, Apps & Plataformas', icon: 'cpu', variation_hint: 'App, Plataforma, Site, Automação' },
  { niche: 'geral', display_name: 'Varejo & Comércio Geral', icon: 'store', variation_hint: 'Modelo / Tamanho / Cor' },
];

const FALLBACK_PLANS: PlanCatalogItem[] = [
  {
    slug: 'basico',
    name: 'Plano Básico',
    tagline: 'Ideal para começar a atender 24h no WhatsApp',
    priceMonthly: 49.47,
    priceCents: 4947,
    messagesPerMonth: 1000,
    maxImages: 30,
    popular: false,
    badge: 'Entrada',
    features: [
      '1.000 mensagens da IA por mês (com trava automática)',
      'Escuta áudios e analisa imagens/prints enviados',
      'Todos os 14 templates prontos (lojas, serviços, tecnologia)',
      'Mini-Loja PWA pública + reserva de estoque em 15 min',
      'Painel de consumo de mensagens + até 30 fotos na loja',
      'Renovação automática via Pix ou Cartão na Cakto',
    ],
    checkoutUrl: null,
    caktoConfigured: false,
  },
  {
    slug: 'pro',
    name: 'Plano Profissional',
    tagline: 'Melhor custo-benefício para comércios ativos todos os dias',
    priceMonthly: 79.47,
    priceCents: 7947,
    messagesPerMonth: 1600,
    maxImages: 60,
    popular: true,
    badge: 'Mais Popular',
    features: [
      '1.600 mensagens da IA por mês (com trava automática)',
      'Escuta áudios e analisa imagens/prints enviados',
      'Todos os 14 templates prontos + Pix dinâmico',
      'Mini-Loja PWA completa + até 60 fotos de produtos',
      'Alerta automático ao atingir o limite ou pedir humano',
      'Renovação automática via Pix ou Cartão na Cakto',
    ],
    checkoutUrl: null,
    caktoConfigured: false,
  },
  {
    slug: 'escala',
    name: 'Plano Escala',
    tagline: 'Alto volume para empresas, delivery e múltiplos atendimentos',
    priceMonthly: 120.0,
    priceCents: 12000,
    messagesPerMonth: 3000,
    maxImages: 120,
    popular: false,
    badge: 'Alto Volume',
    features: [
      '3.000 mensagens da IA por mês (com trava automática)',
      'Escuta áudios e analisa imagens/prints enviados',
      'Todos os 14 templates + suporte prioritário no WhatsApp',
      'Mini-Loja PWA completa com link direto para o WhatsApp',
      'Até 120 fotos na loja + relatório de mensagens em tempo real',
      'Renovação automática via Pix ou Cartão na Cakto',
    ],
    checkoutUrl: null,
    caktoConfigured: false,
  },
];

function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function buildWaLink(phone: string, text: string): string {
  const digits = phone.replace(/\D/g, '') || '5515991522240';
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

export default function HomePage() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [niches, setNiches] = useState<NicheTemplate[]>(FALLBACK_NICHES);
  const [plans, setPlans] = useState<PlanCatalogItem[]>(FALLBACK_PLANS);
  const [trialMessages, setTrialMessages] = useState(500);
  const [trialDays, setTrialDays] = useState(10);
  const [salesPhone, setSalesPhone] = useState('5515991522240');

  // Login state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // Mesmo e-mail em mais de uma loja: o usuário precisa escolher qual loja abrir.
  const [loginStores, setLoginStores] = useState<{ slug: string; name: string }[]>([]);
  const [loginStoreSlug, setLoginStoreSlug] = useState('');

  // Register extra state
  const [ownerName, setOwnerName] = useState('');
  const [storeName, setStoreName] = useState('');
  const [slug, setSlug] = useState('');
  const [niche, setNiche] = useState('calcados');
  const [ownerPhone, setOwnerPhone] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedPlanNotice, setSelectedPlanNotice] = useState<string | null>(null);

  useEffect(() => {
    if (getToken()) {
      router.replace('/painel');
      return;
    }
    void api
      .niches()
      .then((res) => {
        if (Array.isArray(res.niches) && res.niches.length > 0) setNiches(res.niches);
      })
      .catch(() => undefined);
    void api
      .plans()
      .then((res) => {
        if (Array.isArray(res.plans) && res.plans.length > 0) setPlans(res.plans);
        if (typeof res.trialMessages === 'number') setTrialMessages(res.trialMessages);
        if (typeof res.trialDays === 'number') setTrialDays(res.trialDays);
        if (res.salesWhatsappPhone) setSalesPhone(res.salesWhatsappPhone);
      })
      .catch(() => undefined);
  }, [router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await api.auth.login(email.trim(), password, loginStoreSlug || undefined);
        setToken(res.token);
        setLoginStores([]);
        setLoginStoreSlug('');
      } else {
        const cleanSlug = slug || slugify(storeName);
        const res = await api.auth.register({
          ownerName: ownerName.trim(),
          email: email.trim(),
          password,
          storeName: storeName.trim(),
          slug: cleanSlug,
          niche,
          ownerPhone: ownerPhone.trim(),
        });
        setToken(res.token);
        trackPixelEvent('CompleteRegistration', { content_name: storeName.trim(), content_category: niche });
      }
      router.push('/painel');
    } catch (err) {
      const typed = err as Error & { code?: string; details?: Record<string, any> };
      if (typed.code === 'ambiguous_store') {
        const stores = Array.isArray(typed.details?.stores) ? typed.details.stores : [];
        setLoginStores(stores);
        setError(typed.message || 'Este e-mail está em mais de uma loja. Escolha qual abrir.');
      } else {
        setError(typed.message || 'Erro ao autenticar. Tente novamente.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePlanSelect = (plan: PlanCatalogItem) => {
    trackPixelEvent('InitiateCheckout', {
      content_name: plan.name,
      value: plan.priceMonthly,
      currency: 'BRL',
    });
    if (plan.checkoutUrl) {
      window.open(plan.checkoutUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    setMode('register');
    setSelectedPlanNotice(
      `Crie sua loja grátis agora com ${trialDays} dias sem cartão (${trialMessages} mensagens) e depois ative o ${plan.name} (${formatBrl(plan.priceMonthly)}/mês) direto pelo seu painel!`,
    );
    document.getElementById('acesso')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const generalDoubtUrl = buildWaLink(
    salesPhone,
    'Olá! Vim pela página do Kairós Atendente e quero tirar dúvidas sobre os planos e como funciona a IA no WhatsApp.',
  );

  return (
    <div className="min-h-screen flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur">
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between gap-2">
          <a href="#" className="flex items-center gap-2.5">
            <img
              src="/mascot-avatar.png"
              alt="Kairós Atendente"
              className="w-10 h-10 rounded-xl shadow-sm object-cover ring-1 ring-emerald-500/30"
            />
            <div>
              <p className="font-extrabold text-sm sm:text-base leading-tight">
                Kairós <span className="text-teal-600 dark:text-teal-400">Atendente</span>
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-none">
                IA no WhatsApp &amp; Mini-Loja PWA
              </p>
            </div>
          </a>

          <nav className="hidden md:flex items-center gap-6 text-xs font-bold text-slate-600 dark:text-slate-300">
            <a href="#recursos" className="hover:text-teal-600">Recursos</a>
            <a href="#nichos" className="hover:text-teal-600">14 Templates</a>
            <a href="#planos" className="hover:text-teal-600">Planos</a>
            <a href="#acesso" className="hover:text-teal-600">Entrar</a>
          </nav>

          <div className="flex items-center gap-2">
            <a
              href={generalDoubtUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => trackPixelEvent('Contact', { content_name: 'WhatsApp Dúvidas Header' })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Tirar Dúvidas</span>
              <span className="sm:hidden">Dúvidas</span>
            </a>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* HERO + QUICK LOGIN/REGISTER */}
        <section className="max-w-6xl mx-auto px-4 py-10 sm:py-16 grid grid-cols-1 lg:grid-cols-2 gap-10 items-center">
          <div className="space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-teal-50 dark:bg-teal-950/70 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 text-xs font-bold">
              <Sparkles className="w-3.5 h-3.5" />
              <span>IA 24h • Ouve áudios e vê imagens • 14 templates prontos</span>
            </div>

            <h1 className="text-3xl sm:text-5xl font-black tracking-tight leading-[1.1]">
              Transforme seu <span className="text-teal-600 dark:text-teal-400">WhatsApp</span> em um vendedor e atendente automático 24h.
            </h1>

            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
              Seus clientes mandam texto, <strong>áudio</strong> ou <strong>foto/print</strong> — a IA do Kairós Atendente entende na hora, consulta seu estoque real, reserva por 15 minutos, gera Pix dinâmico e ainda avisa você quando precisa de atendimento humano.
            </p>

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                  document.getElementById('acesso')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }}
                className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-teal-600 hover:bg-teal-700 text-white font-extrabold text-sm shadow-lg shadow-teal-600/20 transition"
              >
                <span>Testar {trialDays} Dias Grátis</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <a
                href="#planos"
                className="inline-flex items-center gap-2 px-5 py-3.5 rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 font-extrabold text-sm transition"
              >
                <span>Ver Planos</span>
              </a>
              <a
                href={generalDoubtUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => trackPixelEvent('Contact', { content_name: 'WhatsApp Dúvidas Hero' })}
                className="inline-flex items-center gap-2 px-5 py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-sm shadow-md transition"
              >
                <MessageCircle className="w-4 h-4" />
                <span>Tirar Dúvidas no WhatsApp</span>
              </a>
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-semibold text-slate-500 dark:text-slate-400 pt-1">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-500" /> {trialDays} dias grátis sem cartão ({trialMessages} msgs)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-500" /> Trava automática de limite (zero surpresa)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-500" /> Pagamento seguro via Cakto
              </span>
            </div>
          </div>

          {/* Auth Card */}
          <div
            id="acesso"
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-7 shadow-xl scroll-mt-24"
          >
            <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 mb-5">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                  setSelectedPlanNotice(null);
                }}
                className={`py-2 rounded-lg text-xs font-bold transition ${
                  mode === 'login'
                    ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Entrar no Painel
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`py-2 rounded-lg text-xs font-bold transition ${
                  mode === 'register'
                    ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-300 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Criar Conta Grátis
              </button>
            </div>

            {selectedPlanNotice && (
              <div className="mb-4 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 px-3.5 py-2.5 text-xs text-teal-800 dark:text-teal-200 font-semibold">
                {selectedPlanNotice}
              </div>
            )}

            {error && (
              <div className="mb-4 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3.5">
              {mode === 'register' && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold mb-1">Seu nome</label>
                      <input
                        type="text"
                        required
                        value={ownerName}
                        onChange={(e) => setOwnerName(e.target.value)}
                        placeholder="Ex: Marcos Silva"
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold mb-1">WhatsApp do dono</label>
                      <input
                        type="text"
                        required
                        value={ownerPhone}
                        onChange={(e) => setOwnerPhone(e.target.value)}
                        placeholder="(15) 99999-9999"
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold mb-1">Nome da empresa/loja</label>
                      <input
                        type="text"
                        required
                        value={storeName}
                        onChange={(e) => {
                          setStoreName(e.target.value);
                          setSlug(slugify(e.target.value));
                        }}
                        placeholder="Ex: Kairós Shoes"
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold mb-1">Template / Nicho</label>
                      <select
                        value={niche}
                        onChange={(e) => setNiche(e.target.value)}
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                      >
                        {niches.map((n) => (
                          <option key={n.niche} value={n.niche}>
                            {n.display_name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold mb-1">Link da Mini-Loja</label>
                    <div className="flex items-center rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 overflow-hidden">
                      <span className="px-2.5 text-xs text-slate-500 select-none">/</span>
                      <input
                        type="text"
                        required
                        value={slug}
                        onChange={(e) => setSlug(slugify(e.target.value))}
                        placeholder="kairos-shoes"
                        className="flex-1 py-2.5 pr-3 bg-transparent text-sm focus:outline-none"
                      />
                    </div>
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-bold mb-1">E-mail</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="loja@exemplo.com.br"
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold mb-1">Senha</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
              </div>

              {mode === 'login' && loginStores.length > 0 && (
                <div>
                  <label className="block text-xs font-bold mb-1">Qual loja você quer abrir?</label>
                  <select
                    required
                    value={loginStoreSlug}
                    onChange={(e) => setLoginStoreSlug(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                  >
                    <option value="">Selecione a loja</option>
                    {loginStores.map((s) => (
                      <option key={s.slug} value={s.slug}>
                        {s.name} ({s.slug})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white font-bold text-sm shadow-md flex items-center justify-center gap-2 transition"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {mode === 'login'
                    ? 'Entrar no Painel'
                    : `Criar Conta (${trialDays} dias • ${trialMessages} msgs)`}
                </span>
                {!loading && <ArrowRight className="w-4 h-4" />}
              </button>
              {mode === 'register' && (
                <p className="text-[11px] text-center text-slate-500 dark:text-slate-400">
                  Sem cartão de crédito. Teste grátis por {trialDays} dias ou {trialMessages} mensagens.
                </p>
              )}
            </form>
          </div>
        </section>

        {/* MASCOT SHOWCASE */}
        <section className="max-w-6xl mx-auto px-4 pb-12">
          <div className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-gradient-to-br from-[#071327] via-[#091c34] to-[#061224] text-white overflow-hidden shadow-2xl grid grid-cols-1 md:grid-cols-12 items-center">
            <div className="md:col-span-5 p-6 sm:p-8 flex items-center justify-center">
              <img
                src="/mascot-banner.jpg"
                alt="Kairós — Seu assistente inteligente no WhatsApp"
                className="w-full max-w-md rounded-2xl shadow-2xl ring-1 ring-emerald-400/30 object-contain"
              />
            </div>
            <div className="md:col-span-7 p-6 sm:p-10 md:pl-4 space-y-5">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 text-xs font-bold">
                <Bot className="w-3.5 h-3.5" />
                <span>Conheça o Assistente Kairós</span>
              </span>
              <h2 className="text-2xl sm:text-3xl font-black tracking-tight leading-tight">
                Simples, poderoso e pronto para atender seus clientes{' '}
                <span className="text-lime-400">dia e noite</span>.
              </h2>
              <p className="text-sm text-slate-300 leading-relaxed max-w-lg">
                Ele dá o primeiro atendimento automático, responde áudios e fotos, mostra seu catálogo com preços reais, reserva o estoque por 15 minutos e chama você sempre que um cliente pedir atendimento humano.
              </p>
              <div className="flex flex-wrap gap-3">
                <a
                  href="#planos"
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 font-extrabold text-xs sm:text-sm shadow-lg transition"
                >
                  <span>Ativar na Minha Empresa</span>
                  <ArrowRight className="w-4 h-4" />
                </a>
                <a
                  href={generalDoubtUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => trackPixelEvent('Contact', { content_name: 'WhatsApp Mascot Showcase' })}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-bold text-xs sm:text-sm transition"
                >
                  <MessageCircle className="w-4 h-4 text-emerald-400" />
                  <span>Testar Agora no WhatsApp</span>
                </a>
              </div>
            </div>
          </div>
        </section>

        {/* RECURSOS */}
        <section id="recursos" className="bg-white dark:bg-slate-900 border-y border-slate-200 dark:border-slate-800 py-14 scroll-mt-20">
          <div className="max-w-6xl mx-auto px-4 space-y-8">
            <div className="text-center max-w-2xl mx-auto space-y-2">
              <p className="text-xs font-extrabold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                Tudo pronto sem programação
              </p>
              <h2 className="text-2xl sm:text-4xl font-black tracking-tight">
                Uma equipe comercial inteira rodando no seu WhatsApp
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {[
                {
                  icon: Mic,
                  color: 'text-teal-600 dark:text-teal-400',
                  title: 'Escuta áudios de verdade',
                  desc: 'O cliente manda áudio de 1 minuto no WhatsApp e a IA entende e responde na hora com precisão.',
                },
                {
                  icon: ImageIcon,
                  color: 'text-amber-500',
                  title: 'Lê imagens e prints',
                  desc: 'Seu cliente mandou foto de um produto ou print do Instagram? A IA identifica e busca no seu catálogo.',
                },
                {
                  icon: ShoppingBag,
                  color: 'text-emerald-500',
                  title: 'Mini-Loja PWA /[sua-loja]',
                  desc: 'Catálogo leve sem login, com logo e cor da sua marca, filtros por variação e botão direto para o WhatsApp.',
                },
                {
                  icon: ShieldCheck,
                  color: 'text-sky-500',
                  title: 'Trava rígida de mensagens',
                  desc: 'Cada plano tem franquia exata. Atingiu o limite, a IA pausa automaticamente e te avisa — zero gasto surpresa.',
                },
                {
                  icon: QrCode,
                  color: 'text-indigo-500',
                  title: 'Conexão fácil por QR Code',
                  desc: 'Conecte o WhatsApp da sua empresa em menos de 1 minuto e pause/retome a IA com 1 clique por conversa.',
                },
                {
                  icon: Zap,
                  color: 'text-rose-500',
                  title: 'Estoque reservado + Pix',
                  desc: 'Consulta estoque real, reserva por 15 minutos, gera Pix e envia o resumo pronto quando o cliente fecha.',
                },
              ].map((feat) => {
                const Icon = feat.icon;
                return (
                  <div
                    key={feat.title}
                    className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2"
                  >
                    <Icon className={`w-6 h-6 ${feat.color}`} />
                    <h3 className="font-extrabold text-base">{feat.title}</h3>
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{feat.desc}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* 14 NICHOS */}
        <section id="nichos" className="max-w-6xl mx-auto px-4 py-14 space-y-6 scroll-mt-20">
          <div className="text-center max-w-2xl mx-auto space-y-2">
            <h2 className="text-2xl sm:text-3xl font-black tracking-tight">
              {niches.length} templates prontos para o seu segmento
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Escolha o nicho da sua empresa no painel e a IA já começa atendendo com o roteiro ideal.
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2.5">
            {niches.map((n) => (
              <span
                key={n.niche}
                className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-bold shadow-sm"
              >
                {n.display_name}
              </span>
            ))}
          </div>
        </section>

        {/* PLANOS & PREÇOS */}
        <section id="planos" className="bg-slate-100 dark:bg-slate-900/60 border-y border-slate-200 dark:border-slate-800 py-16 scroll-mt-20">
          <div className="max-w-6xl mx-auto px-4 space-y-10">
            <div className="text-center max-w-2xl mx-auto space-y-2">
              <p className="text-xs font-extrabold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                Planos mensais sem surpresa
              </p>
              <h2 className="text-2xl sm:text-4xl font-black tracking-tight">
                Escolha a franquia ideal para o seu WhatsApp
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                <strong>Comece grátis por {trialDays} dias sem cartão ({trialMessages} mensagens incluídas).</strong> Depois escolha seu plano: todos incluem áudio, imagem, 14 templates e Mini-Loja, com trava automática e renovação pela <strong>Cakto</strong>.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-stretch">
              {plans.map((plan) => {
                const doubtUrl = buildWaLink(
                  salesPhone,
                  `Olá! Tenho dúvidas sobre o ${plan.name} (${plan.messagesPerMonth.toLocaleString('pt-BR')} msgs/mês por ${formatBrl(plan.priceMonthly)}) do Kairós Atendente.`,
                );
                return (
                  <div
                    key={plan.slug}
                    className={`rounded-3xl p-6 sm:p-7 flex flex-col justify-between bg-white dark:bg-slate-900 border-2 shadow-sm transition ${
                      plan.popular
                        ? 'border-teal-600 shadow-xl shadow-teal-600/10 md:-translate-y-2'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`text-[10px] font-black uppercase px-2.5 py-1 rounded-full ${
                            plan.popular
                              ? 'bg-teal-600 text-white'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {plan.badge}
                        </span>
                        <span className="text-xs font-extrabold text-teal-600 dark:text-teal-400 text-right">
                          {plan.messagesPerMonth.toLocaleString('pt-BR')} msgs/mês
                          {plan.maxImages ? ` • até ${plan.maxImages} fotos` : ''}
                        </span>
                      </div>

                      <div>
                        <h3 className="text-xl font-black">{plan.name}</h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{plan.tagline}</p>
                      </div>

                      <div className="pt-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                        <p className="text-4xl font-black tracking-tight">
                          {formatBrl(plan.priceMonthly)}
                          <span className="text-xs font-bold text-slate-500"> / mês</span>
                        </p>
                      </div>

                      <ul className="space-y-2.5 text-xs text-slate-700 dark:text-slate-300">
                        {plan.features.map((feat) => (
                          <li key={feat} className="flex items-start gap-2">
                            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                            <span>{feat}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="space-y-2.5 pt-6">
                      <button
                        type="button"
                        onClick={() => handlePlanSelect(plan)}
                        className={`w-full py-3 rounded-xl font-extrabold text-sm flex items-center justify-center gap-2 transition ${
                          plan.popular
                            ? 'bg-teal-600 hover:bg-teal-700 text-white shadow-md'
                            : 'bg-slate-900 hover:bg-slate-800 dark:bg-teal-600 dark:hover:bg-teal-700 text-white'
                        }`}
                      >
                        <span>Assinar {plan.name}</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>

                      <a
                        href={doubtUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => trackPixelEvent('Contact', { content_name: `WhatsApp Dúvidas ${plan.name}` })}
                        className="w-full py-2.5 rounded-xl border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 text-xs font-bold flex items-center justify-center gap-1.5 transition"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        <span>Tirar dúvidas sobre este plano</span>
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* CTA DÚVIDAS -> WHATSAPP DA IA */}
        <section className="max-w-5xl mx-auto px-4 py-14">
          <div className="rounded-3xl bg-gradient-to-br from-teal-700 to-emerald-700 text-white p-8 sm:p-12 text-center space-y-5 shadow-xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/15 text-xs font-bold">
              <Bot className="w-4 h-4" />
              <span>Teste agora mesmo com a nossa própria IA</span>
            </div>
            <h2 className="text-2xl sm:text-4xl font-black">
              Ficou com alguma dúvida sobre planos, áudios ou integração?
            </h2>
            <p className="text-sm sm:text-base text-teal-50 max-w-2xl mx-auto">
              Chame agora no nosso WhatsApp oficial — nossa inteligência artificial já te atende na hora por texto, áudio ou imagem e explica tudo!
            </p>
            <div>
              <a
                href={generalDoubtUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => trackPixelEvent('Contact', { content_name: 'WhatsApp Dúvidas CTA' })}
                className="inline-flex items-center gap-2 px-7 py-4 rounded-2xl bg-white text-emerald-800 hover:bg-emerald-50 font-black text-sm shadow-lg transition"
              >
                <MessageCircle className="w-5 h-5" />
                <span>Tirar Dúvidas no WhatsApp Agora</span>
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 py-6 text-center text-xs text-slate-500">
        <p>© {new Date().getFullYear()} Kairós Tecnologia · Kairós Atendente &amp; Mini-Loja no WhatsApp</p>
      </footer>

      {/* Botão flutuante de Dúvidas -> WhatsApp */}
      <a
        href={generalDoubtUrl}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => trackPixelEvent('Contact', { content_name: 'WhatsApp Flutuante' })}
        aria-label="Tirar dúvidas no WhatsApp"
        className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 px-4 py-3 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs shadow-2xl transition hover:scale-105"
      >
        <MessageCircle className="w-5 h-5" />
        <span className="hidden sm:inline">Dúvidas? Fale no WhatsApp</span>
      </a>
    </div>
  );
}
