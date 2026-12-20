'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Bot,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  LayoutDashboard,
  Loader2,
  LogOut,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  Store,
  Trash2,
  Users,
} from 'lucide-react';
import { ThemeToggle } from '@/components/ThemeToggle';
import {
  api,
  formatBrl,
  getToken,
  setToken,
  type AdminOrderRow,
  type AdminOverview,
  type AdminStoreRow,
  type AdminUserRow,
} from '@/lib/api';

type AdminTab = 'overview' | 'stores' | 'users' | 'orders';

const STATUS_BADGE: Record<string, string> = {
  pendente: 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100',
  reservado: 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200',
  pago: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-200',
  entregue: 'bg-teal-100 text-teal-900 dark:bg-teal-900/50 dark:text-teal-200',
  cancelado: 'bg-rose-100 text-rose-900 dark:bg-rose-900/50 dark:text-rose-200',
};

export default function SuperAdminPage() {
  const [authState, setAuthState] = useState<'checking' | 'login' | 'ok'>('checking');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const [tab, setTab] = useState<AdminTab>('overview');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [stores, setStores] = useState<AdminStoreRow[]>([]);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [orders, setOrders] = useState<AdminOrderRow[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [loadingData, setLoadingData] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3000);
  };

  const loadData = useCallback(async () => {
    setLoadingData(true);
    setError(null);
    try {
      const [ov, st, us, od] = await Promise.all([
        api.admin.overview(),
        api.admin.stores(),
        api.admin.users(),
        api.admin.orders(),
      ]);
      setOverview(ov.overview);
      setStores(st.stores);
      setUsers(us.users);
      setOrders(od.orders);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar dados administrativos.');
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    if (!getToken()) {
      setAuthState('login');
      return;
    }
    void api.auth
      .me()
      .then(({ user }) => {
        if (user?.role === 'superadmin') {
          setAuthState('ok');
          void loadData();
        } else {
          setAuthState('login');
        }
      })
      .catch(() => {
        setToken(null);
        setAuthState('login');
      });
  }, [loadData]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoggingIn(true);
    try {
      const res = await api.auth.login(email.trim(), password);
      if (res.user?.role !== 'superadmin') {
        setToken(null);
        setLoginError('Esta conta não tem permissão de Super Admin.');
        return;
      }
      setToken(res.token);
      setAuthState('ok');
      await loadData();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'E-mail ou senha inválidos.');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = () => {
    setToken(null);
    setAuthState('login');
    setPassword('');
  };

  const handleToggleStoreAi = async (store: AdminStoreRow) => {
    const next = !store.ai_enabled;
    await api.admin.toggleStoreAi(store.id, next);
    setStores((prev) => prev.map((s) => (s.id === store.id ? { ...s, ai_enabled: next } : s)));
    notify(next ? `IA ativada para ${store.name}` : `IA pausada para ${store.name}`);
  };

  const handleUpdatePlan = async (
    store: AdminStoreRow,
    planSlug: 'trial' | 'basico' | 'pro' | 'escala' | 'ilimitado',
    resetCycle = false,
  ) => {
    try {
      const res = await api.admin.updateStorePlan(store.id, { planSlug, resetCycle });
      setStores((prev) => prev.map((s) => (s.id === store.id ? { ...s, ...res.store } : s)));
      notify(resetCycle ? `Ciclo zerado para ${store.name}` : `Plano de ${store.name} atualizado para ${planSlug}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar plano da loja.');
    }
  };

  const handleDeleteStore = async (store: AdminStoreRow) => {
    if (!window.confirm(`Excluir permanentemente a loja "${store.name}" e todos os seus dados?`)) return;
    try {
      await api.admin.deleteStore(store.id);
      setStores((prev) => prev.filter((s) => s.id !== store.id));
      notify('Loja removida.');
      void loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível excluir a loja.');
    }
  };

  const handleToggleUser = async (user: AdminUserRow) => {
    const next = !user.active;
    try {
      await api.admin.setUserStatus(user.id, next);
      setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, active: next } : u)));
      notify(next ? 'Usuário ativado.' : 'Usuário bloqueado.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível atualizar usuário.');
    }
  };

  if (authState === 'checking') {
    return (
      <div className="min-h-screen flex items-center justify-center gap-2 text-slate-600 dark:text-slate-300">
        <Loader2 className="w-5 h-5 animate-spin text-teal-600" />
        <span className="text-sm font-medium">Verificando sessão Super Admin...</span>
      </div>
    );
  }

  if (authState === 'login') {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-4 bg-slate-100 dark:bg-slate-950">
        <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-7 shadow-xl space-y-5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <img src="/mascot-avatar.png" alt="Kairós Atendente" className="w-10 h-10 rounded-xl shadow-sm shrink-0 object-cover ring-1 ring-emerald-500/30" />
              <div>
                <h1 className="text-lg font-black leading-tight">Portal Exclusivo Super Admin</h1>
                <p className="text-xs text-slate-500 dark:text-slate-400">Kairós Atendente / Vendedor</p>
              </div>
            </div>
            <ThemeToggle />
          </div>

          {loginError && (
            <div className="rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
              {loginError}
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-3.5">
            <div>
              <label className="block text-xs font-bold mb-1">E-mail do Super Admin</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="seuemail@gmail.com"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1">Senha</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>
            <button
              type="submit"
              disabled={loggingIn}
              className="w-full py-3 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-teal-600 dark:hover:bg-teal-700 disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2 transition"
            >
              {loggingIn && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Entrar no Super Admin</span>
            </button>
          </form>

          <div className="text-center pt-2 border-t border-slate-100 dark:border-slate-800">
            <Link href="/" className="text-xs font-semibold text-slate-500 hover:text-teal-600">
              ← Voltar ao site público
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const filteredUsers = users.filter((u) => {
    if (!userSearch.trim()) return true;
    const q = userSearch.toLowerCase();
    return (
      u.name.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      u.store_name.toLowerCase().includes(q)
    );
  });

  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-20 bg-slate-900 text-white border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <img src="/mascot-avatar.png" alt="Kairós Atendente" className="w-8 h-8 rounded-lg shrink-0 object-cover ring-1 ring-emerald-500/30" />
            <div>
              <p className="font-black text-sm leading-tight">Super Admin · Kairós Atendente</p>
              <p className="text-[11px] text-slate-400">Visão global de todas as lojas, usuários e pedidos</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/painel"
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold"
            >
              <Store className="w-3.5 h-3.5" />
              <span>Abrir Painel Loja</span>
            </Link>
            <button
              type="button"
              onClick={() => void loadData()}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200"
              title="Atualizar dados"
            >
              <RefreshCw className={`w-4 h-4 ${loadingData ? 'animate-spin' : ''}`} />
            </button>
            <ThemeToggle />
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-rose-700 text-xs font-bold"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sair</span>
            </button>
          </div>
        </div>

        <div className="max-w-7xl mx-auto px-4 flex gap-1 overflow-x-auto">
          {[
            { id: 'overview' as AdminTab, label: 'Visão Geral', icon: LayoutDashboard },
            { id: 'stores' as AdminTab, label: `Lojas (${stores.length})`, icon: Store },
            { id: 'users' as AdminTab, label: `Usuários (${users.length})`, icon: Users },
            { id: 'orders' as AdminTab, label: `Pedidos (${orders.length})`, icon: ClipboardList },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`flex items-center gap-1.5 px-3.5 py-2.5 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition ${
                tab === id
                  ? 'border-amber-400 text-amber-300'
                  : 'border-transparent text-slate-400 hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-6 space-y-5">
        {error && (
          <div className="rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 px-4 py-3 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        {tab === 'overview' && overview && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <button
              type="button"
              onClick={() => setTab('stores')}
              className="text-left p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-teal-500 transition shadow-sm"
            >
              <p className="text-xs font-semibold text-slate-500">Lojas Cadastradas</p>
              <p className="text-3xl font-black mt-1">{overview.storesTotal}</p>
              <p className="text-[11px] text-teal-600 font-bold mt-1">Ver lojas →</p>
            </button>
            <button
              type="button"
              onClick={() => setTab('users')}
              className="text-left p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-teal-500 transition shadow-sm"
            >
              <p className="text-xs font-semibold text-slate-500">Usuários Totais</p>
              <p className="text-3xl font-black mt-1">{overview.usersTotal}</p>
              <p className="text-[11px] text-teal-600 font-bold mt-1">Ver usuários →</p>
            </button>
            <button
              type="button"
              onClick={() => setTab('orders')}
              className="text-left p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-teal-500 transition shadow-sm"
            >
              <p className="text-xs font-semibold text-slate-500">Pedidos (Pagos / Total)</p>
              <p className="text-3xl font-black mt-1">
                {overview.ordersPaid} <span className="text-base text-slate-400">/ {overview.ordersTotal}</span>
              </p>
              <p className="text-[11px] text-emerald-600 font-bold mt-1">
                Receita paga: {formatBrl(overview.revenuePaid)}
              </p>
            </button>
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
              <p className="text-xs font-semibold text-slate-500">Produtos & Conversas</p>
              <p className="text-3xl font-black mt-1">{overview.productsActive}</p>
              <p className="text-[11px] text-slate-500 mt-1">
                {overview.conversationsTotal} conversas ({overview.aiPausedCount} com IA pausada)
              </p>
            </div>
          </div>
        )}

        {tab === 'stores' && (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-x-auto shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-xs uppercase text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">Loja</th>
                  <th className="px-4 py-3">Nicho</th>
                  <th className="px-4 py-3">Plano / Limite</th>
                  <th className="px-4 py-3">Dono / WhatsApp</th>
                  <th className="px-4 py-3">Itens / Pedidos</th>
                  <th className="px-4 py-3">IA</th>
                  <th className="px-4 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {stores.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3">
                      <p className="font-bold">{s.name}</p>
                      <p className="text-xs text-slate-500">/{s.slug}</p>
                    </td>
                    <td className="px-4 py-3 text-xs uppercase font-semibold">{s.niche}</td>
                    <td className="px-4 py-3 text-xs space-y-1">
                      <select
                        value={s.is_unlimited ? 'ilimitado' : (s.plan_slug || 'trial')}
                        onChange={(e) =>
                          void handleUpdatePlan(
                            s,
                            e.target.value as 'trial' | 'basico' | 'pro' | 'escala' | 'ilimitado',
                          )
                        }
                        className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] font-bold"
                      >
                        <option value="ilimitado">Ilimitado (Master)</option>
                        <option value="trial">Trial (30 msgs)</option>
                        <option value="basico">Básico (1.000 msgs)</option>
                        <option value="pro">Pro (1.600 msgs)</option>
                        <option value="escala">Escala (3.000 msgs)</option>
                      </select>
                      <div className="flex items-center gap-2 text-[11px] text-slate-500">
                        <span>
                          {s.is_unlimited
                            ? `${s.messages_used_cycle ?? 0} msgs (∞)`
                            : `${s.messages_used_cycle ?? 0}/${s.monthly_message_limit ?? 0} msgs`}
                        </span>
                        {!s.is_unlimited && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleUpdatePlan(
                                s,
                                (s.plan_slug || 'trial') as 'trial' | 'basico' | 'pro' | 'escala' | 'ilimitado',
                                true,
                              )
                            }
                            className="text-teal-600 font-bold hover:underline"
                          >
                            Zerar
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <p>{s.owner_email || '—'}</p>
                      <p className="text-slate-500">{s.owner_phone}</p>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {s.products_count} prod • {s.orders_count} ped
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => void handleToggleStoreAi(s)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold ${
                          s.ai_enabled
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200'
                            : 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200'
                        }`}
                      >
                        {s.ai_enabled ? <PlayCircle className="w-3.5 h-3.5" /> : <PauseCircle className="w-3.5 h-3.5" />}
                        <span>{s.ai_enabled ? 'Ativa' : 'Pausada'}</span>
                      </button>
                    </td>
                    <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                      <Link
                        href={`/${s.slug}`}
                        target="_blank"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <span>Vitrine</span>
                        <ExternalLink className="w-3 h-3" />
                      </Link>
                      {s.slug !== 'kairos-demo' && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteStore(s)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 text-xs font-bold hover:bg-rose-50 dark:hover:bg-rose-950/50"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'users' && (
          <div className="space-y-3">
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Buscar por nome, e-mail ou loja..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-x-auto shadow-sm">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-xs uppercase text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">Usuário</th>
                    <th className="px-4 py-3">Loja</th>
                    <th className="px-4 py-3">Perfil</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredUsers.map((u) => (
                    <tr key={u.id}>
                      <td className="px-4 py-3">
                        <p className="font-bold">{u.name}</p>
                        <p className="text-xs text-slate-500">{u.email}</p>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <p className="font-semibold">{u.store_name}</p>
                        <p className="text-slate-500">/{u.store_slug}</p>
                      </td>
                      <td className="px-4 py-3 text-xs uppercase font-bold">{u.role}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`text-[11px] px-2 py-0.5 rounded-full font-bold ${
                            u.active
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200'
                              : 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200'
                          }`}
                        >
                          {u.active ? 'Ativo' : 'Bloqueado'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {u.role === 'superadmin' ? (
                          <span className="text-xs text-slate-400 font-semibold">Super Admin</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleToggleUser(u)}
                            className={`px-3 py-1 rounded-lg text-xs font-bold border ${
                              u.active
                                ? 'border-rose-200 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300'
                                : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300'
                            }`}
                          >
                            {u.active ? 'Bloquear' : 'Ativar'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'orders' && (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-x-auto shadow-sm">
            {orders.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">Nenhum pedido registrado ainda.</div>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-xs uppercase text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">Pedido / Loja</th>
                    <th className="px-4 py-3">Cliente</th>
                    <th className="px-4 py-3">Entrega</th>
                    <th className="px-4 py-3">Total</th>
                    <th className="px-4 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {orders.map((o) => (
                    <tr key={o.id}>
                      <td className="px-4 py-3 text-xs">
                        <p className="font-bold">#{o.id.slice(0, 8)}</p>
                        <p className="text-slate-500">{o.store_name}</p>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <p className="font-semibold">{o.customer_name || o.customer_phone}</p>
                        <p className="text-slate-500">{o.customer_phone}</p>
                      </td>
                      <td className="px-4 py-3 text-xs capitalize">{o.delivery_type}</td>
                      <td className="px-4 py-3 text-sm font-black text-teal-600 dark:text-teal-400">
                        {formatBrl(o.total)}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`text-[11px] px-2.5 py-0.5 rounded-full font-bold capitalize ${STATUS_BADGE[o.status] || ''}`}>
                          {o.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </main>

      {toast && (
        <div className="fixed bottom-4 right-4 z-50 flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold shadow-xl">
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
