import type { CategoryInfo } from './types';

export const SITE_URL = 'https://tomphere.github.io/shopify-inventory-tools';
export const BASE_PATH = '/shopify-inventory-tools';
export const OG_IMAGE_URL = `${SITE_URL}/og-card.png`;
export const STOCKGUARD_PRODUCT_URL = 'https://stockguard.fly.dev/product';
export const STOCKGUARD_SITE_URL = STOCKGUARD_PRODUCT_URL;
export const STOCKGUARD_SUPPORT_URL = 'https://stockguard.fly.dev/support';
export const CONTACT_EMAIL = 'hello.blueoceanstar@gmail.com';
export const SITE_NAME = 'StockGuard Free Shopify Tools';

export function buildStockGuardUrl(campaignSlug: string, utmContent?: string): string {
  const base = `${STOCKGUARD_PRODUCT_URL}?utm_source=free_tools&utm_medium=seo&utm_campaign=${encodeURIComponent(
    campaignSlug,
  )}`;
  return utmContent ? `${base}&utm_content=${encodeURIComponent(utmContent)}` : base;
}

export const STOCKGUARD_PROOFS = [
  'Free $0 Sandbox Plan Forever (Unlimited Dry-Run Previews)',
  '20% Zero-Out Circuit Breaker (Blocks Supplier N/A & Blank Wipeouts)',
  'Immutable Pre-Sync Snapshots & 1-Click Rollback + Zero-Write Uninstall',
  'Real-Time Shared-Component Bundle Sync & Multi-Location Move Restock (Starter $19 · Growth $39 · Pro $79/mo · 14-Day Free Trial)',
] as const;

export const CATEGORIES: CategoryInfo[] = [
  {
    id: 'csv-rescue',
    name: 'CSV Import & Zero-Out Rescue',
    shortName: 'CSV Rescue',
    description:
      'Prevent catastrophic zero-stock wipeouts, fix UTF-8 BOM mojibake, sanitize supplier "N/A" blanks, map Matrixify exports, and audit prices or variants before importing into Shopify.',
    seoTitle: 'Free Shopify CSV Import & Inventory Rescue Tools | StockGuard',
    metaDescription:
      '10 free browser-based Shopify CSV validators, zero-stock wipeout checkers, N/A sanitizers, UTF-8 BOM fixers, duplicate SKU finders, and price audit tools. Zero server uploads.',
    heroBadge: '10 Free CSV Rescue Tools',
  },
  {
    id: 'bundles-multilocation',
    name: 'Bundle BOM & Multi-Location Sync',
    shortName: 'Bundles & Locations',
    description:
      'Calculate true sellable bundle inventory across shared components, simulate flash-sale oversell windows, allocate multi-warehouse safety stock, and reconcile fulfillment location moves.',
    seoTitle: 'Free Shopify Bundle BOM & Multi-Location Inventory Calculators | StockGuard',
    metaDescription:
      '8 free Shopify calculators for shared-component bundle bottlenecks, case-pack master/child SKUs, multi-location safety stock allocation, and fulfillment move reconciliation.',
    heroBadge: '8 Free Bundle & Location Tools',
  },
  {
    id: 'financial-forecasting',
    name: 'Inventory Turnover, Stockout Cost & ROP/EOQ',
    shortName: 'Financial & Forecasting',
    description:
      'Quantify daily lost margin from accidental stockouts, estimate overselling refund and chargeback penalties, optimize Reorder Points (ROP), EOQ, ABC Pareto tiers, GMROI, and DSI.',
    seoTitle: 'Free Shopify Stockout Cost, ROP, EOQ & ABC Inventory Calculators | StockGuard',
    metaDescription:
      '8 free Shopify financial & supply chain calculators: stockout revenue loss, oversell chargeback fees, reorder point (ROP), EOQ, dead-stock carrying cost, ABC Pareto, GMROI & DSI.',
    heroBadge: '8 Free Financial & ROP Tools',
  },
  {
    id: 'catalog-compliance',
    name: 'Catalog Compliance, GTIN & Shipping Data',
    shortName: 'Catalog & Barcodes',
    description:
      'Batch-validate GS1 UPC/EAN-13 check digits, standardize Shopify SKU naming conventions, convert shipping weight units, verify image URLs, clean SEO handles with 301 redirects, and back up inventory before uninstalling apps.',
    seoTitle: 'Free Shopify Barcode GTIN Validator, SKU Generator & Catalog Cleaners | StockGuard',
    metaDescription:
      '6 free Shopify catalog hygiene tools: batch UPC/EAN check-digit validator, SKU naming generator, weight unit converter, image URL syntax checker, SEO handle cleaner & pre-uninstall backup checklist.',
    heroBadge: '6 Free Catalog & Compliance Tools',
  },
];

export const CATEGORY_MAP: Record<string, CategoryInfo> = Object.fromEntries(
  CATEGORIES.map((c) => [c.id, c]),
);
