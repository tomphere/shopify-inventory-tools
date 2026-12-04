import { describe, expect, it } from 'vitest';
import { csvRescueToolsB } from '@/tools/csv-rescue-b';
import { parseCsv } from '@/lib/csv';
import type { ToolDefinition } from '@/lib/types';

function getTool(slug: string): ToolDefinition {
  const found = csvRescueToolsB.find((t) => t.slug === slug);
  if (!found) {
    throw new Error(`Missing tool for slug: ${slug}`);
  }
  return found;
}

describe('csvRescueToolsB registry & contract compliance', () => {
  it('exports the exact 5 tools in the required order', () => {
    expect(csvRescueToolsB.map((t) => t.slug)).toEqual([
      'shopify-product-csv-diff-viewer',
      'matrixify-to-shopify-native-csv-mapper',
      'shopify-variant-option-limit-checker',
      'shopify-bulk-price-compare-at-validator',
      'shopify-unmapped-supplier-sku-matcher',
    ]);
  });

  it('satisfies SEO, StockGuard hook, playbook, and sample diagnostics contracts for all 5 tools', () => {
    for (const tool of csvRescueToolsB) {
      expect(tool.category).toBe('csv-rescue');
      expect(tool.seo.painPointHeadline.length).toBeGreaterThan(10);
      expect(tool.seo.painPointParagraphs).toHaveLength(3);
      for (const p of tool.seo.painPointParagraphs) {
        expect(p.length).toBeGreaterThan(80);
      }
      expect(tool.seo.howToSteps).toHaveLength(4);
      expect(tool.seo.technicalNotes.length).toBeGreaterThanOrEqual(3);
      expect(tool.seo.technicalNotes.length).toBeLessThanOrEqual(4);
      expect(tool.seo.faqs).toHaveLength(4);

      expect(tool.communityPlaybook.targetCommunities.length).toBeGreaterThan(0);
      expect(tool.communityPlaybook.searchTriggers.length).toBeGreaterThan(0);
      expect(tool.communityPlaybook.replyTemplate).toContain(
        `https://tomphere.github.io/shopify-inventory-tools/tools/${tool.slug}/`,
      );
      expect(tool.communityPlaybook.replyTemplate.toLowerCase()).toContain('sandbox');

      // Sample faulty data must trigger clear diagnostics
      const sampleRes = tool.run(tool.sampleData);
      expect(sampleRes.summaryMetrics).toHaveLength(4);
      expect(sampleRes.issues.length).toBeGreaterThan(0);
      expect(['critical', 'warning']).toContain(sampleRes.riskLevel);
      expect(sampleRes.tablePreview).toBeDefined();
      expect(sampleRes.tablePreview!.rows.length).toBeGreaterThan(0);
      for (const row of sampleRes.tablePreview!.rows) {
        expect(row).toHaveLength(sampleRes.tablePreview!.headers.length);
      }
      expect(sampleRes.downloadableCsv.content.trim().length).toBeGreaterThan(0);
      expect(sampleRes.stockGuardHook.headline.length).toBeGreaterThan(5);
      expect(sampleRes.stockGuardHook.body).toContain('StockGuard');

      // Empty & malformed inputs never throw and still return 4 metrics + non-empty CSV
      const emptyRes = tool.run({});
      expect(emptyRes.summaryMetrics).toHaveLength(4);
      expect(emptyRes.downloadableCsv.content.trim().length).toBeGreaterThan(0);

      const headerOnlyRes = tool.run(
        Object.fromEntries(
          tool.inputs
            .filter((i) => i.type === 'csv')
            .map((i) => [i.id, 'Handle,Title,Variant SKU\n']),
        ),
      );
      expect(headerOnlyRes.summaryMetrics).toHaveLength(4);
      expect(headerOnlyRes.downloadableCsv.content.trim().length).toBeGreaterThan(0);
    }
  });
});

