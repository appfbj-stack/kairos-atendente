'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import {
  Clock,
  ExternalLink,
  Instagram,
  Loader2,
  MapPin,
  MessageCircle,
  Package,
  Search,
  Store,
} from 'lucide-react';
import { api, formatBrl, type PublicStoreResponse } from '@/lib/api';

export default function PublicMiniStorePage() {
  const params = useParams<{ slug: string }>();
  const slug = String(params?.slug || '');

  const [data, setData] = useState<PublicStoreResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedVariation, setSelectedVariation] = useState<string>('');
  const [chosenPerProduct, setChosenPerProduct] = useState<Record<string, string>>({});
  const [brokenImgIds, setBrokenImgIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!slug) return;
    setLoading(true);
    setNotFound(false);
    void api
      .publicStore(slug)
      .then((res) => setData(res))
      .catch(() => setNotFound(true))
      .finally(() => setLoading(false));
  }, [slug]);

  const allVariations = useMemo(() => {
    const set = new Set<string>();
    for (const p of data?.products ?? []) {
      for (const v of p.variations ?? []) {
        if (Number(v.stock) > 0 && v.label.trim()) {
          set.add(v.label.trim());
        }
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [data]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.products ?? []).filter((p) => {
      const matchText =
        !q ||
        p.name.toLowerCase().includes(q) ||
        (p.description ?? '').toLowerCase().includes(q);
      if (!matchText) return false;
      if (!selectedVariation) return true;
      return (p.variations ?? []).some(
        (v) => v.label.trim() === selectedVariation && Number(v.stock) > 0,
      );
    });
  }, [data, search, selectedVariation]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center gap-2 text-slate-500">
        <Loader2 className="w-5 h-5 animate-spin text-teal-600" />
        <span className="text-sm">Abrindo vitrine...</span>
      </div>
    );
  }

  if (notFound || !data) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 text-center space-y-2">
        <Store className="w-10 h-10 text-slate-400" />
        <h1 className="text-xl font-extrabold">Loja não encontrada</h1>
        <p className="text-sm text-slate-500">Verifique o link informado e tente novamente.</p>
      </div>
    );
  }

  const { store } = data;
  const primary = store.primaryColor || '#0d9488';
  const cleanPhone = (store.whatsappPhone || '').replace(/\D/g, '');
  const feeText =
    store.deliveryFee?.type === 'neighborhood'
      ? 'Frete por bairro'
      : Number(store.deliveryFee?.amount ?? 0) > 0
        ? `Entrega ${formatBrl(store.deliveryFee.amount ?? 0)}`
        : 'Retirada grátis';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 pb-10">
      {/* Branded Store Header */}
      <header className="text-white" style={{ backgroundColor: primary }}>
        <div className="max-w-4xl mx-auto px-4 py-6 flex flex-col sm:flex-row items-center gap-4 text-center sm:text-left">
          <div className="w-16 h-16 rounded-2xl bg-white/95 text-slate-900 overflow-hidden shadow-md flex items-center justify-center shrink-0">
            {store.logoUrl ? (
              <img src={store.logoUrl} alt={store.name} className="w-full h-full object-cover" />
            ) : (
              <Store className="w-8 h-8 text-slate-700" />
            )}
          </div>
          <div className="flex-1 space-y-1">
            <h1 className="text-2xl font-black tracking-tight">{store.name}</h1>
            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-x-4 gap-y-1 text-xs text-white/90">
              {store.address && (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5" /> {store.address}
                </span>
              )}
              {store.businessHours && (
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" /> {store.businessHours}
                </span>
              )}
              <span>• {feeText}</span>
            </div>
          </div>
          {store.instagramUrl && (
            <a
              href={store.instagramUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/20 hover:bg-white/30 text-xs font-bold"
            >
              <Instagram className="w-4 h-4" />
              <span>Instagram</span>
            </a>
          )}
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 pt-5 space-y-5">
        {/* Search & Variation Quick Filter */}
        <div className="space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar produto..."
              className="w-full pl-10 pr-4 py-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </div>

          {allVariations.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setSelectedVariation('')}
                className={`px-3 py-1.5 rounded-full text-xs font-bold shrink-0 border transition ${
                  !selectedVariation
                    ? 'text-white border-transparent'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
                style={!selectedVariation ? { backgroundColor: primary } : undefined}
              >
                Todas
              </button>
              {allVariations.map((label) => {
                const active = selectedVariation === label;
                return (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setSelectedVariation(active ? '' : label)}
                    className={`px-3 py-1.5 rounded-full text-xs font-bold shrink-0 border transition ${
                      active
                        ? 'text-white border-transparent'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                    style={active ? { backgroundColor: primary } : undefined}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Product Grid */}
        {filteredProducts.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center text-sm text-slate-500">
            Nenhum produto disponível com esse filtro.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredProducts.map((product) => {
              const availableVars = (product.variations || []).filter((v) => Number(v.stock) > 0);
              const chosen =
                chosenPerProduct[product.id] ||
                (selectedVariation && availableVars.some((v) => v.label === selectedVariation)
                  ? selectedVariation
                  : availableVars[0]?.label || '');

              const waMessage = chosen
                ? `Olá! Vi na Mini-Loja *${store.name}* e quero o produto:\n• *${product.name}*\n• Opção: *${chosen}*\n• Valor: *${formatBrl(product.price)}*`
                : `Olá! Vi na Mini-Loja *${store.name}* e quero o produto:\n• *${product.name}*\n• Valor: *${formatBrl(product.price)}*`;
              const waHref = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(waMessage)}`;

              return (
                <article
                  key={product.id}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm flex flex-col"
                >
                  <div className="aspect-square bg-slate-100 dark:bg-slate-800 flex items-center justify-center overflow-hidden">
                    {product.imageUrl && !brokenImgIds[product.id] ? (
                      <img
                        src={product.imageUrl}
                        alt={product.name}
                        className="w-full h-full object-cover"
                        onError={() =>
                          setBrokenImgIds((prev) => ({ ...prev, [product.id]: true }))
                        }
                      />
                    ) : (
                      <Package className="w-10 h-10 text-slate-400" />
                    )}
                  </div>
                  <div className="p-4 flex-1 flex flex-col gap-2">
                    <div>
                      <h2 className="font-extrabold text-sm leading-snug">{product.name}</h2>
                      {product.description && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                          {product.description}
                        </p>
                      )}
                    </div>

                    <p className="text-lg font-black mt-auto" style={{ color: primary }}>
                      {formatBrl(product.price)}
                    </p>

                    {availableVars.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {availableVars.map((v) => {
                          const isSelected = chosen === v.label;
                          return (
                            <button
                              key={v.label}
                              type="button"
                              onClick={() =>
                                setChosenPerProduct((prev) => ({ ...prev, [product.id]: v.label }))
                              }
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition ${
                                isSelected
                                  ? 'text-white border-transparent'
                                  : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                              }`}
                              style={isSelected ? { backgroundColor: primary } : undefined}
                            >
                              {v.label}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {product.productUrl && /^https?:\/\//i.test(product.productUrl) && (
                      <a
                        href={product.productUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-2 w-full py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5 transition"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Ver site / detalhes</span>
                      </a>
                    )}

                    <a
                      href={waHref}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-2 w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 transition"
                    >
                      <MessageCircle className="w-4 h-4 fill-white" />
                      <span>Pedir no WhatsApp</span>
                    </a>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
