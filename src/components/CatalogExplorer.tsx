'use client';

import { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { CATEGORY_MAP } from '@/lib/constants';
import type { CategoryId } from '@/lib/types';
import { ToolCard, type ToolCardItem } from './ToolCard';

export interface CatalogExplorerProps {
  tools: ToolCardItem[];
}

type CategoryFilter = 'all' | CategoryId;

const CATEGORY_TABS: { id: CategoryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'csv-rescue', label: 'CSV Rescue' },
  { id: 'bundles-multilocation', label: 'Bundles & Locations' },
  { id: 'financial-forecasting', label: 'Financial & ROP' },
  { id: 'catalog-compliance', label: 'Catalog & Barcodes' },
];

export function CatalogExplorer({ tools }: CatalogExplorerProps) {
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<CategoryFilter>('all');

  const categoryCounts = useMemo(() => {
    const counts: Record<CategoryFilter, number> = {
      all: tools.length,
      'csv-rescue': 0,
      'bundles-multilocation': 0,
      'financial-forecasting': 0,
      'catalog-compliance': 0,
    };

    for (const tool of tools) {
      counts[tool.category] = (counts[tool.category] ?? 0) + 1;
    }

    return counts;
  }, [tools]);

  const filteredTools = useMemo(() => {
    const trimmed = query.trim().toLowerCase();

    return tools.filter((tool) => {
      if (activeCategory !== 'all' && tool.category !== activeCategory) {
        return false;
      }

      if (!trimmed) {
        return true;
      }

      const categoryInfo = CATEGORY_MAP[tool.category];
      const searchable = [
        tool.title,
        tool.shortName,
        tool.subtitle,
        tool.badge,
        tool.slug,
        categoryInfo?.name ?? '',
        categoryInfo?.shortName ?? '',
      ]
        .join(' ')
        .toLowerCase();

      return searchable.includes(trimmed);
    });
  }, [tools, activeCategory, query]);

  const hasActiveFilters = query.trim().length > 0 || activeCategory !== 'all';

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-col gap-4">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search Shopify inventory and CSV tools"
              placeholder="Search 32 tools by symptom: N/A, UTF-8 BOM, EOQ, GTIN, Bundle BOM, Matrixify..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-3 pl-10 pr-10 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-emerald-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            />
            {query.length > 0 && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search query"
                className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="group"
              aria-label="Filter tools by category"
              className="flex flex-wrap items-center gap-2"
            >
              {CATEGORY_TABS.map((tab) => {
                const isActive = activeCategory === tab.id;
                const count = categoryCounts[tab.id] ?? 0;

                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => setActiveCategory(tab.id)}
                    className={
                      isActive
                        ? 'inline-flex items-center rounded-full bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors'
                        : 'inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800'
                    }
                  >
                    {tab.label} ({count})
                  </button>
                );
              })}
            </div>

            <p className="text-xs font-medium text-slate-500">
              Showing {filteredTools.length} of {tools.length} browser tools
            </p>
          </div>
        </div>
      </div>

      {filteredTools.length > 0 ? (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {filteredTools.map((tool) => (
            <ToolCard key={tool.slug} tool={tool} />
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-6 py-12 text-center">
          <p className="text-base font-semibold text-slate-900">
            No matching Shopify tools found
          </p>
          <p className="mt-1.5 text-sm text-slate-600">
            Try searching by error or workflow like &ldquo;N/A&rdquo;, &ldquo;BOM&rdquo;,
            &ldquo;Matrixify&rdquo;, &ldquo;GTIN&rdquo;, or &ldquo;ROP&rdquo;.
          </p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setActiveCategory('all');
              }}
              className="mt-4 inline-flex items-center rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-700"
            >
              Reset all filters
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default CatalogExplorer;