describe('Tool 6: shopify-product-csv-diff-viewer', () => {
  const tool = getTool('shopify-product-csv-diff-viewer');

  it('flags severe price drops, $0 drops, active->draft, zeroed/large stock drops, added & deleted SKUs, and Handle+Option fallback', () => {
    const res = tool.run(tool.sampleData);
    expect(res.riskLevel).toBe('critical');

    const issueKeys = res.issues.map((i) => i.itemKey);
    expect(issueKeys).toContain('TSH-BLK-M'); // -50% price drop
    expect(issueKeys).toContain('HDY-NVY-L'); // $0.00 giveaway drop
    expect(issueKeys).toContain('CAP-OLV-OS'); // zeroed stock
    expect(issueKeys).toContain('BAG-TAN-OS'); // -70% stock drop
    expect(issueKeys).toContain('JKT-CHR-S'); // active -> draft
    expect(issueKeys).toContain('SOCK-WHT-M'); // deleted SKU
    expect(issueKeys).toContain('MUG-CER-12'); // added SKU
    expect(issueKeys).toContain('vintage-poster | 18x24 | Matte'); // fallback key

    const csv = parseCsv(res.downloadableCsv.content);
    expect(csv.rows.length).toBeGreaterThanOrEqual(8);
    expect(csv.headers).toContain('Change Type');
    expect(csv.headers).toContain('Price Change %');
  });

  it('respects custom priceDropAlertPct threshold', () => {
    const oldCsv = 'Variant SKU,Variant Price,Variant Inventory Qty,Status\nSKU-A,100.00,50,active';
    const newCsv = 'Variant SKU,Variant Price,Variant Inventory Qty,Status\nSKU-A,75.00,50,active';

    const strictRes = tool.run({ oldCsv, newCsv, priceDropAlertPct: 20 });
    expect(strictRes.riskLevel).toBe('critical');
    expect(strictRes.issues.some((i) => i.scope === 'Severe Price Drop')).toBe(true);

    const relaxedRes = tool.run({ oldCsv, newCsv, priceDropAlertPct: 30 });
    expect(relaxedRes.riskLevel).toBe('healthy');
    expect(relaxedRes.issues).toHaveLength(0);
  });

  it('returns healthy and empty issues when Old and New CSVs are identical, while ignoring image-only rows', () => {
    const csv = [
      'Handle,Title,Option1 Value,Variant SKU,Variant Price,Variant Inventory Qty,Status,Image Src',
      'shirt-1,Linen Shirt,Small,SHIRT-S,48.00,25,active,https://cdn.example.com/1.jpg',
      'shirt-1,,,,,,,https://cdn.example.com/2.jpg',
    ].join('\n');

    const res = tool.run({ oldCsv: csv, newCsv: csv, priceDropAlertPct: 20 });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toEqual([]);
    const parsedOut = parseCsv(res.downloadableCsv.content);
    expect(parsedOut.rows).toHaveLength(1);
    expect(parsedOut.rows[0]['Change Type']).toBe('Unchanged');
  });

  it('disambiguates multi-location inventory CSVs sharing the same SKU across locations and handles semicolon BOM CSVs', () => {
    const oldCsv =
      '\uFEFFSKU;Location;Available\nITEM-1;Warehouse A;40\nITEM-1;Warehouse B;15';
    const newCsv =
      'SKU;Location;Available\nITEM-1;Warehouse A;0\nITEM-1;Warehouse B;15';

    const res = tool.run({ oldCsv, newCsv, priceDropAlertPct: 20 });
    expect(res.riskLevel).toBe('critical');
    expect(res.issues).toHaveLength(1);
    expect(res.issues[0].itemKey).toBe('ITEM-1 @ Warehouse A');
  });
});

