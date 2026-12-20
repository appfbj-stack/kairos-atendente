import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Kairós Vendedor Digital & Mini-Loja no WhatsApp',
  description:
    'Plataforma multi-tenant com IA de vendas no WhatsApp (12 nichos), reserva de estoque em 15 min, Pix dinâmico e Mini-Loja PWA ultraleve.',
  manifest: '/manifest.json',
};

export const viewport: Viewport = {
  themeColor: '#0d9488',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <body className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 antialiased transition-colors">
        {children}
      </body>
    </html>
  );
}
