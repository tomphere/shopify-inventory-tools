import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve(process.cwd(), 'out');
const SITE_URL = 'https://tomphere.github.io/shopify-inventory-tools';
const LASTMOD = '2026-12-04';

const CATEGORIES = [
  'csv-rescue',
  'bundles-multilocation',
  'financial-forecasting',
  'catalog-compliance',
];

const SLUGS = [
  'shopify-csv-zero-stock-checker',
  'shopify-inventory-csv-validator',
  'supplier-feed-na-blank-sanitizer',
  'shopify-csv-utf8-bom-encoding-fixer',
  'shopify-duplicate-sku-barcode-finder',
  'shopify-product-csv-diff-viewer',
  'matrixify-to-shopify-native-csv-mapper',
  'shopify-variant-option-limit-checker',
  'shopify-bulk-price-compare-at-validator',
  'shopify-unmapped-supplier-sku-matcher',
  'shopify-bundle-bottleneck-calculator',
  'shared-component-oversell-simulator',
  'multi-location-safety-stock-allocator',
  'fulfillment-location-move-impact-calculator',
  'flash-sale-inventory-buffer-calculator',
  'master-child-sku-sync-ratio-calculator',
  'backorder-restock-eta-date-generator',
  'zero-out-circuit-breaker-threshold-tuner',
  'shopify-stockout-lost-revenue-calculator',
  'overselling-refund-chargeback-cost-estimator',
  'shopify-reorder-point-rop-calculator',
  'economic-order-quantity-eoq-shopify',
  'dead-stock-carrying-cost-calculator',
  'abc-inventory-classification-analyzer',
  'gmroi-gross-margin-inventory-return',
  'days-sales-of-inventory-dsi-calculator',
  'gtin-upc-ean-check-digit-validator',
  'shopify-sku-naming-convention-generator',
  'shopify-shipping-weight-unit-converter',
  'shopify-image-url-broken-link-syntax-checker',
  'shopify-seo-handle-slug-cleaner',
  'pre-uninstall-inventory-backup-checklist',
];

const urls = [
  `${SITE_URL}/`,
  ...CATEGORIES.map((c) => `${SITE_URL}/category/${c}/`),
  ...SLUGS.map((s) => `${SITE_URL}/tools/${s}/`),
];

const xmlEntries = urls
  .map(
    (u) => `  <url>\n    <loc>${u}</loc>\n    <lastmod>${LASTMOD}</lastmod>\n  </url>`,
  )
  .join('\n');

const xmlContent = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${xmlEntries}\n</urlset>\n`;
const txtContent = `${urls.join('\n')}\n`;

fs.writeFileSync(path.join(OUT_DIR, 'sitemap.xml'), xmlContent, 'utf8');
fs.writeFileSync(path.join(OUT_DIR, 'sitemap-v2.xml'), xmlContent, 'utf8');
fs.writeFileSync(path.join(OUT_DIR, 'sitemap.txt'), txtContent, 'utf8');

console.log(
  `🗺️  Generated sitemap.xml, sitemap-v2.xml, and sitemap.txt (${urls.length} canonical URLs).`,
);
