import Link from 'next/link';
import { ExternalLink, Mail, ShieldCheck } from 'lucide-react';
import {
  CATEGORIES,
  CONTACT_EMAIL,
  STOCKGUARD_PRODUCT_URL,
  STOCKGUARD_SUPPORT_URL,
  buildStockGuardUrl,
} from '@/lib/constants';

export function Footer() {
  return (
    <footer className="border-t border-slate-200 bg-slate-950 text-slate-300">
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8 lg:py-16">
        <div className="grid grid-cols-1 gap-10 md:grid-cols-2 lg:grid-cols-4">
          {/* Column 1: Brand Mission */}
          <div className="space-y-4">
            <Link
              href="/"
              className="inline-flex items-center gap-2.5 text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded-lg"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-600 text-white">
                <ShieldCheck className="h-5 w-5" aria-hidden="true" />
              </span>
              <span className="text-base font-bold tracking-tight">
                StockGuard Free Tools
              </span>
            </Link>
            <p className="text-sm font-medium leading-relaxed text-emerald-400">
              100% Client-Side Browser Processing · Zero Server Uploads · &lt;50ms Diagnostics
            </p>
            <p className="text-sm leading-relaxed text-slate-400">
              Every CSV audit, bundle simulation, and inventory calculation runs strictly in your
              browser memory. Your supplier prices, SKUs, and stock levels never leave your device.
            </p>
          </div>

          {/* Column 2: Categories */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
              Free Tool Categories
            </h3>
            <ul className="mt-4 space-y-2.5 text-sm">
              <li>
                <Link
                  href="/"
                  className="text-slate-300 transition-colors hover:text-emerald-400"
                >
                  All 32 Free Shopify Tools
                </Link>
              </li>
              {CATEGORIES.map((category) => (
                <li key={category.id}>
                  <Link
                    href={`/category/${category.id}/`}
                    className="text-slate-300 transition-colors hover:text-emerald-400"
                  >
                    {category.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Column 3: StockGuard Platform */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
              StockGuard Platform
            </h3>
            <ul className="mt-4 space-y-2.5 text-sm">
              <li>
                <a
                  href={STOCKGUARD_PRODUCT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-slate-300 transition-colors hover:text-emerald-400"
                >
                  <span>StockGuard Product Overview</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </li>
              <li>
                <a
                  href={STOCKGUARD_SUPPORT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-slate-300 transition-colors hover:text-emerald-400"
                >
                  <span>StockGuard Support &amp; Docs</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </li>
              <li>
                <a
                  href={buildStockGuardUrl('footer')}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-medium text-emerald-400 transition-colors hover:text-emerald-300"
                >
                  <span>Launch Free $0 Sandbox Plan</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </li>
              <li className="pt-1 text-xs leading-relaxed text-slate-400">
                Built-in 20% Zero-Out Circuit Breaker, 1-Click Rollback, Shared-Component Bundle
                Sync &amp; Zero-Write Uninstall Policy.
              </li>
            </ul>
          </div>

          {/* Column 4: Support & Pricing */}
          <div className="space-y-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
              Support &amp; Transparent Pricing
            </h3>
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-2.5">
              <p className="text-xs font-semibold text-emerald-400">
                Free $0 Sandbox · Starter $19/mo · Growth $39/mo · Pro $79/mo · 14-Day Free Trial
              </p>
              <p className="text-xs leading-relaxed text-slate-400">
                Start in dry-run sandbox mode with zero writes to your live store until you are
                ready to automate.
              </p>
              <a
                href={buildStockGuardUrl('footer_pricing')}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex w-full items-center justify-center rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500"
              >
                Start Free $0 Sandbox →
              </a>
            </div>
            <div className="text-sm">
              <span className="block text-xs uppercase tracking-wider text-slate-500">
                Merchant Support
              </span>
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="mt-1 inline-flex items-center gap-1.5 text-slate-300 transition-colors hover:text-emerald-400"
              >
                <Mail className="h-4 w-4 shrink-0 text-emerald-500" aria-hidden="true" />
                <span>{CONTACT_EMAIL}</span>
              </a>
            </div>
          </div>
        </div>

        <div className="mt-12 flex flex-col items-start justify-between gap-3 border-t border-slate-800 pt-6 text-xs text-slate-500 sm:flex-row sm:items-center">
          <p>
            © {new Date().getFullYear()} StockGuard. Free Shopify CSV, Bundle &amp; Inventory
            Diagnostic Suite.
          </p>
          <p>
            Independent utility toolkit for Shopify merchants. Not affiliated with Shopify Inc.
          </p>
        </div>
      </div>
    </footer>
  );
}

export default Footer;
