'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  Bot,
  Loader2,
  QrCode,
  ShieldCheck,
  ShoppingBag,
  Store,
} from 'lucide-react';
import { ThemeToggle } from '@/components/ThemeToggle';
import { api, getToken, setToken, type NicheTemplate } from '@/lib/api';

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

function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export default function HomePage() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [niches, setNiches] = useState<NicheTemplate[]>(FALLBACK_NICHES);

  // Login state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Register extra state
  const [ownerName, setOwnerName] = useState('');
  const [storeName, setStoreName] = useState('');
  const [slug, setSlug] = useState('');
  const [niche, setNiche] = useState('calcados');
  const [ownerPhone, setOwnerPhone] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (getToken()) {
      router.replace('/painel');
      return;
    }
    void api
      .niches()
      .then((res) => {
        if (Array.isArray(res.niches) && res.niches.length > 0) {
          setNiches(res.niches);
        }
      })
      .catch(() => {
        // Fallback local já carregado
      });
  }, [router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await api.auth.login(email.trim(), password);
        setToken(res.token);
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
      }
      router.push('/painel');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao autenticar. Tente novamente.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 backdrop-blur">
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-600 text-white flex items-center justify-center shadow-sm">
              <Store className="w-5 h-5" />
            </div>
            <div>
              <p className="font-extrabold text-sm sm:text-base leading-tight">
                Kairós <span className="text-teal-600 dark:text-teal-400">Vendedor</span>
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-none">
                Mini-Loja PWA & IA no WhatsApp
              </p>
            </div>
          </div>
          <ThemeToggle />
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-8 sm:py-12 grid grid-cols-1 lg:grid-cols-2 gap-8 items-center">
        {/* Hero Pitch */}
        <section className="space-y-6">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-teal-50 dark:bg-teal-950/70 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 text-xs font-bold">
            <Bot className="w-3.5 h-3.5" />
            <span>12 nichos prontos • Vendas 24h no WhatsApp</span>
          </div>

          <h1 className="text-3xl sm:text-5xl font-black tracking-tight leading-tight">
            Venda automaticamente pelo seu <span className="text-teal-600 dark:text-teal-400">WhatsApp</span> com Mini-Loja própria.
          </h1>

          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
            Ideal para lojas de calçados, adegas, perfumarias, pet shops e varejo local. A IA consulta seu estoque real, reserva o pedido por 15 minutos, gera Pix dinâmico e avisa você na hora.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <QrCode className="w-5 h-5 text-teal-600 dark:text-teal-400" />
              <p className="font-bold text-xs">QR Code em 1 clique</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Conecte via WAHA ou Evolution API.</p>
            </div>
            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <ShoppingBag className="w-5 h-5 text-amber-500" />
              <p className="font-bold text-xs">Mini-Loja /[slug]</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Catálogo leve com filtro de variação.</p>
            </div>
            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <ShieldCheck className="w-5 h-5 text-emerald-500" />
              <p className="font-bold text-xs">Estoque travado 15 min</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Sem vender o mesmo item duas vezes.</p>
            </div>
          </div>
        </section>

        {/* Auth Card */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-7 shadow-xl">
          <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 mb-5">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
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
              Criar Minha Loja
            </button>
          </div>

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
                    <label className="block text-xs font-bold mb-1">Nome da loja</label>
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
                    <label className="block text-xs font-bold mb-1">Nicho da loja</label>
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

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white font-bold text-sm shadow-md flex items-center justify-center gap-2 transition"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              <span>{mode === 'login' ? 'Entrar no Painel' : 'Criar Minha Loja Grátis'}</span>
              {!loading && <ArrowRight className="w-4 h-4" />}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