describe('Tool 7: matrixify-to-shopify-native-csv-mapper', () => {
  const tool = getTool('matrixify-to-shopify-native-csv-mapper');

  it('strips Matrixify system/metafield columns, excludes DELETE rows, and unpivots locations in shopify_inventory mode', () => {
    const res = tool.run(tool.sampleData);
    expect(res.riskLevel).toBe('critical');
    expect(res.issues.some((i) => i.scope === 'Matrixify DELETE Command')).toBe(true);
    expect(res.issues.some((i) => i.scope === 'Unsupported Columns Stripped')).toBe(true);

    // Output must NOT have BOM or Matrixify headers
    expect(res.downloadableCsv.content.startsWith('\uFEFF')).toBe(false);
    const out = parseCsv(res.downloadableCsv.content);
    expect(out.headers).toEqual([
      'Handle',
      'Title',
      'Option1 Name',
      'Option1 Value',
      'Option2 Name',
      'Option2 Value',
      'Option3 Name',
      'Option3 Value',
      'SKU',
      'Location',
      'Available',
    ]);

    // 3 surviving rows * 2 locations = 6 rows (HAT-STR-OS had Variant Command = DELETE so excluded)
    expect(out.rows).toHaveLength(6);
    expect(out.rows.some((r) => r.SKU === 'HAT-STR-OS')).toBe(false);
    expect(out.rows.find((r) => r.SKU === 'LIN-SND-M' && r.Location === 'Main Warehouse')?.Available).toBe('42');
    expect(out.rows.find((r) => r.SKU === 'LIN-SND-M' && r.Location === 'West Coast 3PL')?.Available).toBe('20');
  });

  it('remaps Body HTML, Variant Weight, Status, and strips multi-location columns in shopify_product mode', () => {
    const res = tool.run({
      ...tool.sampleData,
      targetMode: 'shopify_product',
      defaultLocation: 'Main Warehouse',
    });

    const out = parseCsv(res.downloadableCsv.content);
    expect(out.headers).toContain('Body (HTML)');
    expect(out.headers).toContain('Variant Grams');
    expect(out.headers).toContain('Cost per item');
    expect(out.headers).not.toContain('ID');
    expect(out.headers).not.toContain('Command');
    expect(out.headers).not.toContain('Variant Command');
    expect(out.headers.some((h) => h.startsWith('Metafield:'))).toBe(false);
    expect(out.headers.some((h) => h.startsWith('Inventory Available:'))).toBe(false);

    // 3 surviving rows (DELETE row excluded)
    expect(out.rows).toHaveLength(3);
    const shirt = out.rows.find((r) => r['Variant SKU'] === 'LIN-SND-M');
    expect(shirt?.['Body (HTML)']).toBe('<p>Breathable summer linen.</p>');
    expect(shirt?.['Variant Grams']).toBe('320'); // 0.32 kg -> 320 g
    expect(shirt?.Status).toBe('active'); // Active -> active
  });

  it('falls back to defaultLocation when Matrixify CSV lacks Inventory Available columns', () => {
    const simpleCsv =
      'Handle,Title,Variant SKU,Variant Inventory Qty\nbasic-tee,Basic Tee,TEE-01,19';
    const res = tool.run({
      matrixifyCsv: simpleCsv,
      targetMode: 'shopify_inventory',
      defaultLocation: 'Austin Fulfillment',
    });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toEqual([]);
    const out = parseCsv(res.downloadableCsv.content);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0].Location).toBe('Austin Fulfillment');
    expect(out.rows[0].Available).toBe('19');
  });
});

