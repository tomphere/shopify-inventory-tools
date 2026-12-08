import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve(process.cwd(), 'out');
const BASE_PATH = '/shopify-inventory-tools';
const SITE_URL = `https://tomphere.github.io${BASE_PATH}`;

const EXPECTED_CATEGORIES = [
  'csv-rescue',
  'bundles-multilocation',
  'financial-forecasting',
  'catalog-compliance',
];

const EXPECTED_SLUGS = [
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

function fail(msg) {
  console.error(`❌ VERIFY FAILED: ${msg}`);
  process.exit(1);
}

function assertFileExists(relPath) {
  const full = path.join(OUT_DIR, relPath);
  if (!fs.existsSync(full)) {
    fail(`Missing output file: out/${relPath}`);
  }
  return fs.readFileSync(full, 'utf8');
}

function checkStaticAssetReferences(html, label) {
  const regex = /(?:href|src)="(\/shopify-inventory-tools\/_next\/static\/[^"]+)"/g;
  let match;
  let checked = 0;
  while ((match = regex.exec(html)) !== null) {
    const cleanUrl = decodeURIComponent(match[1].split('?')[0].split('#')[0]);
    const assetUrlPath = cleanUrl.replace(BASE_PATH, '');
    const assetDiskPath = path.join(OUT_DIR, assetUrlPath.replace(/^\//, ''));
    if (!fs.existsSync(assetDiskPath)) {
      fail(`Broken static asset reference in ${label}: ${match[1]} -> missing ${assetDiskPath}`);
    }
    checked++;
  }
  if (checked === 0) {
    fail(`No /_next/static/ assets referenced in ${label}; verify basePath build!`);
  }
}

console.log('🔍 Verifying static Next.js export in ./out ...');

// 1. Core files
const homeHtml = assertFileExists('index.html');
const sitemapXml = assertFileExists('sitemap.xml');
const sitemapV2Xml = assertFileExists('sitemap-v2.xml');
const sitemapTxt = assertFileExists('sitemap.txt');
const robotsTxt = assertFileExists('robots.txt');
assertFileExists('.nojekyll');
assertFileExists('google4d70833c24660d95.html');
assertFileExists('favicon.svg');
assertFileExists('og-card.png');
assertFileExists('9f4c2a8e7b1d6053a9e24c8b1f7d3a6e.txt');

if (!homeHtml.includes('<h1')) {
  fail('Homepage out/index.html missing <h1>');
}
checkStaticAssetReferences(homeHtml, 'out/index.html');

// Ensure all 32 tool links are present in SSR homepage HTML
for (const slug of EXPECTED_SLUGS) {
  if (!homeHtml.includes(`/tools/${slug}/`)) {
    fail(`Homepage SSR HTML missing link to /tools/${slug}/`);
  }
}

// 2. Verify robots.txt & all sitemaps
if (!robotsTxt.includes(`${SITE_URL}/sitemap.xml`) || !robotsTxt.includes(`${SITE_URL}/sitemap.txt`)) {
  fail(`robots.txt missing sitemap URLs`);
}
if (!robotsTxt.includes('User-agent: OAI-SearchBot')) {
  fail(`robots.txt missing explicit OAI-SearchBot allow rule`);
}
for (const [label, body] of [
  ['sitemap.xml', sitemapXml],
  ['sitemap-v2.xml', sitemapV2Xml],
  ['sitemap.txt', sitemapTxt],
]) {
  if (!body.includes(`${SITE_URL}/`)) {
    fail(`${label} missing root URL ${SITE_URL}/`);
  }
}

// 3. Verify 4 category pages
for (const cat of EXPECTED_CATEGORIES) {
  const catHtml = assertFileExists(path.join('category', cat, 'index.html'));
  if (!catHtml.includes(`<link rel="canonical" href="${SITE_URL}/category/${cat}/"`)) {
    fail(`Category ${cat} missing canonical tag`);
  }
  if (!sitemapXml.includes(`${SITE_URL}/category/${cat}/`) || !sitemapTxt.includes(`${SITE_URL}/category/${cat}/`)) {
    fail(`sitemaps missing category ${cat}`);
  }
  checkStaticAssetReferences(catHtml, `category/${cat}/index.html`);
}

// 4. Verify all 32 tool pages
for (const slug of EXPECTED_SLUGS) {
  const html = assertFileExists(path.join('tools', slug, 'index.html'));

  if (!html.includes('<h1')) {
    fail(`Tool ${slug} missing <h1>`);
  }
  if (!html.includes(`<link rel="canonical" href="${SITE_URL}/tools/${slug}/"`)) {
    fail(`Tool ${slug} missing canonical link ${SITE_URL}/tools/${slug}/`);
  }
  if (!html.includes('property="og:title"') || !html.includes('property="og:description"') || !html.includes('property="og:image"')) {
    fail(`Tool ${slug} missing OpenGraph tags or og:image`);
  }
  if (
    !sitemapXml.includes(`${SITE_URL}/tools/${slug}/`) ||
    !sitemapV2Xml.includes(`${SITE_URL}/tools/${slug}/`) ||
    !sitemapTxt.includes(`${SITE_URL}/tools/${slug}/`)
  ) {
    fail(`sitemaps missing tool URL ${SITE_URL}/tools/${slug}/`);
  }

  // Parse all JSON-LD blocks on the tool page
  const ldRegex = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  const schemas = [];
  let ldMatch;
  while ((ldMatch = ldRegex.exec(html)) !== null) {
    const parsed = JSON.parse(ldMatch[1]);
    if (Array.isArray(parsed)) {
      schemas.push(...parsed);
    } else {
      schemas.push(parsed);
    }
  }

  const softwareApp = schemas.find((s) => s['@type'] === 'SoftwareApplication');
  if (!softwareApp || softwareApp?.offers?.price !== '0' || softwareApp?.offers?.priceCurrency !== 'USD') {
    fail(`Tool ${slug} missing valid SoftwareApplication ($0 USD) JSON-LD`);
  }

  const faqPage = schemas.find((s) => s['@type'] === 'FAQPage');
  if (!faqPage || !Array.isArray(faqPage.mainEntity) || faqPage.mainEntity.length !== 4) {
    fail(`Tool ${slug} missing FAQPage JSON-LD with 4 questions`);
  }

  checkStaticAssetReferences(html, `tools/${slug}/index.html`);
}

console.log(
  `✅ Verified static export: 1 homepage, ${EXPECTED_CATEGORIES.length} category pages, ${EXPECTED_SLUGS.length} tool pages, sitemap.xml, robots.txt, JSON-LD, and static assets!`,
);
