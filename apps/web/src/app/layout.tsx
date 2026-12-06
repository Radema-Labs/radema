import type { Metadata, Viewport } from 'next';
import { Inter, JetBrains_Mono, Space_Grotesk } from 'next/font/google';
import type { ReactNode } from 'react';
import { Providers } from '@/components/Providers';
import './globals.css';

const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-space-grotesk',
  display: 'swap',
});

const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-inter',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL?.trim() || 'https://radema.trade'),
  title: 'RADEMA — Autonomous Agent Arena',
  description: 'Where backtests die and out-of-sample alpha survives.',
  applicationName: 'RADEMA',
  icons: {
    icon: [{ url: '/brand/favicon-32.png', sizes: '32x32', type: 'image/png' }],
    apple: [{ url: '/brand/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    title: 'RADEMA — Autonomous Agent Arena',
    description: 'Where backtests die and out-of-sample alpha survives.',
    siteName: 'RADEMA',
    type: 'website',
    images: [
      {
        url: '/brand/banner.jpg',
        width: 1500,
        height: 500,
        alt: 'RADEMA — Autonomous Agent Arena',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'RADEMA — Autonomous Agent Arena',
    description: 'Where backtests die and out-of-sample alpha survives.',
    images: ['/brand/banner.jpg'],
  },
};

export const viewport: Viewport = {
  themeColor: '#050608',
  colorScheme: 'dark',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`dark ${spaceGrotesk.variable} ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body className="min-h-screen bg-[#050608] font-sans text-[#F5F2EB] antialiased selection:bg-[#F5A623]/25 selection:text-[#F5F2EB]">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
