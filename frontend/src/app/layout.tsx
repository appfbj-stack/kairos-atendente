import type { Metadata, Viewport } from 'next';
import Script from 'next/script';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL('https://atendente.kairostecnologia.cloud'),
  title: 'Kairós Atendente · Vendedor Digital & Mini-Loja no WhatsApp',
  description:
    'Plataforma multi-tenant com IA de atendimento e vendas no WhatsApp (14 nichos), reserva de estoque em 15 min, Pix dinâmico e Mini-Loja PWA.',
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { url: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: '/apple-touch-icon.png',
    shortcut: '/favicon-32x32.png',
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
        url: '/mascot-banner.jpg',
        width: 1024,
        height: 935,
        alt: 'Kairós Atendente · Seu assistente inteligente no WhatsApp',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Kairós Atendente · Vendedor Digital & Mini-Loja no WhatsApp',
    description:
      'IA de atendimento e vendas no WhatsApp (14 nichos), reserva em 15 min, Pix dinâmico e Mini-Loja PWA.',
    images: ['/mascot-banner.jpg'],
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
        <Script id="meta-pixel" strategy="afterInteractive">
          {`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','3494332054081329');fbq('track','PageView');`}
        </Script>
        <noscript>
          <img
            height="1"
            width="1"
            style={{ display: 'none' }}
            src="https://www.facebook.com/tr?id=3494332054081329&ev=PageView&noscript=1"
            alt=""
          />
        </noscript>
        {children}
      </body>
    </html>
  );
}
