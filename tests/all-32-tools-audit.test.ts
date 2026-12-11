import { describe, expect, it } from 'vitest';
import { ALL_TOOLS, getToolBySlug } from '@/tools';
import { CATEGORIES, buildStockGuardUrl } from '@/lib/constants';
import { parseCsv } from '@/lib/csv';

const EXPECTED_SLUGS = [
  // Category 1: csv-rescue (10)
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
  // Category 2: bundles-multilocation (8)
  'shopify-bundle-bottleneck-calculator',
  'shared-component-oversell-simulator',
  'multi-location-safety-stock-allocator',
  'fulfillment-location-move-impact-calculator',
  'flash-sale-inventory-buffer-calculator',
  'master-child-sku-sync-ratio-calculator',
  'backorder-restock-eta-date-generator',
  'zero-out-circuit-breaker-threshold-tuner',
  // Category 3: financial-forecasting (8)
  'shopify-stockout-lost-revenue-calculator',
  'overselling-refund-chargeback-cost-estimator',
  'shopify-reorder-point-rop-calculator',
  'economic-order-quantity-eoq-shopify',
  'dead-stock-carrying-cost-calculator',
  'abc-inventory-classification-analyzer',
  'gmroi-gross-margin-inventory-return',
  'days-sales-of-inventory-dsi-calculator',
  // Category 4: catalog-compliance (6)
  'gtin-upc-ean-check-digit-validator',
  'shopify-sku-naming-convention-generator',
  'shopify-shipping-weight-unit-converter',
  'shopify-image-url-broken-link-syntax-checker',
  'shopify-seo-handle-slug-cleaner',
  'pre-uninstall-inventory-backup-checklist',
] as const;

describe('StockGuard 32-Tool Suite End-to-End Audit', () => {
  it('registers all 32 required unique slugs across the 4 categories', () => {
    expect(ALL_TOOLS).toHaveLength(32);
    const actualSlugs = ALL_TOOLS.map((t) => t.slug);
    expect(new Set(actualSlugs).size).toBe(32);
    for (const slug of EXPECTED_SLUGS) {
      expect(getToolBySlug(slug), `Missing tool slug: ${slug}`).toBeDefined();
    }
    expect(CATEGORIES).toHaveLength(4);
  });

  it.each(EXPECTED_SLUGS)(
    'executes %s cleanly on sampleData in <50ms with full SEO & conversion contracts',
    (slug) => {
      const tool = getToolBySlug(slug)!;
      expect(tool.seoTitle.length).toBeGreaterThan(20);
      expect(tool.metaDescription.length).toBeGreaterThan(60);
      expect(tool.seo.painPointParagraphs.length).toBeGreaterThanOrEqual(3);
      expect(tool.seo.howToSteps).toHaveLength(4);
      expect(tool.seo.faqs).toHaveLength(4);
      expect(tool.communityPlaybook.replyTemplate).toContain(`/tools/${slug}/`);

      const start = performance.now();
      const result = tool.run(tool.sampleData);
      const elapsed = performance.now() - start;

      expect(elapsed).toBeLessThan(50);
      expect(result.summaryMetrics).toHaveLength(4);
      expect(result.downloadableCsv.filename.endsWith('.csv')).toBe(true);
      expect(result.downloadableCsv.content.trim().length).toBeGreaterThan(20);
      expect(result.stockGuardHook.headline.length).toBeGreaterThan(10);
      expect(result.stockGuardHook.body.length).toBeGreaterThan(20);
      expect(buildStockGuardUrl(slug)).toBe(
        `https://apps.shopify.com/stockguard-5?utm_source=free_tools&utm_medium=seo&utm_campaign=${slug}`,
      );
    },
  );

  it('prevents N/A supplier zero-out wipeouts and detects >=20% circuit breaker risk', () => {
    const tool = getToolBySlug('shopify-csv-zero-stock-checker')!;
    const currentStoreCsv = [
      'SKU,Location,Available',
      'HERO-1,Main Warehouse,50',
      'HERO-2,Main Warehouse,35',
      'HERO-3,Main Warehouse,20',
      'HERO-4,Main Warehouse,15',
    ].join('\n');
    const supplierCsv = [
      'SKU,Available',
      'HERO-1,N/A',
      'HERO-2,0',
      'HERO-3,20',
      'HERO-4,15',
    ].join('\n');

    const res = tool.run({ currentStoreCsv, supplierCsv, breakerThresholdPct: 20 });
    expect(res.riskLevel).toBe('critical');
    const parsedOut = parseCsv(res.downloadableCsv.content);
    const hero1 = parsedOut.rows.find((r) => JSON.stringify(r).includes('HERO-1'));
    expect(hero1).toBeDefined();
    expect(JSON.stringify(hero1)).not.toContain('"0"');
  });

  it('computes exact floor((avail - buffer)/qty) bundle bottlenecks and UTF-8 semicolon repair', () => {
    const bundleTool = getToolBySlug('shopify-bundle-bottleneck-calculator')!;
    const res = bundleTool.run({
      componentStockCsv: 'Component SKU,Available Qty\nCOMP-A,21\nCOMP-B,10',
      bundleRecipeCsv:
        'Bundle SKU,Bundle Name,Component SKU,Qty Per Bundle,Current Listed Qty\nBND-1,Starter Kit,COMP-A,2,12\nBND-1,Starter Kit,COMP-B,1,12',
      safetyBuffer: 2,
    });
    // COMP-A => floor((21-2)/2) = 9, COMP-B => floor((10-2)/1) = 8 -> bottleneck 8
    expect(res.riskLevel).toBe('critical');
    expect(JSON.stringify(res.tablePreview)).toContain('COMP-B');
    expect(JSON.stringify(res.tablePreview)).toContain('8');

    const bomTool = getToolBySlug('shopify-csv-utf8-bom-encoding-fixer')!;
    const bomRes = bomTool.run({
      rawCsv: '\uFEFFHandle;Title;Variant Price\ncafe-mug;CafÃ© Mug â€“ Ceramic;19.99',
      targetBom: 'strip_utf8',
    });
    expect(bomRes.downloadableCsv.content.startsWith('\uFEFF')).toBe(false);
    expect(bomRes.downloadableCsv.content).toContain('Café Mug – Ceramic');
    expect(bomRes.downloadableCsv.content).toContain('Handle,Title,Variant Price');
  });
});
