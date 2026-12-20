import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL('https://atendente.kairostecnologia.cloud'),
  title: 'Kairós Atendente · Vendedor Digital & Mini-Loja no WhatsApp',
  description:
    'Plataforma multi-tenant com IA de atendimento e vendas no WhatsApp (14 nichos), reserva de estoque em 15 min, Pix dinâmico e Mini-Loja PWA.',
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
      { url: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: '/apple-touch-icon.png',
    shortcut: '/icon.svg',
  },
  openGraph: {
    title: 'Kairós Atendente · Vendedor Digital & Mini-Loja no WhatsApp',
    description:
      'Plataforma multi-tenant com IA de atendimento e vendas no WhatsApp (14 nichos), reserva de estoque em 15 min, Pix dinâmico e Mini-Loja PWA.',
    url: 'https://atendente.kairostecnologia.cloud',
    siteName: 'Kairós Atendente',
    locale: 'pt_BR',
    type: 'website',
    images: [
      {
        url: '/pwa-512x512.png',
        width: 512,
        height: 512,
        alt: 'Kairós Atendente',
      },
    ],
  },
  twitter: {
    card: 'summary',
    title: 'Kairós Atendente · Vendedor Digital & Mini-Loja no WhatsApp',
    description:
      'IA de atendimento e vendas no WhatsApp (14 nichos), reserva em 15 min, Pix dinâmico e Mini-Loja PWA.',
    images: ['/pwa-512x512.png'],
  },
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
