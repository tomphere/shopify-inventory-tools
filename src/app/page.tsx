import Link from 'next/link';
import { ArrowRight, CheckCircle2, Lock, ShieldAlert, Zap } from 'lucide-react';
import {
  CATEGORIES,
  SITE_NAME,
  SITE_URL,
  STOCKGUARD_PRODUCT_URL,
} from '@/lib/constants';
import { ALL_TOOL_CARD_ITEMS, CATEGORIES_WITH_TOOLS } from '@/tools';
import { CatalogExplorer } from '@/components/CatalogExplorer';
import { StockGuardCtaCard } from '@/components/StockGuardCtaCard';
import { SeoJsonLd } from '@/components/SeoJsonLd';

export default function HomePage() {
  const websiteSchema = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: SITE_NAME,
    url: `${SITE_URL}/`,
    description:
      '32 free client-side Shopify CSV rescue, bundle BOM, multi-location sync, and financial inventory calculators built by StockGuard.',
    publisher: {
      '@type': 'Organization',
      name: 'StockGuard',
      url: STOCKGUARD_PRODUCT_URL,
    },
  };

  const itemListSchema = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: '32 Free Shopify Inventory & CSV Rescue Micro-Tools',
    numberOfItems: ALL_TOOL_CARD_ITEMS.length,
    itemListElement: ALL_TOOL_CARD_ITEMS.map((tool, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: tool.title,
      url: `${SITE_URL}/tools/${tool.slug}/`,
    })),
  };

  return (
    <>
      <SeoJsonLd data={[websiteSchema, itemListSchema]} />

      {/* Hero Section */}
      <section className="border-b border-slate-200 bg-gradient-to-b from-slate-950 via-slate-900 to-emerald-950 text-white">
        <div className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8 lg:py-20">
          <div className="max-w-4xl space-y-6">
            <div className="flex flex-wrap items-center gap-2.5 text-xs font-semibold">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-3 py-1 text-emerald-300">
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                100% Browser-Only · Zero Uploads
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-500/15 px-3 py-1 text-amber-300">
                <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                &lt;50ms Instant Diagnostics
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-600 bg-slate-800 px-3 py-1 text-slate-200">
                32 Free Shopify Tools · No Login Required
              </span>
            </div>

            <h1 className="text-3xl font-extrabold tracking-tight text-white sm:text-5xl lg:text-5xl">
              Free Shopify Inventory, CSV Rescue &amp; Bundle Math Tools
            </h1>

            <p className="max-w-3xl text-base leading-relaxed text-slate-300 sm:text-lg">
              Catch supplier <code className="rounded bg-slate-800 px-1.5 py-0.5 text-emerald-300">&quot;N/A&quot;</code>{' '}
              zero-stock wipeouts before they hit production, fix Excel UTF-8 BOM &amp; semicolon
              corruption, compute true shared-component bundle stock, and model EOQ, ROP, and
              stockout revenue loss—100% locally in your browser.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                href="/tools/shopify-csv-zero-stock-checker/"
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-bold text-slate-950 shadow-sm transition-all hover:bg-emerald-400"
              >
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                <span>Check Supplier CSV Zero-Outs Now</span>
              </Link>
              <a
                href="#catalog"
                className="inline-flex items-center gap-2 rounded-xl border border-slate-600 bg-slate-800/70 px-5 py-3 text-sm font-semibold text-white transition-colors hover:border-slate-400 hover:bg-slate-800"
              >
                <span>Browse All 32 Free Tools</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* 4 Category Quick-Jump Cards */}
      <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {CATEGORIES_WITH_TOOLS.map((cat) => (
            <Link
              key={cat.id}
              href={`/category/${cat.id}/`}
              className="group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs transition-all hover:-translate-y-0.5 hover:border-emerald-300 hover:shadow-md"
            >
              <div>
                <span className="inline-flex rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
                  {cat.tools.length} Tools
                </span>
                <h2 className="mt-3 text-base font-bold text-slate-900 group-hover:text-emerald-700">
                  {cat.name}
                </h2>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-600">{cat.description}</p>
              </div>
              <span className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                Explore {cat.shortName} →
              </span>
            </Link>
          ))}
        </div>
      </section>

      {/* Searchable & Filterable 32-Tool Matrix */}
      <section id="catalog" className="mx-auto max-w-7xl px-4 pb-14 sm:px-6 lg:px-8">
        <div className="mb-6 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
              Complete 32-Tool Merchant Diagnostic Matrix
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Every tool includes a 1-click faulty Shopify sample CSV so you can test diagnostics in
              one second.
            </p>
          </div>
        </div>

        <CatalogExplorer tools={ALL_TOOL_CARD_ITEMS} />
      </section>

      {/* Why Merchants Upgrade to StockGuard */}
      <section className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 lg:px-8 space-y-8">
        <StockGuardCtaCard
          slug="homepage_banner"
          variant="banner"
          hook={{
            riskBadge: 'Zero-Write Safety Architecture',
            headline:
              'Manual CSV Auditing Saves Today. StockGuard Automates 24/7 Protection Forever.',
            body: 'Instead of checking every vendor feed manually before hitting Import, install StockGuard on Shopify. Start in the Forever Free $0 Sandbox Plan with unlimited Dry-Run simulations, a 20% Zero-Out Circuit Breaker, Immutable 1-Click Rollbacks, Shared-Component Bundle Sync, and Zero-Write Uninstall.',
            featureHighlight: 'Free $0 Sandbox · Starter $19 · Growth $39 · Pro $79/mo (14-Day Trial)',
          }}
        />

        <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8">
          <h2 className="text-xl font-bold text-slate-900">
            Why Shopify Merchants Trust These Privacy-First Diagnostic Tools
          </h2>
          <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-3">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 text-sm font-bold text-slate-900">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                <span>Zero Server Uploads or Data Retention</span>
              </div>
              <p className="text-sm leading-relaxed text-slate-600">
                Your supplier wholesale costs, SKU margins, vendor sheets, and customer order counts
                are parsed strictly inside browser JavaScript memory. Disconnect from Wi-Fi after
                loading a page and every tool still runs identically.
              </p>
            </div>
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 text-sm font-bold text-slate-900">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                <span>Built From Real Shopify Incident Patterns</span>
              </div>
              <p className="text-sm leading-relaxed text-slate-600">
                Each validator targets production headaches discussed daily on r/shopify: Excel
                turning UPC barcodes into scientific notation, Matrixify exports rejected by native
                import, European semicolon CSVs, and N/A cells zeroing out hero SKUs.
              </p>
            </div>
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 text-sm font-bold text-slate-900">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                <span>Direct Path to Automated Guardrails</span>
              </div>
              <p className="text-sm leading-relaxed text-slate-600">
                Download your cleaned CSV free with zero limits—or graduate to{' '}
                <a
                  href={STOCKGUARD_PRODUCT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold text-emerald-700 underline"
                >
                  StockGuard
                </a>{' '}
                for automated 20% circuit-breaker protection and 1-second rollback across{' '}
                {CATEGORIES.length} operational pillars.
              </p>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