describe('Tool 8: shopify-variant-option-limit-checker', () => {
  const tool = getTool('shopify-variant-option-limit-checker');

  it('detects >100 variants, Option4 violations, duplicate combos, orphan Option1 rows, and blank parent Titles', () => {
    const res = tool.run(tool.sampleData);
    expect(res.riskLevel).toBe('critical');

    const scopes = res.issues.map((i) => i.scope);
    expect(scopes).toContain('Variant Cap (>100)');
    expect(scopes).toContain('3-Option Limit Violation');
    expect(scopes).toContain('Duplicate Variant Combo');
    expect(scopes).toContain('Orphan Option1 Value');
    expect(scopes).toContain('Blank Parent Title');

    const out = parseCsv(res.downloadableCsv.content);
    expect(out.headers).not.toContain('Option4 Name');
    expect(out.headers).not.toContain('Option4 Value');

    // Blank parent Title on ceramic-pour-over-set should be auto-humanized
    const pourOverFirst = out.rows.find((r) => r['Variant SKU'] === 'POUR-WHT-01');
    expect(pourOverFirst?.Title).toBe('Ceramic Pour Over Set');

    // Option4 values on travel-duffel-pack should be merged into Option3 Value
    const duffelLeather = out.rows.find((r) => r['Variant SKU'] === 'DUF-45-OLV-LTH');
    expect(duffelLeather?.['Option3 Value']).toContain('Padded Leather');

    // Orphan Option1 Value filled
    const orphanRow = out.rows.find((r) => r['Variant SKU'] === 'BNE-CHR-ORPHAN');
    expect(orphanRow?.['Option1 Value']).toBeTruthy();
  });

  it('honors custom variantCap and ignores auxiliary image gallery rows', () => {
    const csv = [
      'Handle,Title,Option1 Name,Option1 Value,Variant SKU,Variant Price,Image Src',
      'tote-bag,Canvas Tote,Color,Natural,TOTE-NAT,35.00,https://cdn.example.com/1.jpg',
      'tote-bag,,,,,,https://cdn.example.com/2.jpg',
      'tote-bag,,,,,,https://cdn.example.com/3.jpg',
      'tote-bag,,Color,Black,TOTE-BLK,35.00,',
      'tote-bag,,Color,Olive,TOTE-OLV,35.00,',
    ].join('\n');

    // 3 variants + 2 image rows: with cap 3 -> healthy!
    const okRes = tool.run({ productCsv: csv, variantCap: 3 });
    expect(okRes.riskLevel).toBe('healthy');
    expect(okRes.issues).toEqual([]);

    // With cap 2 -> critical!
    const overRes = tool.run({ productCsv: csv, variantCap: 2 });
    expect(overRes.riskLevel).toBe('critical');
    expect(overRes.issues.some((i) => i.scope === 'Variant Cap (>2)')).toBe(true);
  });
});

describe('Tool 9: shopify-bulk-price-compare-at-validator', () => {
  const tool = getTool('shopify-bulk-price-compare-at-validator');

  it('catches inverted pricing, $0 traps, below-minSafePrice, negative prices, and extreme discounts', () => {
    const res = tool.run(tool.sampleData);
    expect(res.riskLevel).toBe('critical');

    const scopes = res.issues.map((i) => i.scope);
    expect(scopes).toContain('Inverted Compare-At Pricing');
    expect(scopes).toContain('$0.00 Giveaway Trap');
    expect(scopes).toContain('Below Min Safe Price');
    expect(scopes).toContain('Negative Price');
    expect(scopes).toContain('Extreme Discount Typo');
    expect(scopes).toContain('Equal Compare-At Price');

    const out = parseCsv(res.downloadableCsv.content);
    // Inverted Compare At (145 > 120) must be cleared
    const boot = out.rows.find((r) => r['Variant SKU'] === 'BOOT-BRN-9');
    expect(boot?.['Variant Price']).toBe('145.00');
    expect(boot?.['Variant Compare At Price']).toBe('');

    // Equal Compare At (48 === 48) must be cleared
    const polo = out.rows.find((r) => r['Variant SKU'] === 'PLO-NVY-L');
    expect(polo?.['Variant Compare At Price']).toBe('');

    // $0.00 trap must be preserved & flagged
    const sweater = out.rows.find((r) => r['Variant SKU'] === 'SWT-OAT-M');
    expect(sweater?.['Variant Price']).toBe('0.00');
    expect(sweater?.['Audit Status']).toBe('CRITICAL');

    // Healthy sale row stays intact
    const blanket = out.rows.find((r) => r['Variant SKU'] === 'THW-SAG-OS');
    expect(blanket?.['Variant Price']).toBe('68.00');
    expect(blanket?.['Variant Compare At Price']).toBe('95.00');
    expect(blanket?.['Audit Status']).toBe('OK');
  });

  it('does not confuse Variant Compare At Price with Variant Price when Variant Price is missing', () => {
    const missingPriceCsv =
      'Handle,Variant SKU,Variant Compare At Price\nsock-1,SOCK-1,25.00';
    const res = tool.run({ priceCsv: missingPriceCsv, minSafePrice: 1, maxDiscountPct: 80 });
    expect(res.riskLevel).toBe('critical');
    expect(res.issues[0].scope).toBe('CSV Schema');
  });

  it('returns healthy and empty issues when all prices and discounts are valid', () => {
    const healthyCsv = [
      'Handle,Variant SKU,Variant Price,Variant Compare At Price',
      'mug-1,MUG-1,24.00,32.00',
      'hat-1,HAT-1,30.00,',
    ].join('\n');
    const res = tool.run({ priceCsv: healthyCsv, minSafePrice: 1, maxDiscountPct: 80 });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toEqual([]);
  });
});

