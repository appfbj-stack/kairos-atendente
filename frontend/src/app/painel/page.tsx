'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Bot,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  ExternalLink,
  ImagePlus,
  Link2,
  Loader2,
  LogOut,
  Package,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  QrCode,
  RefreshCw,
  Save,
  Star,
  Store as StoreIcon,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { ThemeToggle } from '@/components/ThemeToggle';
import {
  api,
  formatBrl,
  getToken,
  setToken,
  type Conversation,
  type DeliveryFeeConfig,
  type NicheTemplate,
  type Order,
  type PlanCatalogItem,
  type Product,
  type ProductVariation,
  type Store,
  type StoreUsageResponse,
} from '@/lib/api';
import { trackPixelEvent } from '@/lib/pixel';

type Tab = 'loja' | 'whatsapp' | 'produtos' | 'pedidos';

const STATUS_BADGE: Record<Order['status'], string> = {
  pendente: 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100',
  reservado: 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200',
  pago: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-200',
  entregue: 'bg-teal-100 text-teal-900 dark:bg-teal-900/50 dark:text-teal-200',
  cancelado: 'bg-rose-100 text-rose-900 dark:bg-rose-900/50 dark:text-rose-200',
};

const MAX_DIM = 900;

async function fileToCompressedDataUrl(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Formato não suportado. Envie uma imagem JPG, PNG ou WebP.');
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('Imagem muito grande. Escolha um arquivo de até 10 MB.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Falha ao ler a imagem selecionada.'));
    reader.readAsDataURL(file);
  });

  // Mantém PNG/WebP pequenos sem reencodar para preservar transparência (ex.: logos).
  if ((file.type === 'image/png' || file.type === 'image/webp') && file.size <= 900 * 1024) {
    return rawDataUrl;
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Não foi possível abrir a imagem selecionada.'));
    el.src = rawDataUrl;
  });

  const scale = Math.min(1, MAX_DIM / Math.max(img.width || 1, img.height || 1));
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));

  if (scale === 1 && file.size <= 1.2 * 1024 * 1024 && file.type === 'image/png') {
    return rawDataUrl;
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return rawDataUrl;

  if (file.type === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(img, 0, 0, width, height);

  if (file.type === 'image/png' && file.size <= 1.8 * 1024 * 1024) {
    const pngUrl = canvas.toDataURL('image/png');
    if (pngUrl.length < 2.2 * 1024 * 1024) return pngUrl;
  }
  return canvas.toDataURL('image/jpeg', 0.78);
}

function parseDecimalPrice(raw: string): number {
  const cleaned = raw.trim().replace(/[^\d.,]/g, '');
  if (!cleaned) return 0;
  // Suporta "47,00", "47.00" e "1.234,56"
  if (cleaned.includes(',') && cleaned.includes('.')) {
    return Number(cleaned.replace(/\./g, '').replace(',', '.')) || 0;
  }
  return Number(cleaned.replace(',', '.')) || 0;
}

function formatPriceInput(value: number | string): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return '';
  return num.toFixed(2).replace('.', ',');
}

