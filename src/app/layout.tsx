import type { Metadata } from 'next';
import { BASE_PATH, OG_IMAGE_URL, SITE_NAME, SITE_URL } from '@/lib/constants';
import { Navbar } from '@/components/Navbar';
import { Footer } from '@/components/Footer';
import { AnalyticsScripts } from '@/components/AnalyticsScripts';
import './globals.css';

const GA_MEASUREMENT_ID = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID?.trim();

export const metadata: Metadata = {
  metadataBase: new URL('https://tomphere.github.io'),
  title: {
    default: 'StockGuard Free Shopify Tools — 32 CSV Rescue, Bundle & Inventory Calculators',
    template: '%s',
  },
  description:
    '32 free, 100% browser-only Shopify inventory and CSV rescue tools: stop supplier N/A zero-out wipeouts, calculate shared-component bundle stock, forecast ROP/EOQ, and validate GTIN barcodes.',
  icons: {
    icon: `${BASE_PATH}/favicon.svg`,
    shortcut: `${BASE_PATH}/favicon.svg`,
  },
  alternates: {
    canonical: `${SITE_URL}/`,
  },
  openGraph: {
    title: 'StockGuard Free Shopify Tools — 32 CSV Rescue, Bundle & Inventory Calculators',
    description:
      'Privacy-first client-side diagnostic suite for Shopify merchants. Zero uploads, <50ms diagnostics, instant clean CSV downloads.',
    url: `${SITE_URL}/`,
    siteName: SITE_NAME,
    type: 'website',
    images: [
      {
        url: OG_IMAGE_URL,
        width: 1200,
        height: 630,
        alt: 'StockGuard Free Shopify Inventory & CSV Rescue Tools',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'StockGuard Free Shopify Tools — 32 CSV Rescue, Bundle & Inventory Calculators',
    description:
      '32 free browser-only Shopify CSV validators, zero-stock wipeout checkers, bundle BOM & ROP/EOQ calculators.',
    images: [OG_IMAGE_URL],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        {GA_MEASUREMENT_ID && (
          <>
            <script
              async
              src={`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_MEASUREMENT_ID)}`}
            />
            <script
              dangerouslySetInnerHTML={{
                __html: `window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
window.gtag = gtag;
gtag('js', new Date());
gtag('config', '${GA_MEASUREMENT_ID}', { anonymize_ip: true });`,
              }}
            />
          </>
        )}
      </head>
      <body className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
        <AnalyticsScripts />
        <Navbar />
        <main className="flex-1">{children}</main>
        <Footer />
      </body>
    </html>
  );
}
