'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Menu, ShieldCheck, X } from 'lucide-react';
import { buildStockGuardUrl } from '@/lib/constants';
import type { CategoryId } from '@/lib/types';

interface NavCategoryLink {
  id: CategoryId;
  label: string;
  href: string;
}

const NAV_CATEGORIES: NavCategoryLink[] = [
  { id: 'csv-rescue', label: 'CSV Rescue', href: '/category/csv-rescue/' },
  {
    id: 'bundles-multilocation',
    label: 'Bundles & Locations',
    href: '/category/bundles-multilocation/',
  },
  {
    id: 'financial-forecasting',
    label: 'Financial & ROP',
    href: '/category/financial-forecasting/',
  },
  {
    id: 'catalog-compliance',
    label: 'Catalog & Barcodes',
    href: '/category/catalog-compliance/',
  },
];

export function Navbar() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/85">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="group flex items-center gap-2.5 text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 rounded-lg"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white shadow-sm ring-1 ring-emerald-700/15 transition-colors group-hover:bg-emerald-700">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </span>
          <span className="flex flex-col leading-tight">
            <span className="text-base font-bold tracking-tight text-slate-900">
              StockGuard
            </span>
            <span className="text-[11px] font-medium text-emerald-700">
              Free Shopify Tools
            </span>
          </span>
        </Link>

        <nav
          aria-label="Tool categories"
          className="hidden items-center gap-1 lg:flex"
        >
          {NAV_CATEGORIES.map((cat) => (
            <Link
              key={cat.id}
              href={cat.href}
              className="rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-emerald-50 hover:text-emerald-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              {cat.label}
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-2.5">
          <a
            href={buildStockGuardUrl('navbar')}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition-all hover:bg-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
          >
            Free $0 Sandbox
          </a>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-expanded={mobileMenuOpen}
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 lg:hidden"
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {mobileMenuOpen && (
        <nav
          aria-label="Mobile tool categories"
          className="border-t border-slate-200 bg-slate-50/90 px-4 py-3 lg:hidden"
        >
          <div className="flex flex-col gap-1">
            {NAV_CATEGORIES.map((cat) => (
              <Link
                key={cat.id}
                href={cat.href}
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg px-3 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-emerald-100/70 hover:text-emerald-900"
              >
                {cat.label}
              </Link>
            ))}
          </div>
        </nav>
      )}
    </header>
  );
}

export default Navbar;
