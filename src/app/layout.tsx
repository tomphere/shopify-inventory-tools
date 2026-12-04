import type { Metadata } from 'next';
import { SITE_NAME, SITE_URL } from '@/lib/constants';
import { Navbar } from '@/components/Navbar';
import { Footer } from '@/components/Footer';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL('https://tomphere.github.io'),
  title: {
    default: 'StockGuard Free Shopify Tools — 32 CSV Rescue, Bundle & Inventory Calculators',
    template: '%s',
  },
  description:
    '32 free, 100% browser-only Shopify inventory and CSV rescue tools: stop supplier N/A zero-out wipeouts, calculate shared-component bundle stock, forecast ROP/EOQ, and validate GTIN barcodes.',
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
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
        <Navbar />
        <main className="flex-1">{children}</main>
        <Footer />
      </body>
    </html>
  );
}