export default function PainelPage() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('loja');
  const [booting, setBooting] = useState(true);
  const [store, setStore] = useState<Store | null>(null);
  const [niches, setNiches] = useState<NicheTemplate[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [usage, setUsage] = useState<StoreUsageResponse | null>(null);
  const [plans, setPlans] = useState<PlanCatalogItem[]>([]);
  const [salesPhone, setSalesPhone] = useState('5515991522240');
  const [loadingUsage, setLoadingUsage] = useState(false);
  const [dismissedBlockModal, setDismissedBlockModal] = useState(false);
  const [fbRating, setFbRating] = useState(5);
  const [fbComment, setFbComment] = useState('');
  const [fbSending, setFbSending] = useState(false);
  const [fbSent, setFbSent] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  // Store form state
  const [storeForm, setStoreForm] = useState({
    name: '',
    niche: 'geral',
    logoUrl: '',
    primaryColor: '#0d9488',
    address: '',
    businessHours: '',
    instagramUrl: '',
    ownerPhone: '',
    aiEnabled: true,
    whatsappProvider: 'waha' as 'waha' | 'evogo',
    pixProvider: 'mock' as 'mock' | 'mercadopago' | 'asaas',
    pixApiKey: '',
    feeType: 'fixed' as 'fixed' | 'neighborhood',
    feeAmount: '10',
    feeJson: '{"Campolim": 8, "Centro": 6}',
    feeDefault: '15',
    agentInstructions: '',
    welcomeMessage: '',
  });
  const [savingStore, setSavingStore] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const logoFileRef = useRef<HTMLInputElement | null>(null);

  // WhatsApp QR state
  const [waStatus, setWaStatus] = useState<{
    connected: boolean;
    status: string;
    phone: string | null;
    instance: string;
    provider: string;
  } | null>(null);
  const [qrData, setQrData] = useState<{ qrBase64: string | null; qrText: string | null } | null>(null);
  const [loadingQr, setLoadingQr] = useState(false);

  // Webhook da loja (segredo por loja, enviado no header x-webhook-secret)
  const [webhookInfo, setWebhookInfo] = useState<{
    webhookUrl: string;
    secret: string | null;
    header: string;
    configured: boolean;
  } | null>(null);
  const [rotatingWebhook, setRotatingWebhook] = useState(false);

  // Product editor state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [uploadingProdImg, setUploadingProdImg] = useState(false);
  const [brokenImgUrls, setBrokenImgUrls] = useState<Record<string, boolean>>({});
  const prodFormRef = useRef<HTMLFormElement | null>(null);
  const prodNameInputRef = useRef<HTMLInputElement | null>(null);
  const prodFileRef = useRef<HTMLInputElement | null>(null);
  const [prodForm, setProdForm] = useState<{
    name: string;
    description: string;
    price: string;
    imageUrl: string;
    productUrl: string;
    active: boolean;
    variations: ProductVariation[];
  }>({
    name: '',
    description: '',
    price: '',
    imageUrl: '',
    productUrl: '',
    active: true,
    variations: [{ label: 'Único', stock: 5 }],
  });
  const [savingProd, setSavingProd] = useState(false);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3000);
  };

  const hydrateStoreForm = (s: Store) => {
    const df = (s.delivery_fee ?? { type: 'fixed', amount: 0 }) as DeliveryFeeConfig;
    setStoreForm({
      name: s.name || '',
      niche: s.niche || 'geral',
      logoUrl: s.logo_url || '',
      primaryColor: s.primary_color || '#0d9488',
      address: s.address || '',
      businessHours: s.business_hours || '',
      instagramUrl: s.instagram_url || '',
      ownerPhone: s.owner_phone || '',
      aiEnabled: Boolean(s.ai_enabled),
      whatsappProvider: s.whatsapp_provider === 'evogo' ? 'evogo' : 'waha',
      pixProvider: s.pix_provider || 'mock',
      pixApiKey: '',
      feeType: df.type === 'neighborhood' ? 'neighborhood' : 'fixed',
      feeAmount: String(df.amount ?? 0),
      feeJson: JSON.stringify(df.fees ?? { Campolim: 8, Centro: 6 }, null, 2),
      feeDefault: String(df.default_amount ?? 15),
      agentInstructions: s.agent_instructions || '',
      welcomeMessage: s.welcome_message || '',
    });
  };

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [nichesRes, storeRes, prodsRes, ordsRes, convsRes, usageRes, plansRes] = await Promise.all([
        api.niches().catch(() => ({ niches: [] })),
        api.store.get(),
        api.products.list(),
        api.orders.list(),
        api.conversations.list(),
        api.store.usage().catch(() => null),
        api.plans().catch(() => null),
      ]);
      setNiches(nichesRes.niches);
      setStore(storeRes.store);
      hydrateStoreForm(storeRes.store);
      setProducts(prodsRes.products);
      setOrders(ordsRes.orders);
      setConversations(convsRes.conversations);
      if (usageRes) {
        setUsage(usageRes);
        if (usageRes.plan?.hasFeedback) setFbSent(true);
      }
      if (plansRes) {
        setPlans(plansRes.plans);
        if (plansRes.salesWhatsappPhone) setSalesPhone(plansRes.salesWhatsappPhone);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao carregar painel.';
      if (msg.toLowerCase().includes('token') || msg.toLowerCase().includes('sessão')) {
        setToken(null);
        router.replace('/');
        return;
      }
      setError(msg);
    } finally {
      setBooting(false);
    }
  }, [router]);

  useEffect(() => {
    if (!getToken()) {
      router.replace('/');
      return;
    }
    void loadAll();
  }, [loadAll, router]);

  const checkWaStatus = useCallback(async () => {
    try {
      const res = await api.store.whatsappStatus();
      setWaStatus(res);
      if (res.connected) setQrData(null);
    } catch {
      // Gateway pode estar offline no ambiente local
    }
  }, []);

  useEffect(() => {
    if (tab !== 'whatsapp') return;
    void checkWaStatus();
    const timer = setInterval(() => void checkWaStatus(), 5000);
    return () => clearInterval(timer);
  }, [tab, checkWaStatus]);

  const refreshUsage = useCallback(async () => {
    setLoadingUsage(true);
    try {
      const res = await api.store.usage();
      setUsage(res);
      if (res.plan?.hasFeedback) setFbSent(true);
    } catch {
      // Silencioso
    } finally {
      setLoadingUsage(false);
    }
  }, []);

  const handleSendFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    setFbSending(true);
    try {
      await api.store.sendFeedback({
        rating: fbRating,
        comment: fbComment.trim() || null,
        context: usage?.plan?.blockReason || 'trial_expired',
      });
      setFbSent(true);
      notify('Obrigado pelo seu feedback!');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível enviar o feedback.');
    } finally {
      setFbSending(false);
    }
  };

  useEffect(() => {
    if (tab !== 'pedidos') return;
    const timer = setInterval(() => {
      void Promise.all([
        api.orders.list(),
        api.conversations.list(),
        api.store.usage().catch(() => null),
      ])
        .then(([o, c, u]) => {
          setOrders(o.orders);
          setConversations(c.conversations);
          if (u) setUsage(u);
        })
        .catch(() => undefined);
    }, 8000);
    return () => clearInterval(timer);
  }, [tab]);

  const handleSaveStore = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingStore(true);
    setError(null);
    try {
      let deliveryFee: DeliveryFeeConfig;
      if (storeForm.feeType === 'neighborhood') {
        const parsedFees = JSON.parse(storeForm.feeJson || '{}') as Record<string, number>;
        deliveryFee = {
          type: 'neighborhood',
          fees: parsedFees,
          default_amount: Number(storeForm.feeDefault) || 0,
        };
      } else {
        deliveryFee = {
          type: 'fixed',
          amount: Number(storeForm.feeAmount) || 0,
        };
      }

      const payload: Record<string, unknown> = {
        name: storeForm.name.trim(),
        niche: storeForm.niche,
        logoUrl: storeForm.logoUrl.trim() || null,
        primaryColor: storeForm.primaryColor,
        address: storeForm.address.trim() || null,
        businessHours: storeForm.businessHours.trim() || null,
        instagramUrl: storeForm.instagramUrl.trim() || null,
        ownerPhone: storeForm.ownerPhone.trim(),
        aiEnabled: storeForm.aiEnabled,
        whatsappProvider: storeForm.whatsappProvider,
        pixProvider: storeForm.pixProvider,
        deliveryFee,
        agentInstructions: storeForm.agentInstructions.trim(),
        welcomeMessage: storeForm.welcomeMessage.trim(),
      };
      if (storeForm.pixApiKey.trim()) {
        payload.pixApiKey = storeForm.pixApiKey.trim();
      }

      const res = await api.store.update(payload);
      setStore(res.store);
      hydrateStoreForm(res.store);
      notify('Configurações da loja salvas!');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar loja.');
    } finally {
      setSavingStore(false);
    }
  };

  const handleGenerateQr = async () => {
    setLoadingQr(true);
    setError(null);
    try {
      const res = await api.store.generateQr();
      setWaStatus({
        connected: res.connected,
        status: res.status,
        phone: null,
        instance: res.instance,
        provider: res.provider,
      });
      setQrData(res.connected ? null : { qrBase64: res.qrBase64, qrText: res.qrText });
      if (res.connected) {
        notify('WhatsApp já está conectado!');
      } else if (res.error) {
        setError(res.error);
      } else if (!res.qrBase64 && !res.qrText) {
        setError('A sessão está iniciando. Clique em Gerar QR Code novamente em alguns segundos.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao conectar no gateway WhatsApp.');
    } finally {
      setLoadingQr(false);
    }
  };

  const loadWebhookInfo = useCallback(async () => {
    try {
      const res = await api.store.webhook();
      setWebhookInfo({
        webhookUrl: res.webhookUrl,
        secret: res.secret,
        header: res.header,
        configured: res.configured,
      });
    } catch {
      // Sem segredo configurado ainda — a tela segue funcionando.
    }
  }, []);

  const handleRotateWebhook = async () => {
    setRotatingWebhook(true);
    setError(null);
    try {
      const res = await api.store.rotateWebhookSecret();
      setWebhookInfo({
        webhookUrl: res.webhookUrl,
        secret: res.secret,
        header: res.header,
        configured: true,
      });
      notify(
        res.appliedToGateway
          ? 'Segredo do webhook gerado e aplicado no gateway.'
          : 'Segredo do webhook gerado. O gateway ainda precisa ser atualizado.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao gerar novo segredo de webhook.');
    } finally {
      setRotatingWebhook(false);
    }
  };

  const resetProdForm = () => {
    setEditingId(null);
    setProdForm({
      name: '',
      description: '',
      price: '',
      imageUrl: '',
      productUrl: '',
      active: true,
      variations: [{ label: 'Único', stock: 5 }],
    });
  };

  const handleUploadLogo = async (file: File | undefined) => {
    if (!file) return;
    setUploadingLogo(true);
    setError(null);
    try {
      const dataUrl = await fileToCompressedDataUrl(file);
      const res = await api.uploads.image(dataUrl);
      setStoreForm((f) => ({ ...f, logoUrl: res.url }));
      setBrokenImgUrls((prev) => ({ ...prev, [res.url]: false }));
      void refreshUsage();
      notify('Logo enviada! Clique em "Salvar Configurações" para confirmar.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar logo.');
    } finally {
      setUploadingLogo(false);
      if (logoFileRef.current) logoFileRef.current.value = '';
    }
  };

  const handleUploadProdImage = async (file: File | undefined) => {
    if (!file) return;
    setUploadingProdImg(true);
    setError(null);
    try {
      const dataUrl = await fileToCompressedDataUrl(file);
      const res = await api.uploads.image(dataUrl);
      setProdForm((f) => ({ ...f, imageUrl: res.url }));
      setBrokenImgUrls((prev) => ({ ...prev, [res.url]: false }));
      void refreshUsage();
      notify('Foto enviada! Clique em salvar/atualizar o produto.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar foto do produto.');
    } finally {
      setUploadingProdImg(false);
      if (prodFileRef.current) prodFileRef.current.value = '';
    }
  };

  const handleStartEditProduct = (p: Product) => {
    setEditingId(p.id);
    setProdForm({
      name: p.name,
      description: p.description || '',
      price: formatPriceInput(p.price),
      imageUrl: p.image_url || '',
      productUrl: p.product_url || '',
      active: p.active,
      variations: p.variations?.length ? p.variations : [{ label: 'Único', stock: 0 }],
    });
    setError(null);
    setTimeout(() => {
      prodFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      prodNameInputRef.current?.focus();
    }, 60);
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProd(true);
    setError(null);
    try {
      const trimmedImg = prodForm.imageUrl.trim() || null;
      const trimmedLink = prodForm.productUrl.trim() || null;
      const payload = {
        name: prodForm.name.trim(),
        description: prodForm.description.trim() || null,
        price: parseDecimalPrice(prodForm.price),
        imageUrl: trimmedImg,
        productUrl: trimmedLink,
        active: prodForm.active,
        variations: prodForm.variations
          .filter((v) => v.label.trim().length > 0)
          .map((v) => ({ label: v.label.trim(), stock: Math.max(0, Number(v.stock) || 0) })),
      };
      if (editingId) {
        await api.products.update(editingId, payload);
        notify('Produto atualizado com sucesso!');
      } else {
        await api.products.create(payload);
        notify('Produto cadastrado!');
      }
      if (trimmedImg) {
        setBrokenImgUrls((prev) => ({ ...prev, [trimmedImg]: false }));
      }
      resetProdForm();
      const res = await api.products.list();
      setProducts(res.products);
      void refreshUsage();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar produto.');
    } finally {
      setSavingProd(false);
    }
  };

  const handleDeleteProduct = async (id: string) => {
    if (!window.confirm('Deseja excluir este produto?')) return;
    await api.products.remove(id);
    setProducts((prev) => prev.filter((p) => p.id !== id));
    if (editingId === id) resetProdForm();
    void refreshUsage();
    notify('Produto removido.');
  };

  const handleUpdateOrderStatus = async (id: string, status: Order['status']) => {
    await api.orders.updateStatus(id, status);
    setOrders((prev) => prev.map((o) => (o.id === id ? { ...o, status } : o)));
    notify(`Pedido marcado como ${status}.`);
  };

  const handleToggleAi = async (conv: Conversation) => {
    const nextPaused = !conv.ai_paused;
    await api.conversations.toggleAi(
      conv.id,
      nextPaused,
      nextPaused ? 'Pausada manualmente pelo lojista' : undefined,
    );
    setConversations((prev) =>
      prev.map((c) => (c.id === conv.id ? { ...c, ai_paused: nextPaused } : c)),
    );
    notify(nextPaused ? 'IA pausada nesta conversa.' : 'IA retomada nesta conversa.');
  };

  const handleCopyCatalog = () => {
    if (!store) return;
    const url = `${window.location.origin}/${store.slug}`;
    void navigator.clipboard.writeText(url);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center gap-2 text-slate-600 dark:text-slate-300">
        <Loader2 className="w-5 h-5 animate-spin text-teal-600" />
        <span className="text-sm font-medium">Carregando painel da loja...</span>
      </div>
    );
  }

  const activeNiche = niches.find((n) => n.niche === storeForm.niche);

  const usdRate = usage?.usdToBrl || 5.8;
  const fmtUsd = (v: number) => `US$ ${v.toFixed(v < 0.01 && v > 0 ? 5 : 4)}`;
  const fmtBrlEst = (usd: number) =>
    (usd * usdRate).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL',
      minimumFractionDigits: usd * usdRate < 0.01 && usd > 0 ? 4 : 2,
      maximumFractionDigits: usd * usdRate < 0.01 && usd > 0 ? 4 : 2,
    });

  const renderUsagePanel = () => {
    const isMaster = Boolean(usage?.isMaster);
    const planState = usage?.plan;
    const isUnlimited = planState ? planState.isUnlimited : isMaster;
    const usedCycle = planState?.messagesUsed ?? 0;
    const limitCycle = planState?.messageLimit ?? null;
    const remainingCycle =
      planState?.remainingMessages ?? (limitCycle !== null ? Math.max(0, limitCycle - usedCycle) : null);
    const pctUsed =
      !isUnlimited && limitCycle && limitCycle > 0
        ? Math.min(100, Math.round((usedCycle / limitCycle) * 100))
        : 0;
    const isLimitReached = !isUnlimited && limitCycle !== null && usedCycle >= limitCycle;

    const msgStats = usage?.messages ?? {
      today: usage?.today?.calls ?? 0,
      last30Days: usage?.month?.calls ?? 0,
      allTime: usage?.allTime?.calls ?? 0,
      conversationsTotal: conversations.length,
    };

    const imagesUsed = usage?.storage?.imagesUsed ?? 0;
    const imageLimit = usage?.storage?.imageLimit ?? null;
    const imgPct =
      imageLimit !== null && imageLimit > 0
        ? Math.min(100, Math.round((imagesUsed / imageLimit) * 100))
        : 0;

    const recentMessages = usage?.recentMessages ?? [];

    const todayTok = usage?.today ?? {
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costUsd: 0,
    };
    const monthTok = usage?.month ?? {
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costUsd: 0,
    };
    const allTimeTok = usage?.allTime ?? {
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costUsd: 0,
    };
    const avgTokens = allTimeTok.calls > 0 ? Math.round(allTimeTok.totalTokens / allTimeTok.calls) : 0;
    const estCost1kUsd = allTimeTok.calls > 0 ? (allTimeTok.costUsd / allTimeTok.calls) * 1000 : 0.00018 * 1000;

    return (
      <div className="space-y-4">
        {/* Seção A: Consumo de Mensagens & Plano (visível para Clientes e Master) */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4 shadow-sm text-left">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Bot className="w-4 h-4 text-teal-600 dark:text-teal-400" />
              <h3 className="font-extrabold text-sm sm:text-base">Consumo de Mensagens &amp; Plano</h3>
              {isUnlimited ? (
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200 text-[10px] font-bold">
                  Ilimitado (Conta Master)
                </span>
              ) : (
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    isLimitReached
                      ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200'
                      : 'bg-teal-100 text-teal-800 dark:bg-teal-900/50 dark:text-teal-200'
                  }`}
                >
                  Plano {planState?.slug || 'trial'} • {usedCycle.toLocaleString('pt-BR')} / {(limitCycle ?? 0).toLocaleString('pt-BR')} msgs
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => void refreshUsage()}
              disabled={loadingUsage}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingUsage ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>
          </div>

          {!isUnlimited && limitCycle !== null && (
            <div className="space-y-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
                <span>Franquia de mensagens do ciclo</span>
                <span
                  className={
                    isLimitReached
                      ? 'text-rose-600'
                      : pctUsed >= 80
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-teal-700 dark:text-teal-400'
                  }
                >
                  {pctUsed}% usado ({(remainingCycle ?? 0).toLocaleString('pt-BR')} restantes)
                </span>
              </div>
              <div className="w-full h-3 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    isLimitReached ? 'bg-rose-600' : pctUsed >= 80 ? 'bg-amber-500' : 'bg-teal-600'
                  }`}
                  style={{ width: `${pctUsed}%` }}
                />
              </div>
              {isLimitReached ? (
                <p className="text-xs font-bold text-rose-700 dark:text-rose-300">
                  ⚠️ Seu limite de mensagens foi atingido e a IA foi pausada automaticamente. Escolha um plano abaixo para liberar na hora via Cakto!
                </p>
              ) : pctUsed >= 80 ? (
                <p className="text-xs font-bold text-amber-700 dark:text-amber-300">
                  Atenção: você já usou {pctUsed}% das suas mensagens neste ciclo. Faça upgrade antes de atingir 100% para não pausar seu atendimento.
                </p>
              ) : null}
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-0.5">
              <p className="text-[11px] font-bold text-slate-500">Hoje</p>
              <p className="text-lg font-black text-slate-900 dark:text-white">
                {msgStats.today.toLocaleString('pt-BR')}{' '}
                <span className="text-[10px] font-semibold text-slate-500">msgs</span>
              </p>
              <p className="text-[10px] text-slate-500">respostas enviadas hoje</p>
            </div>

            <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-0.5">
              <p className="text-[11px] font-bold text-slate-500">
                {isUnlimited ? 'Últimos 30 dias' : 'Mensagens no ciclo'}
              </p>
              <p className="text-lg font-black text-slate-900 dark:text-white">
                {isUnlimited
                  ? msgStats.last30Days.toLocaleString('pt-BR')
                  : `${usedCycle.toLocaleString('pt-BR')} / ${(limitCycle ?? 0).toLocaleString('pt-BR')}`}
              </p>
              <p className="text-[10px] text-slate-500">
                {isUnlimited ? 'respostas nos últimos 30 dias' : `${pctUsed}% da franquia mensal`}
              </p>
            </div>

            <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-0.5">
              <p className="text-[11px] font-bold text-slate-500">
                {isUnlimited ? 'Total acumulado' : 'Restantes'}
              </p>
              <p className="text-lg font-black text-teal-700 dark:text-teal-400">
                {isUnlimited
                  ? msgStats.allTime.toLocaleString('pt-BR')
                  : (remainingCycle ?? 0).toLocaleString('pt-BR')}{' '}
                <span className="text-[10px] font-semibold text-slate-500">msgs</span>
              </p>
              <p className="text-[10px] text-slate-500">
                {msgStats.conversationsTotal.toLocaleString('pt-BR')} conversa(s) atendida(s)
              </p>
            </div>

            <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-1">
              <p className="text-[11px] font-bold text-slate-500">Fotos armazenadas</p>
              <p className="text-lg font-black text-slate-900 dark:text-white">
                {imageLimit !== null ? `${imagesUsed} / ${imageLimit}` : `${imagesUsed}`}{' '}
                <span className="text-[10px] font-semibold text-slate-500">
                  {imageLimit !== null ? 'fotos' : 'fotos · ilimitado'}
                </span>
              </p>
              {imageLimit !== null ? (
                <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      imagesUsed >= imageLimit
                        ? 'bg-rose-600'
                        : imgPct >= 80
                          ? 'bg-amber-500'
                          : 'bg-teal-600'
                    }`}
                    style={{ width: `${imgPct}%` }}
                  />
                </div>
              ) : (
                <p className="text-[10px] text-slate-500">sem limite na conta master</p>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-teal-200/70 dark:border-teal-900/60 bg-teal-50/60 dark:bg-teal-950/30 px-3.5 py-2.5 text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
            <strong>Como funciona a contagem:</strong> 1 resposta enviada pela IA no WhatsApp = 1 mensagem da franquia (texto, áudio ou imagem). Mensagens picadas do cliente em até 3 segundos são agrupadas em 1 única resposta.
          </div>

          {!isMaster && (
            recentMessages.length > 0 ? (
              <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                <p className="text-[11px] font-bold text-slate-500">Últimos atendimentos da IA</p>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {recentMessages.slice(0, 5).map((row) => (
                    <div key={row.id} className="py-1.5 flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[11px] text-slate-400 shrink-0">
                          {new Date(row.created_at).toLocaleString('pt-BR', {
                            day: '2-digit',
                            month: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        <span className="font-mono text-[11px] truncate">{row.customer_phone || '-'}</span>
                      </div>
                      <span className="px-2 py-0.5 rounded-full bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 text-[10px] font-bold shrink-0">
                        1 msg
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500 pt-2 border-t border-slate-100 dark:border-slate-800">
                Ainda não há atendimentos registrados. Assim que a IA responder uma mensagem no WhatsApp, ela aparece aqui automaticamente.
              </p>
            )
          )}

          {!isUnlimited && plans.length > 0 && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-extrabold">Renovar ou aumentar sua franquia (Cakto)</p>
                <a
                  href={`https://wa.me/${salesPhone}?text=${encodeURIComponent('Olá! Preciso de ajuda para escolher ou renovar meu plano no Kairós Atendente.')}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] font-bold text-emerald-600 hover:underline"
                >
                  Tirar dúvidas no WhatsApp →
                </a>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {plans.map((p) => {
                  const href =
                    p.checkoutUrl ||
                    `https://wa.me/${salesPhone}?text=${encodeURIComponent(`Olá! Quero ativar o ${p.name} (${p.messagesPerMonth} msgs/mês - ${formatBrl(p.priceMonthly)}) na minha loja ${store?.name || ''}.`)}`;
                  return (
                    <a
                      key={p.slug}
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() =>
                        trackPixelEvent('InitiateCheckout', {
                          content_name: p.name,
                          value: p.priceMonthly,
                          currency: 'BRL',
                        })
                      }
                      className={`p-3 rounded-xl border text-xs transition hover:border-teal-500 ${
                        p.popular
                          ? 'border-teal-500 bg-teal-50/50 dark:bg-teal-950/30'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40'
                      }`}
                    >
                      <p className="font-extrabold">{p.name}</p>
                      <p className="text-teal-700 dark:text-teal-400 font-black mt-0.5">
                        {formatBrl(p.priceMonthly)}/mês
                      </p>
                      <p className="text-[10px] text-slate-500">
                        {p.messagesPerMonth.toLocaleString('pt-BR')} msgs/mês
                        {p.maxImages ? ` • ${p.maxImages} fotos` : ''}
                      </p>
                    </a>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* Seção B: Consumo Técnico de Tokens & Custo Real (EXCLUSIVO Super Admin / Master) */}
        {isMaster && (
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4 shadow-sm text-left">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Bot className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                <h3 className="font-extrabold text-sm sm:text-base">Consumo de Tokens &amp; Custo IA</h3>
                <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200 text-[10px] font-bold">
                  Exclusivo Super Admin
                </span>
                {usage?.activeModel && (
                  <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-mono">
                    {usage.activeModel}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-0.5">
                <p className="text-[11px] font-bold text-slate-500">Hoje</p>
                <p className="text-lg font-black text-slate-900 dark:text-white">
                  {todayTok.totalTokens.toLocaleString('pt-BR')} <span className="text-[10px] font-semibold text-slate-500">tok</span>
                </p>
                <p className="text-[11px] text-teal-700 dark:text-teal-400 font-bold">
                  ~{fmtBrlEst(todayTok.costUsd)} <span className="font-normal text-slate-500">({fmtUsd(todayTok.costUsd)})</span>
                </p>
                <p className="text-[10px] text-slate-500">{todayTok.calls} resposta(s)</p>
              </div>

              <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-0.5">
                <p className="text-[11px] font-bold text-slate-500">Últimos 30 dias</p>
                <p className="text-lg font-black text-slate-900 dark:text-white">
                  {monthTok.totalTokens.toLocaleString('pt-BR')} <span className="text-[10px] font-semibold text-slate-500">tok</span>
                </p>
                <p className="text-[11px] text-teal-700 dark:text-teal-400 font-bold">
                  ~{fmtBrlEst(monthTok.costUsd)} <span className="font-normal text-slate-500">({fmtUsd(monthTok.costUsd)})</span>
                </p>
                <p className="text-[10px] text-slate-500">{monthTok.calls} resposta(s)</p>
              </div>

              <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-0.5">
                <p className="text-[11px] font-bold text-slate-500">Total acumulado</p>
                <p className="text-lg font-black text-slate-900 dark:text-white">
                  {allTimeTok.totalTokens.toLocaleString('pt-BR')} <span className="text-[10px] font-semibold text-slate-500">tok</span>
                </p>
                <p className="text-[11px] text-teal-700 dark:text-teal-400 font-bold">~{fmtBrlEst(allTimeTok.costUsd)}</p>
                <p className="text-[10px] text-slate-500">
                  {allTimeTok.promptTokens.toLocaleString('pt-BR')} ent. / {allTimeTok.completionTokens.toLocaleString('pt-BR')} saída
                </p>
              </div>

              <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-0.5">
                <p className="text-[11px] font-bold text-slate-500">Média / resposta</p>
                <p className="text-lg font-black text-slate-900 dark:text-white">
                  {avgTokens.toLocaleString('pt-BR')} <span className="text-[10px] font-semibold text-slate-500">tok</span>
                </p>
                <p className="text-[11px] text-teal-700 dark:text-teal-400 font-bold">
                  ~{fmtBrlEst(estCost1kUsd)} <span className="font-normal text-slate-500">/ 1.000 msgs</span>
                </p>
                <p className="text-[10px] text-slate-500">
                  {allTimeTok.calls > 0 ? 'baseado no uso real' : 'estimativa padrão'}
                </p>
              </div>
            </div>

            {(usage?.recent?.length ?? 0) > 0 ? (
              <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                <p className="text-[11px] font-bold text-slate-500">Últimos atendimentos da IA (técnico)</p>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {usage!.recent!.slice(0, 5).map((row) => (
                    <div key={row.id} className="py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[11px] text-slate-400 shrink-0">
                          {new Date(row.created_at).toLocaleString('pt-BR', {
                            day: '2-digit',
                            month: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        <span className="font-mono text-[11px] truncate">{row.customer_phone || '-'}</span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="text-[11px] text-slate-500">
                          {row.prompt_tokens}+{row.completion_tokens} = <strong>{row.total_tokens} tok</strong>
                        </span>
                        <span className="font-bold text-teal-700 dark:text-teal-400 text-[11px]">
                          ~{fmtBrlEst(Number(row.cost_usd) || 0)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500 pt-2 border-t border-slate-100 dark:border-slate-800">
                Ainda não há chamadas registradas. Assim que a IA responder uma mensagem no WhatsApp, o consumo exato aparece aqui automaticamente.
              </p>
            )}
          </section>
        )}
      </div>
    );
  };

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl overflow-hidden shrink-0 ring-1 ring-emerald-500/30 bg-[#071327]">
              {store?.logo_url && !brokenImgUrls[store.logo_url] ? (
                <img
                  src={store.logo_url}
                  alt={store.name || 'Loja'}
                  className="w-full h-full object-cover"
                  onError={() =>
                    setBrokenImgUrls((prev) => ({ ...prev, [store.logo_url!]: true }))
                  }
                />
              ) : (
                <img
                  src="/mascot-avatar.png"
                  alt="Kairós Atendente"
                  className="w-full h-full object-cover"
                />
              )}
            </div>
            <div className="min-w-0">
              <p className="font-extrabold text-sm truncate">{store?.name || 'Minha Loja'}</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">/{store?.slug}</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {store && (
              <>
                <button
                  type="button"
                  onClick={handleCopyCatalog}
                  className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedLink ? 'Copiado!' : 'Copiar link'}</span>
                </button>
                <Link
                  href={`/${store.slug}`}
                  target="_blank"
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold"
                >
                  <span>Mini-Loja</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </Link>
              </>
            )}
            <ThemeToggle />
            <button
              type="button"
              onClick={() => {
                setToken(null);
                router.replace('/');
              }}
              title="Sair"
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="max-w-6xl mx-auto px-4 flex gap-1 overflow-x-auto">
          {[
            { id: 'loja' as Tab, label: 'Minha Loja', icon: StoreIcon },
            { id: 'whatsapp' as Tab, label: 'Conectar WhatsApp', icon: QrCode },
            { id: 'produtos' as Tab, label: `Meus Produtos (${products.length})`, icon: Package },
            { id: 'pedidos' as Tab, label: `Pedidos & IA (${orders.length})`, icon: ClipboardList },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                if (id === 'whatsapp') void loadWebhookInfo();
              }}
              className={`flex items-center gap-1.5 px-3.5 py-2.5 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition ${
                tab === id
                  ? 'border-teal-600 text-teal-700 dark:text-teal-400'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-6 space-y-5">
        {usage?.plan && !usage.plan.isUnlimited && !usage.isMaster && usage.plan.blocked && (
          <div className="rounded-2xl bg-rose-600 text-white px-4 py-3 text-xs sm:text-sm font-bold flex flex-wrap items-center justify-between gap-2 shadow-md">
            <span>
              {usage.plan.blockReason === 'plan_expired'
                ? '⏰ Seu teste grátis de 10 dias terminou — a IA foi pausada automaticamente.'
                : usage.plan.blockReason === 'plan_canceled'
                  ? '⚠️ Sua assinatura está pausada ou cancelada — a IA foi pausada.'
                  : '⚠️ Você atingiu o limite de mensagens do seu plano — a IA foi pausada.'}
            </span>
            <button
              type="button"
              onClick={() => setDismissedBlockModal(false)}
              className="px-3 py-1.5 rounded-xl bg-white text-rose-700 text-xs font-extrabold hover:bg-rose-50"
            >
              Escolher plano e liberar
            </button>
          </div>
        )}

        {usage?.plan &&
          !usage.plan.isUnlimited &&
          !usage.isMaster &&
          !usage.plan.blocked &&
          usage.plan.slug === 'trial' && (
            <div className="rounded-2xl bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-teal-900 dark:text-teal-200">
                🎉 <strong>Teste grátis sem cartão:</strong>{' '}
                {usage.plan.daysRemaining !== null && usage.plan.daysRemaining !== undefined
                  ? `restam ${usage.plan.daysRemaining} dia(s) • `
                  : ''}
                {(usage.plan.remainingMessages ?? 0).toLocaleString('pt-BR')} /{' '}
                {(usage.plan.messageLimit ?? 500).toLocaleString('pt-BR')} mensagens disponíveis
              </span>
              <button
                type="button"
                onClick={() => setTab('pedidos')}
                className="font-extrabold text-teal-700 dark:text-teal-300 hover:underline"
              >
                Ver planos →
              </button>
            </div>
          )}

        {error && (
          <div className="rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 px-4 py-3 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)}>
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* TAB 1: MINHA LOJA */}
        {tab === 'loja' && (
          <form
            onSubmit={handleSaveStore}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5 shadow-sm"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
              <div>
                <h2 className="text-lg font-extrabold">Configurações da Loja</h2>
                <p className="text-xs text-slate-500">
                  As informações abaixo são exibidas na Mini-Loja pública e usadas pela IA no WhatsApp.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={storeForm.aiEnabled}
                  onChange={(e) => setStoreForm((f) => ({ ...f, aiEnabled: e.target.checked }))}
                  className="w-4 h-4 accent-teal-600"
                />
                <Bot className="w-4 h-4 text-teal-600" />
                <span>Vendedor IA ativo</span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-bold mb-1">Nome da loja</label>
                <input
                  type="text"
                  required
                  value={storeForm.name}
                  onChange={(e) => setStoreForm((f) => ({ ...f, name: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-bold mb-1">Nicho de vendas</label>
                <select
                  value={storeForm.niche}
                  onChange={(e) => setStoreForm((f) => ({ ...f, niche: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  {niches.map((n) => (
                    <option key={n.niche} value={n.niche}>
                      {n.display_name}
                    </option>
                  ))}
                </select>
                {activeNiche && (
                  <p className="text-[11px] text-slate-500 mt-1">Variações: {activeNiche.variation_hint}</p>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold mb-1">Cor principal</label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={storeForm.primaryColor}
                    onChange={(e) => setStoreForm((f) => ({ ...f, primaryColor: e.target.value }))}
                    className="w-11 h-10 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                  />
                  <input
                    type="text"
                    value={storeForm.primaryColor}
                    onChange={(e) => setStoreForm((f) => ({ ...f, primaryColor: e.target.value }))}
                    className="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </div>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-bold mb-1">Logo da Loja (Upload ou URL)</label>
                <div className="flex items-start gap-3">
                  <div className="w-12 h-12 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 overflow-hidden shrink-0 flex items-center justify-center">
                    {storeForm.logoUrl && !brokenImgUrls[storeForm.logoUrl] ? (
                      <img
                        src={storeForm.logoUrl}
                        alt="Preview logo"
                        className="w-full h-full object-cover"
                        onError={() =>
                          setBrokenImgUrls((prev) => ({ ...prev, [storeForm.logoUrl]: true }))
                        }
                      />
                    ) : (
                      <StoreIcon className="w-5 h-5 text-slate-400" />
                    )}
                  </div>
                  <div className="flex-1 space-y-2 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        ref={logoFileRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(e) => void handleUploadLogo(e.target.files?.[0])}
                      />
                      <button
                        type="button"
                        disabled={uploadingLogo}
                        onClick={() => logoFileRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white text-xs font-bold"
                      >
                        {uploadingLogo ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                        <span>{uploadingLogo ? 'Enviando...' : 'Enviar logo'}</span>
                      </button>
                      {storeForm.logoUrl && (
                        <button
                          type="button"
                          onClick={() => setStoreForm((f) => ({ ...f, logoUrl: '' }))}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                        >
                          <X className="w-3 h-3" /> Remover
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      value={storeForm.logoUrl}
                      onChange={(e) => {
                        const val = e.target.value;
                        setStoreForm((f) => ({ ...f, logoUrl: val }));
                        if (val) setBrokenImgUrls((prev) => ({ ...prev, [val]: false }));
                      }}
                      placeholder="Ou cole o link da imagem (https://.../logo.png)"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold mb-1">WhatsApp do lojista (alertas)</label>
                <input
                  type="text"
                  required
                  value={storeForm.ownerPhone}
                  onChange={(e) => setStoreForm((f) => ({ ...f, ownerPhone: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-bold mb-1">Instagram</label>
                <input
                  type="text"
                  value={storeForm.instagramUrl}
                  onChange={(e) => setStoreForm((f) => ({ ...f, instagramUrl: e.target.value }))}
                  placeholder="https://instagram.com/sualoja"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-bold mb-1">Endereço completo</label>
                <input
                  type="text"
                  value={storeForm.address}
                  onChange={(e) => setStoreForm((f) => ({ ...f, address: e.target.value }))}
                  placeholder="Rua, número, bairro, cidade"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-bold mb-1">Horário de funcionamento</label>
                <input
                  type="text"
                  value={storeForm.businessHours}
                  onChange={(e) => setStoreForm((f) => ({ ...f, businessHours: e.target.value }))}
                  placeholder="Seg a Sáb · 09h às 19h"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>
            </div>

            {/* Delivery Fee */}
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
              <div className="flex items-center gap-3">
                <span className="text-xs font-bold">Taxa de entrega:</span>
                <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                  <input
                    type="radio"
                    checked={storeForm.feeType === 'fixed'}
                    onChange={() => setStoreForm((f) => ({ ...f, feeType: 'fixed' }))}
                  />
                  Fixa
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                  <input
                    type="radio"
                    checked={storeForm.feeType === 'neighborhood'}
                    onChange={() => setStoreForm((f) => ({ ...f, feeType: 'neighborhood' }))}
                  />
                  Por bairro (JSON)
                </label>
              </div>
              {storeForm.feeType === 'fixed' ? (
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={storeForm.feeAmount}
                  onChange={(e) => setStoreForm((f) => ({ ...f, feeAmount: e.target.value }))}
                  className="w-40 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <textarea
                    rows={3}
                    value={storeForm.feeJson}
                    onChange={(e) => setStoreForm((f) => ({ ...f, feeJson: e.target.value }))}
                    className="sm:col-span-2 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
                  />
                  <div>
                    <label className="block text-xs font-bold mb-1">Outros bairros (R$)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={storeForm.feeDefault}
                      onChange={(e) => setStoreForm((f) => ({ ...f, feeDefault: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Atendimento do bot (personalizacao do agente) */}
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
              <div>
                <span className="text-xs font-bold">Atendimento do bot</span>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Voce mesmo configura o que a IA fala no primeiro contato e as regras que ela segue.
                </p>
              </div>
              <div>
                <label className="block text-xs font-bold mb-1">Mensagem do primeiro contato</label>
                <textarea
                  rows={4}
                  value={storeForm.welcomeMessage}
                  onChange={(e) => setStoreForm((f) => ({ ...f, welcomeMessage: e.target.value }))}
                  placeholder={'Ex.: Ola! Eu sou o KAIROS da KAIRÓS TECNOLOGIA. Me conta o que voce procura que eu te mando o link certo.'}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  E a mensagem que a IA manda quando o cliente chega pela primeira vez. Cole aqui o menu de links da sua empresa.
                </p>
              </div>
              <div>
                <label className="block text-xs font-bold mb-1">Instrucoes para a IA</label>
                <textarea
                  rows={4}
                  value={storeForm.agentInstructions}
                  onChange={(e) => setStoreForm((f) => ({ ...f, agentInstructions: e.target.value }))}
                  placeholder={'Ex.: Pergunte o que a pessoa procura e mande so o link certo. Nao invente preco, prazo ou recurso.'}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  Regras que a IA segue sempre: como perguntar, o que prometer, qual link mandar.
                </p>
              </div>
            </div>

            {/* Integrations */}
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-bold mb-1">Gateway WhatsApp</label>
                <select
                  value={storeForm.whatsappProvider}
                  onChange={(e) =>
                    setStoreForm((f) => ({
                      ...f,
                      whatsappProvider: e.target.value as 'waha' | 'evogo',
                    }))
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="evogo">Evolution Go (WhatsApp nativo Go — recomendado)</option>
                  <option value="waha">WAHA (backup)</option>
                </select>
                <p className="text-[11px] text-slate-500 mt-1">
                  Salve as configurações antes de gerar o QR Code na aba “Conectar WhatsApp”.
                </p>
              </div>
              <div>
                <label className="block text-xs font-bold mb-1">Provedor Pix Dinâmico</label>
                <select
                  value={storeForm.pixProvider}
                  onChange={(e) =>
                    setStoreForm((f) => ({
                      ...f,
                      pixProvider: e.target.value as 'mock' | 'mercadopago' | 'asaas',
                    }))
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="mock">Mock (somente testes — indisponível em produção)</option>
                  <option value="mercadopago">Mercado Pago</option>
                  <option value="asaas">Asaas</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold mb-1">
                  Chave API Pix {store?.pix_key_configured ? '✅ (Configurada)' : '(Obrigatória para Pix real)'}
                </label>
                <input
                  type="password"
                  value={storeForm.pixApiKey}
                  onChange={(e) => setStoreForm((f) => ({ ...f, pixApiKey: e.target.value }))}
                  placeholder={store?.pix_key_configured ? 'Deixe em branco para manter' : 'Cole seu token Pix'}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingStore}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white text-sm font-bold shadow-sm"
              >
                {savingStore ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                <span>Salvar Configurações</span>
              </button>
            </div>
          </form>
        )}

        {/* TAB 2: CONECTAR WHATSAPP */}
        {tab === 'whatsapp' && (
          <div className="max-w-3xl mx-auto space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-xl mx-auto text-center space-y-5 shadow-sm">
            <div className="flex items-center justify-center gap-2">
              {waStatus?.connected ? (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200 text-xs font-bold">
                  <Wifi className="w-4 h-4" /> Conectado ({waStatus.phone || waStatus.status})
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200 text-xs font-bold">
                  <WifiOff className="w-4 h-4" /> Desconectado ({waStatus?.status || 'AGUARDANDO'})
                </span>
              )}
            </div>

            <div>
              <h2 className="text-xl font-black">Conectar WhatsApp da Loja</h2>
              <p className="text-xs text-slate-500 mt-1">
                Sessão: <code>{store?.evolution_instance}</code> • Gateway:{' '}
                <strong className="uppercase">{store?.whatsapp_provider}</strong>
              </p>
            </div>

            {qrData?.qrBase64 && (
              <div className="inline-block p-3 bg-white rounded-2xl border-2 border-teal-500 shadow-md">
                <img src={qrData.qrBase64} alt="QR Code WhatsApp" className="w-60 h-60 object-contain" />
              </div>
            )}

            {qrData?.qrText && (
              <div className="p-3 bg-slate-100 dark:bg-slate-800 rounded-xl space-y-1">
                <p className="text-[11px] font-bold text-slate-500 uppercase">Código de pareamento</p>
                <p className="text-sm font-mono font-bold break-all tracking-wider">{qrData.qrText}</p>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                disabled={loadingQr}
                onClick={() => void handleGenerateQr()}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white text-sm font-bold shadow-md"
              >
                {loadingQr ? <Loader2 className="w-4 h-4 animate-spin" /> : <QrCode className="w-4 h-4" />}
                <span>Gerar QR Code</span>
              </button>
              <button
                type="button"
                onClick={() => void checkWaStatus()}
                className="inline-flex items-center gap-1.5 px-4 py-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Atualizar status</span>
              </button>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 text-left">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold uppercase text-slate-500">Webhook da loja</p>
                  <p className="text-[11px] text-slate-500">
                    Segredo exclusivo desta loja, enviado no header <code>{webhookInfo?.header ?? 'x-webhook-secret'}</code> — nunca na URL.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRotateWebhook()}
                  disabled={rotatingWebhook}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60"
                >
                  <RefreshCw className={rotatingWebhook ? 'w-4 h-4 animate-spin' : 'w-4 h-4'} />
                  <span>Gerar novo segredo</span>
                </button>
              </div>
              <div className="space-y-1">
                <p className="text-[11px] font-bold text-slate-500 uppercase">URL do webhook</p>
                <code className="block text-xs font-mono break-all rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-2 py-1.5">
                  {webhookInfo?.webhookUrl ?? '—'}
                </code>
              </div>
              <div className="space-y-1">
                <p className="text-[11px] font-bold text-slate-500 uppercase">Segredo da loja</p>
                <code className="block text-xs font-mono break-all rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-2 py-1.5">
                  {webhookInfo?.secret ?? 'Ainda não gerado — clique em “Gerar novo segredo”.'}
                </code>
              </div>
            </div>
          </div>
          {renderUsagePanel()}
          </div>
        )}

        {/* TAB 3: MEUS PRODUTOS */}
        {tab === 'produtos' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <form
              ref={prodFormRef}
              onSubmit={handleSaveProduct}
              className={`bg-white dark:bg-slate-900 rounded-2xl p-5 space-y-3.5 h-fit shadow-sm scroll-mt-24 transition ${
                editingId
                  ? 'border-2 border-teal-500 ring-2 ring-teal-500/20'
                  : 'border border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="font-extrabold text-sm">{editingId ? 'Editar Produto' : 'Novo Produto'}</h3>
                  {editingId && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 dark:bg-teal-900/60 dark:text-teal-200 text-[10px] font-bold">
                      <Pencil className="w-2.5 h-2.5" /> Editando
                    </span>
                  )}
                </div>
                {editingId && (
                  <button
                    type="button"
                    onClick={resetProdForm}
                    className="text-xs font-bold text-slate-500 hover:text-rose-600 hover:underline"
                  >
                    Cancelar
                  </button>
                )}
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Nome do produto
                </label>
                <input
                  ref={prodNameInputRef}
                  type="text"
                  required
                  placeholder="Ex: App de atendimento pelo WhatsApp"
                  value={prodForm.name}
                  onChange={(e) => setProdForm((f) => ({ ...f, name: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Descrição curta
                </label>
                <textarea
                  rows={2}
                  placeholder="Descreva rapidamente o que está incluso"
                  value={prodForm.description}
                  onChange={(e) => setProdForm((f) => ({ ...f, description: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-2 items-end">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Preço (R$)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    placeholder="47,00"
                    value={prodForm.price}
                    onChange={(e) => setProdForm((f) => ({ ...f, price: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </div>
                <label className="flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold cursor-pointer h-[38px]">
                  <input
                    type="checkbox"
                    checked={prodForm.active}
                    onChange={(e) => setProdForm((f) => ({ ...f, active: e.target.checked }))}
                    className="accent-teal-600"
                  />
                  Ativo na loja
                </label>
              </div>

              {/* Foto: Upload ou URL */}
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    Foto do produto (Upload ou URL)
                  </label>
                  {usage?.storage && (
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        usage.storage.imageLimit !== null &&
                        usage.storage.imagesUsed >= usage.storage.imageLimit
                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-200'
                          : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {usage.storage.imageLimit !== null
                        ? `Fotos: ${usage.storage.imagesUsed} / ${usage.storage.imageLimit}`
                        : `${usage.storage.imagesUsed} foto(s) · ilimitado`}
                    </span>
                  )}
                </div>
                <div className="flex items-start gap-3">
                  <div className="w-14 h-14 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 overflow-hidden shrink-0 flex items-center justify-center">
                    {prodForm.imageUrl && !brokenImgUrls[prodForm.imageUrl] ? (
                      <img
                        src={prodForm.imageUrl}
                        alt="Preview"
                        className="w-full h-full object-cover"
                        onError={() =>
                          setBrokenImgUrls((prev) => ({ ...prev, [prodForm.imageUrl]: true }))
                        }
                      />
                    ) : (
                      <ImagePlus className="w-5 h-5 text-slate-400" />
                    )}
                  </div>
                  <div className="flex-1 space-y-1.5 min-w-0">
                    <input
                      ref={prodFileRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => void handleUploadProdImage(e.target.files?.[0])}
                    />
                    <button
                      type="button"
                      disabled={uploadingProdImg}
                      onClick={() => prodFileRef.current?.click()}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white text-xs font-bold"
                    >
                      {uploadingProdImg ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                      <span>{uploadingProdImg ? 'Enviando...' : 'Enviar foto do PC / Celular'}</span>
                    </button>
                    {prodForm.imageUrl && (
                      <button
                        type="button"
                        onClick={() => setProdForm((f) => ({ ...f, imageUrl: '' }))}
                        className="text-[11px] font-bold text-rose-600 hover:underline inline-flex items-center gap-1"
                      >
                        <X className="w-3 h-3" /> Remover foto
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="text"
                  placeholder="Ou cole a URL da foto (https://.../foto.jpg)"
                  value={prodForm.imageUrl}
                  onChange={(e) => {
                    const val = e.target.value;
                    setProdForm((f) => ({ ...f, imageUrl: val }));
                    if (val) setBrokenImgUrls((prev) => ({ ...prev, [val]: false }));
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>

              {/* Link do produto / site / catálogo */}
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Link do produto / site / catálogo (opcional)
                </label>
                <div className="relative">
                  <Link2 className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    placeholder="https://atendente.kairostecnologia.cloud/"
                    value={prodForm.productUrl}
                    onChange={(e) => setProdForm((f) => ({ ...f, productUrl: e.target.value }))}
                    className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </div>
                <p className="text-[10px] text-slate-500 mt-1">
                  A Mini-Loja <code>/{store?.slug}</code> já é gerada automaticamente. Use este campo se quiser que a IA também envie um link próprio desse item.
                </p>
              </div>

              {/* Variações */}
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold">Variações &amp; Estoque</span>
                  <button
                    type="button"
                    onClick={() =>
                      setProdForm((f) => ({ ...f, variations: [...f.variations, { label: '', stock: 1 }] }))
                    }
                    className="text-[11px] font-bold text-teal-600 inline-flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" /> Adicionar
                  </button>
                </div>
                {prodForm.variations.map((v, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder="Ex: 41 / 100ml / M"
                      value={v.label}
                      onChange={(e) =>
                        setProdForm((f) => ({
                          ...f,
                          variations: f.variations.map((item, i) =>
                            i === idx ? { ...item, label: e.target.value } : item,
                          ),
                        }))
                      }
                      className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    />
                    <input
                      type="number"
                      min="0"
                      value={v.stock}
                      onChange={(e) =>
                        setProdForm((f) => ({
                          ...f,
                          variations: f.variations.map((item, i) =>
                            i === idx ? { ...item, stock: Number(e.target.value) || 0 } : item,
                          ),
                        }))
                      }
                      className="w-20 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    />
                    {prodForm.variations.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setProdForm((f) => ({
                            ...f,
                            variations: f.variations.filter((_, i) => i !== idx),
                          }))
                        }
                        className="p-1.5 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/50 rounded-lg"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <button
                type="submit"
                disabled={savingProd || uploadingProdImg}
                className="w-full py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2"
              >
                {savingProd ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                <span>{editingId ? 'Atualizar Produto' : 'Cadastrar Produto'}</span>
              </button>
            </form>

            <div className="lg:col-span-2 space-y-3">
              {products.length === 0 ? (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center text-sm text-slate-500">
                  Nenhum produto cadastrado ainda. Adicione o primeiro ao lado!
                </div>
              ) : (
                products.map((p) => {
                  const isEditingThis = editingId === p.id;
                  const showImg = Boolean(p.image_url && !brokenImgUrls[p.image_url]);
                  return (
                    <div
                      key={p.id}
                      className={`bg-white dark:bg-slate-900 rounded-2xl p-4 flex gap-4 items-center transition ${
                        isEditingThis
                          ? 'border-2 border-teal-500 ring-2 ring-teal-500/20'
                          : 'border border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <div className="w-16 h-16 rounded-xl bg-slate-100 dark:bg-slate-800 overflow-hidden shrink-0 flex items-center justify-center">
                        {showImg ? (
                          <img
                            src={p.image_url!}
                            alt={p.name}
                            className="w-full h-full object-cover"
                            onError={() =>
                              setBrokenImgUrls((prev) => ({ ...prev, [p.image_url!]: true }))
                            }
                          />
                        ) : (
                          <Package className="w-6 h-6 text-slate-400" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-bold text-sm truncate">{p.name}</p>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                              p.active
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200'
                                : 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                            }`}
                          >
                            {p.active ? 'Ativo' : 'Inativo'}
                          </span>
                          {isEditingThis && (
                            <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-teal-100 text-teal-800 dark:bg-teal-900/60 dark:text-teal-200">
                              Editando
                            </span>
                          )}
                        </div>
                        <p className="text-sm font-black text-teal-600 dark:text-teal-400">{formatBrl(p.price)}</p>
                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                          {(p.variations || []).map((v, i) => (
                            <span
                              key={i}
                              className="text-[10px] px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                            >
                              {v.label}: {v.stock} un
                            </span>
                          ))}
                          {p.product_url && /^https?:\/\//i.test(p.product_url) && (
                            <a
                              href={p.product_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 hover:underline max-w-[220px] truncate"
                            >
                              <Link2 className="w-3 h-3 shrink-0" />
                              <span className="truncate">{p.product_url.replace(/^https?:\/\//i, '')}</span>
                            </a>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-col gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleStartEditProduct(p)}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-bold inline-flex items-center justify-center gap-1 ${
                            isEditingThis
                              ? 'border-teal-500 bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300'
                              : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Editar</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteProduct(p.id)}
                          className="px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 text-xs font-bold hover:bg-rose-50 dark:hover:bg-rose-950/50"
                        >
                          Excluir
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* TAB 4: PEDIDOS & CONVERSAS */}
        {tab === 'pedidos' && (
          <div className="space-y-6">
          {renderUsagePanel()}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Orders */}
            <section className="space-y-3">
              <h2 className="font-extrabold text-base">Pedidos em Tempo Real ({orders.length})</h2>
              {orders.length === 0 ? (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-500">
                  Nenhum pedido ainda.
                </div>
              ) : (
                orders.map((o) => (
                  <div
                    key={o.id}
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="font-bold text-sm">{o.customer_name || o.customer_phone}</p>
                        <p className="text-[11px] text-slate-500">
                          #{o.id.slice(0, 8)} • {o.delivery_type === 'entrega' ? 'Entrega' : 'Retirada'}
                        </p>
                      </div>
                      <span className={`text-[11px] px-2.5 py-0.5 rounded-full font-bold capitalize ${STATUS_BADGE[o.status]}`}>
                        {o.status}
                      </span>
                    </div>
                    <ul className="text-xs text-slate-600 dark:text-slate-300 space-y-0.5">
                      {(o.items || []).map((it, i) => (
                        <li key={i}>
                          • {it.quantity}x {it.name} {it.variation ? `(${it.variation})` : ''} — {formatBrl(it.subtotal)}
                        </li>
                      ))}
                    </ul>
                    {o.delivery_address && (
                      <p className="text-[11px] text-slate-500">Endereço: {o.delivery_address}</p>
                    )}
                    <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
                      <span className="font-black text-teal-600 dark:text-teal-400">{formatBrl(o.total)}</span>
                      <select
                        value={o.status}
                        onChange={(e) => void handleUpdateOrderStatus(o.id, e.target.value as Order['status'])}
                        className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
                      >
                        <option value="pendente">pendente</option>
                        <option value="reservado">reservado</option>
                        <option value="pago">pago</option>
                        <option value="entregue">entregue</option>
                        <option value="cancelado">cancelado</option>
                      </select>
                    </div>
                  </div>
                ))
              )}
            </section>

            {/* Conversations + Big Pause AI button */}
            <section className="space-y-3">
              <h2 className="font-extrabold text-base">Conversas do WhatsApp ({conversations.length})</h2>
              {conversations.length === 0 ? (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-500">
                  Nenhuma conversa recebida ainda.
                </div>
              ) : (
                conversations.map((c) => {
                  const lastMsg = c.messages?.[c.messages.length - 1];
                  return (
                    <div
                      key={c.id}
                      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-bold text-sm">{c.customer_name || c.customer_phone}</p>
                          <p className="text-[11px] text-slate-500">{c.customer_phone}</p>
                        </div>
                        <span
                          className={`text-[11px] px-2.5 py-0.5 rounded-full font-bold ${
                            c.ai_paused
                              ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200'
                              : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200'
                          }`}
                        >
                          {c.ai_paused ? 'IA Pausada' : 'IA Ativa'}
                        </span>
                      </div>
                      {lastMsg && (
                        <p className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/70 rounded-xl p-2.5 line-clamp-2">
                          <strong>{lastMsg.role === 'user' ? 'Cliente' : 'IA'}:</strong> {lastMsg.content}
                        </p>
                      )}
                      {c.pause_reason && c.ai_paused && (
                        <p className="text-[11px] text-amber-600 dark:text-amber-400">Motivo: {c.pause_reason}</p>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleToggleAi(c)}
                        className={`w-full py-2.5 rounded-xl font-extrabold text-sm flex items-center justify-center gap-2 transition ${
                          c.ai_paused
                            ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                            : 'bg-rose-600 hover:bg-rose-700 text-white'
                        }`}
                      >
                        {c.ai_paused ? <PlayCircle className="w-4 h-4" /> : <PauseCircle className="w-4 h-4" />}
                        <span>{c.ai_paused ? 'Retomar IA' : 'Pausar IA'}</span>
                      </button>
                    </div>
                  );
                })
              )}
            </section>
          </div>
          </div>
        )}
      </main>

      {/* Pop-up de conversão e feedback quando teste expira ou limite é atingido */}
      {usage?.plan &&
        !usage.plan.isUnlimited &&
        !usage.isMaster &&
        usage.plan.blocked &&
        !dismissedBlockModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4 overflow-y-auto">
            <div className="w-full max-w-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl p-6 sm:p-7 space-y-5 my-auto">
              <div className="space-y-1.5 text-center">
                <span className="inline-flex items-center px-3 py-1 rounded-full bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200 text-xs font-bold">
                  IA pausada automaticamente
                </span>
                <h2 className="text-xl sm:text-2xl font-black tracking-tight">
                  {usage.plan.blockReason === 'plan_expired'
                    ? 'Seus 10 dias de teste grátis terminaram!'
                    : usage.plan.blockReason === 'plan_canceled'
                      ? 'Sua assinatura está pausada ou cancelada'
                      : 'Você usou todas as mensagens do seu plano!'}
                </h2>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 max-w-xl mx-auto">
                  Escolha um dos planos abaixo para continuar atendendo seus clientes 24h no WhatsApp. Pagamento seguro via <strong>Pix ou Cartão</strong> pela Cakto com liberação automática em segundos.
                </p>
              </div>

              {plans.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {plans.map((p) => {
                    const href =
                      p.checkoutUrl ||
                      `https://wa.me/${salesPhone}?text=${encodeURIComponent(`Olá! Quero ativar o ${p.name} (${p.messagesPerMonth} msgs/mês - ${formatBrl(p.priceMonthly)}) na minha loja ${store?.name || ''}.`)}`;
                    return (
                      <div
                        key={p.slug}
                        className={`rounded-2xl border p-4 flex flex-col gap-2 ${
                          p.popular
                            ? 'border-2 border-teal-500 bg-teal-50/40 dark:bg-teal-950/30'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <p className="font-extrabold text-sm">{p.name}</p>
                          {p.popular && (
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-teal-600 text-white font-bold">
                              Popular
                            </span>
                          )}
                        </div>
                        <p className="text-2xl font-black text-teal-700 dark:text-teal-400">
                          {formatBrl(p.priceMonthly)}
                          <span className="text-xs font-semibold text-slate-500">/mês</span>
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-300">
                          <strong>{p.messagesPerMonth.toLocaleString('pt-BR')}</strong> msgs/mês
                          {p.maxImages ? ` • ${p.maxImages} fotos` : ''}
                        </p>
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() =>
                            trackPixelEvent('InitiateCheckout', {
                              content_name: p.name,
                              value: p.priceMonthly,
                              currency: 'BRL',
                            })
                          }
                          className={`mt-auto w-full py-2.5 rounded-xl text-center text-xs font-extrabold transition ${
                            p.popular
                              ? 'bg-teal-600 hover:bg-teal-700 text-white'
                              : 'bg-slate-900 hover:bg-slate-800 dark:bg-teal-700 dark:hover:bg-teal-600 text-white'
                          }`}
                        >
                          Assinar com Pix ou Cartão
                        </a>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Feedback opcional */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-2.5">
                {fbSent ? (
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Obrigado pelo seu feedback! Isso ajuda muito a melhorar o Kairós Atendente.</span>
                  </div>
                ) : (
                  <form onSubmit={(e) => void handleSendFeedback(e)} className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-extrabold">Gostou da experiência? Deixe seu feedback (opcional)</p>
                      <div className="flex items-center gap-1">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            onClick={() => setFbRating(star)}
                            aria-label={`Nota ${star}`}
                            className="p-0.5 transition hover:scale-110"
                          >
                            <Star
                              className={`w-5 h-5 ${
                                star <= fbRating
                                  ? 'fill-amber-400 text-amber-400'
                                  : 'text-slate-300 dark:text-slate-600'
                              }`}
                            />
                          </button>
                        ))}
                      </div>
                    </div>
                    <textarea
                      rows={2}
                      value={fbComment}
                      onChange={(e) => setFbComment(e.target.value)}
                      placeholder="Conte o que mais gostou ou o que podemos melhorar..."
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                    />
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={fbSending}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white text-xs font-bold"
                      >
                        {fbSending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>Enviar feedback</span>
                      </button>
                    </div>
                  </form>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-100 dark:border-slate-800">
                <a
                  href={`https://wa.me/${salesPhone}?text=${encodeURIComponent('Olá! Meu teste terminou e quero ajuda para escolher meu plano no Kairós Atendente.')}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-bold text-emerald-600 hover:underline"
                >
                  Tirar dúvidas no WhatsApp →
                </a>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void refreshUsage()}
                    disabled={loadingUsage}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingUsage ? 'animate-spin' : ''}`} />
                    <span>Já paguei — Verificar liberação</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDismissedBlockModal(true)}
                    className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                  >
                    Ver painel (IA pausada)
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

      {toast && (
        <div className="fixed bottom-4 right-4 z-50 flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold shadow-xl">
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