describe('Tool 10: shopify-unmapped-supplier-sku-matcher', () => {
  const tool = getTool('shopify-unmapped-supplier-sku-matcher');

  it('classifies Exact Matches, Formatting Mismatches (SKU-001 vs SKU001, leading zeros, casing), Unmapped Supplier SKUs, and Orphaned Store SKUs', () => {
    const res = tool.run(tool.sampleData);
    expect(res.riskLevel).toBe('critical');

    expect(res.summaryMetrics[0].value).toBe('2'); // TEE-WHT-S, CAP-BLK-OS
    expect(res.summaryMetrics[1].value).toBe('3'); // SKU-001, 0088421, HD-NVY-L
    expect(res.summaryMetrics[2].value).toBe('2'); // JKT-OLV-M, BELT-BRN-34
    expect(res.summaryMetrics[3].value).toBe('2'); // SCARF-RED-OS, GLOVE-GRY-L

    const out = parseCsv(res.downloadableCsv.content);
    const bySupplier = (sku: string) => out.rows.find((r) => r['Supplier SKU'] === sku);
    const byStore = (sku: string) => out.rows.find((r) => r['Shopify SKU'] === sku);

    expect(bySupplier('SKU-001')?.['Match Classification']).toBe('Formatting Mismatch');
    expect(bySupplier('SKU-001')?.['Shopify SKU']).toBe('SKU001');

    expect(bySupplier('0088421')?.['Match Classification']).toBe('Formatting Mismatch');
    expect(bySupplier('0088421')?.['Shopify SKU']).toBe('88421');

    expect(bySupplier('HD-NVY-L')?.['Match Classification']).toBe('Formatting Mismatch');
    expect(bySupplier('HD-NVY-L')?.['Shopify SKU']).toBe('hd_nvy_l');

    expect(bySupplier('JKT-OLV-M')?.['Match Classification']).toBe('Unmapped New Supplier SKU');
    expect(byStore('SCARF-RED-OS')?.['Match Classification']).toBe('Orphaned Store SKU');
    expect(bySupplier('TEE-WHT-S')?.['Match Classification']).toBe('Exact Match');
  });

  it('normalizes spaces, hyphens, underscores, and leading zeros without collapsing all-zero SKUs', () => {
    const storeCsv = 'Variant SKU,Title\n000,Zero SKU\nA B_C-01,Alpha Item';
    const supplierCsv = 'SKU,Product Name\n0,Zero SKU\nABC01,Alpha Item';
    const res = tool.run({ storeCsv, supplierCsv });
    expect(res.summaryMetrics[1].value).toBe('2'); // Both are Formatting Mismatches
    expect(res.summaryMetrics[2].value).toBe('0');
    expect(res.summaryMetrics[3].value).toBe('0');
  });

  it('returns healthy and empty issues when all SKUs match exactly', () => {
    const storeCsv = 'Variant SKU,Title\nABC-100,Item 1\nXYZ-200,Item 2';
    const supplierCsv = 'Supplier SKU,Qty\nABC-100,50\nXYZ-200,12';
    const res = tool.run({ storeCsv, supplierCsv });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toEqual([]);
    expect(res.summaryMetrics[0].value).toBe('2');
    const out = parseCsv(res.downloadableCsv.content);
    expect(out.rows).toHaveLength(2);
    expect(out.rows.every((r) => r['Match Classification'] === 'Exact Match')).toBe(true);
  });
});
