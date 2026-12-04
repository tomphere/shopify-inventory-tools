import { describe, expect, it } from 'vitest';
import { csvRescueToolsA } from '@/tools/csv-rescue-a';
import { parseCsv } from '@/lib/csv';
import { SITE_URL } from '@/lib/constants';
import type { ToolDefinition } from '@/lib/types';

function getTool(slug: string): ToolDefinition {
  const tool = csvRescueToolsA.find((t) => t.slug === slug);
  if (!tool) throw new Error(`Missing tool: ${slug}`);
  return tool;
}

describe('csvRescueToolsA suite metadata & resilience invariants', () => {
  it('exports the exact 5 required slugs in exact order', () => {
    expect(csvRescueToolsA.map((t) => t.slug)).toEqual([
      'shopify-csv-zero-stock-checker',
      'shopify-inventory-csv-validator',
      'supplier-feed-na-blank-sanitizer',
      'shopify-csv-utf8-bom-encoding-fixer',
      'shopify-duplicate-sku-barcode-finder',
    ]);
  });

  it('meets SEO, StockGuard CTA, community playbook, and output contract for all 5 tools', () => {
    for (const tool of csvRescueToolsA) {
      expect(tool.category).toBe('csv-rescue');
      expect(tool.seo.painPointHeadline.length).toBeGreaterThan(15);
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
      expect(tool.communityPlaybook.replyTemplate).toContain(`${SITE_URL}/tools/${tool.slug}/`);
      expect(tool.communityPlaybook.replyTemplate).toContain('$0 Sandbox');

      // Sample data run must trigger diagnostics
      const sampleRes = tool.run(tool.sampleData);
      expect(sampleRes.summaryMetrics).toHaveLength(4);
      expect(sampleRes.issues.length).toBeGreaterThan(0);
      expect(['critical', 'warning']).toContain(sampleRes.riskLevel);
      expect(sampleRes.downloadableCsv.content.trim().length).toBeGreaterThan(0);
      expect(sampleRes.tablePreview).toBeDefined();
      expect(sampleRes.tablePreview!.rows.length).toBeGreaterThan(0);
      expect(sampleRes.stockGuardHook.body).toContain('$0 Sandbox');

      // Empty & malformed inputs must never throw
      const emptyRes = tool.run({});
      expect(emptyRes.summaryMetrics).toHaveLength(4);
      expect(emptyRes.downloadableCsv.content.length).toBeGreaterThan(0);

      const garbageRes = tool.run(
        Object.fromEntries(tool.inputs.map((inp) => [inp.id, inp.type === 'number' ? 'abc' : 'just_random_text\nno_commas_here'])),
      );
      expect(garbageRes.summaryMetrics).toHaveLength(4);
      expect(garbageRes.downloadableCsv.content.length).toBeGreaterThan(0);
    }
  });
});

describe('Tool 1: shopify-csv-zero-stock-checker', () => {
  const tool = getTool('shopify-csv-zero-stock-checker');

  it('trips the 20% Zero-Out Circuit Breaker on sample data and preserves currentQty for N/A & zeroed SKUs', () => {
    const res = tool.run(tool.sampleData);
    expect(res.riskLevel).toBe('critical');
    expect(res.summaryMetrics[0].value).toBe('50.0%'); // 6 of 12 active SKUs
    expect(res.summaryMetrics[1].value).toBe('5'); // N/A, #N/A, null, -, blank
    expect(res.summaryMetrics[2].value).toBe('1'); // explicit 0
    expect(res.summaryMetrics[3].value).toBe('TRIPPED');

    const breakerIssue = res.issues.find((i) => i.itemKey === 'CIRCUIT_BREAKER_TRIPPED');
    expect(breakerIssue).toBeDefined();
    expect(breakerIssue!.severity).toBe('critical');
    expect(breakerIssue!.fixApplied).toContain('20% Zero-Out Circuit Breaker');

    // Verify Patched CSV preserves currentQty on threatened SKUs and applies safe positive updates
    const patched = parseCsv(res.downloadableCsv.content);
    const bySku = new Map(patched.rows.map((r) => [r['SKU'], r['Available']]));
    expect(bySku.get('MERINO-CREW-BLK-M')).toBe('48'); // N/A blocked -> preserved
    expect(bySku.get('MERINO-CREW-NVY-L')).toBe('32'); // #N/A blocked -> preserved
    expect(bySku.get('LINEN-SHIRT-WHT-S')).toBe('19'); // null blocked -> preserved
    expect(bySku.get('CANVAS-TOTE-OLV')).toBe('64'); // - blocked -> preserved
    expect(bySku.get('CERAMIC-MUG-12OZ')).toBe('85'); // blank blocked -> preserved
    expect(bySku.get('ESPRESSO-TAMPER-58')).toBe('14'); // explicit 0 blocked by breaker -> preserved
    expect(bySku.get('WOOL-BEANIE-CHR')).toBe('30'); // safe update applied
    expect(bySku.get('COTTON-SOCKS-3PK')).toBe('105'); // safe update applied
  });

  it('warns without tripping breaker when zero-out rate is below threshold, while still blocking N/A coercion', () => {
    const currentStoreCsv = [
      'SKU,Location,Available',
      ...Array.from({ length: 10 }, (_, i) => `SKU-${i + 1},Main,25`),
    ].join('\n');
    const supplierCsv = [
      'SKU,Location,Qty',
      'SKU-1,Main,N/A',
      ...Array.from({ length: 9 }, (_, i) => `SKU-${i + 2},Main,30`),
    ].join('\n');

    const res10 = tool.run({ currentStoreCsv, supplierCsv, breakerThresholdPct: 20 });
    expect(res10.riskLevel).toBe('warning');
    expect(res10.summaryMetrics[0].value).toBe('10.0%');
    expect(res10.summaryMetrics[3].value).toBe('ARMED');

    const patched = parseCsv(res10.downloadableCsv.content);
    expect(patched.rows.find((r) => r['SKU'] === 'SKU-1')?.['Available']).toBe('25');
    expect(patched.rows.find((r) => r['SKU'] === 'SKU-2')?.['Available']).toBe('30');

    // Lower threshold to 10% -> must trip critical
    const trippedAt10 = tool.run({ currentStoreCsv, supplierCsv, breakerThresholdPct: 10 });
    expect(trippedAt10.riskLevel).toBe('critical');
    expect(trippedAt10.summaryMetrics[3].value).toBe('TRIPPED');
  });

  it('respects Location matching when both store and supplier specify locations', () => {
    const currentStoreCsv = [
      'SKU,Location,Available',
      'HAT-01,US West,20',
      'HAT-01,EU Hub,15',
    ].join('\n');
    const supplierCsv = [
      'SKU,Location,Qty',
      'HAT-01,US West,24',
    ].join('\n');

    const res = tool.run({ currentStoreCsv, supplierCsv, breakerThresholdPct: 20 });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toEqual([]);
    const patched = parseCsv(res.downloadableCsv.content);
    expect(patched.rows.find((r) => r['Location'] === 'US West')?.['Available']).toBe('24');
    expect(patched.rows.find((r) => r['Location'] === 'EU Hub')?.['Available']).toBe('15');
  });
});

describe('Tool 2: shopify-inventory-csv-validator', () => {
  const tool = getTool('shopify-inventory-csv-validator');

  it('flags missing Handle/SKU, decimals, N/A, not stocked misuse, duplicates, and formula injection in sample data', () => {
    const res = tool.run(tool.sampleData);
    expect(res.riskLevel).toBe('critical');
    expect(res.issues.some((i) => i.issue.includes('Missing required Handle'))).toBe(true);
    expect(res.issues.some((i) => i.issue.includes('Empty SKU'))).toBe(true);
    expect(res.issues.some((i) => i.issue.includes('Fractional quantity "12.5"'))).toBe(true);
    expect(res.issues.some((i) => i.issue.includes('Non-integer stock value "N/A"'))).toBe(true);
    expect(res.issues.some((i) => i.issue.includes('Invalid "not stocked" value inside "Committed"'))).toBe(true);
    expect(res.issues.some((i) => i.issue.includes('set to "not stocked" while another inventory bucket'))).toBe(true);
    expect(res.issues.some((i) => i.issue.includes('Duplicate (Handle, Option, Location)'))).toBe(true);
    expect(res.issues.some((i) => i.issue.includes('Dangerous spreadsheet formula prefix'))).toBe(true);

    const cleaned = parseCsv(res.downloadableCsv.content);
    // 8 input rows - 1 missing Handle - 1 duplicate = 6 valid cleaned rows
    expect(cleaned.rows).toHaveLength(6);

    const largeOxford = cleaned.rows.find((r) => r['SKU'] === 'OXF-WHT-L');
    expect(largeOxford?.['Committed']).toBe('0');
    expect(largeOxford?.['Available']).toBe('13');

    const jacket = cleaned.rows.find((r) => r['SKU'] === 'JKT-CNV-L');
    expect(jacket?.['Title'].startsWith("'=")).toBe(true);

    const pourOverEu = cleaned.rows.find(
      (r) => r['SKU'] === 'CPO-BLK-01' && r['Location'] === 'EU Rotterdam Hub',
    );
    expect(pourOverEu?.['Available']).toBe('12'); // 15 On hand - 3 Committed
  });

  it('passes a clean 2024+ multi-location CSV including valid unstocked location', () => {
    const validCsv = [
      'Handle,Title,Option1 Name,Option1 Value,SKU,HS Code,COO,Location,Incoming,Unavailable,Committed,Available,On hand',
      'wool-throw,Merino Wool Throw,Color,Oatmeal,THW-OAT-01,630120,GB,US East,0,0,2,18,20',
      'wool-throw,Merino Wool Throw,Color,Oatmeal,THW-OAT-01,630120,GB,EU Hub,0,0,0,not stocked,not stocked',
    ].join('\n');

    const res = tool.run({ inventoryCsv: validCsv, shopifyFormat: 'multi_location_2024' });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toEqual([]);
    const cleaned = parseCsv(res.downloadableCsv.content);
    expect(cleaned.rows[1]['Available']).toBe('not stocked');
  });

  it('supports legacy_location validation without falsely requiring Incoming/Committed buckets', () => {
    const legacyCsv = [
      'Handle,Title,Option1 Name,Option1 Value,SKU,Location,Available',
      'canvas-cap,Canvas Cap,Size,OS,CAP-01,Main Warehouse,40',
    ].join('\n');

    const res = tool.run({ inventoryCsv: legacyCsv, shopifyFormat: 'legacy_location' });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toEqual([]);
  });
});

describe('Tool 3: supplier-feed-na-blank-sanitizer', () => {
  const tool = getTool('supplier-feed-na-blank-sanitizer');

  it('omits N/A, #N/A, null, none, -, blank, TBD, Call, Backorder, and negative rows in omit_unsafe_rows mode', () => {
    const res = tool.run(tool.sampleData);
    expect(res.riskLevel).toBe('critical');
    expect(res.summaryMetrics[0].value).toBe('13');
    expect(res.summaryMetrics[1].value).toBe('9'); // 9 N/A/blank/placeholder rows
    expect(res.summaryMetrics[2].value).toBe('2'); // -5 and -12
    expect(res.summaryMetrics[3].value).toBe('2'); // SUP-TEE-001 (45) and SUP-CASE-013 (18)

    const sanitized = parseCsv(res.downloadableCsv.content);
    expect(sanitized.rows.map((r) => r['SKU'])).toEqual(['SUP-TEE-001', 'SUP-CASE-013']);
    // Ensure Wholesale Cost decimal column was NOT touched
    expect(sanitized.rows[0]['Wholesale Cost']).toBe('12.50');
    expect(res.tablePreview?.headers).toContain('Sanitize_Action');
  });

  it('converts negative quantities to 0 while still omitting N/A rows in clamp_negative_to_zero mode', () => {
    const res = tool.run({
      ...tool.sampleData,
      handlingMode: 'clamp_negative_to_zero',
    });
    const sanitized = parseCsv(res.downloadableCsv.content);
    expect(sanitized.rows.map((r) => r['SKU'])).toEqual([
      'SUP-TEE-001',
      'SUP-DESK-011',
      'SUP-PAD-012',
      'SUP-CASE-013',
    ]);
    expect(sanitized.rows.find((r) => r['SKU'] === 'SUP-DESK-011')?.['Supplier Qty']).toBe('0');
    expect(sanitized.rows.find((r) => r['SKU'] === 'SUP-PAD-012')?.['Supplier Qty']).toBe('0');
  });

  it('keeps all rows and adds Sanitize_Action sentinel column in restore_fallback mode', () => {
    const res = tool.run({
      ...tool.sampleData,
      handlingMode: 'restore_fallback',
    });
    const sanitized = parseCsv(res.downloadableCsv.content);
    expect(sanitized.rows).toHaveLength(13);
    expect(sanitized.headers).toContain('Sanitize_Action');
    expect(sanitized.rows.find((r) => r['SKU'] === 'SUP-HOOD-002')?.['Sanitize_Action']).toBe('FLAG_NA_HOLD');
    expect(sanitized.rows.find((r) => r['SKU'] === 'SUP-HOOD-002')?.['Supplier Qty']).toBe('');
    expect(sanitized.rows.find((r) => r['SKU'] === 'SUP-DESK-011')?.['Sanitize_Action']).toBe('FLAG_NEGATIVE_HOLD');
    expect(sanitized.rows.find((r) => r['SKU'] === 'SUP-TEE-001')?.['Sanitize_Action']).toBe('KEEP_SAFE');
  });

  it('reports healthy when all supplier quantities are valid non-negative integers', () => {
    const cleanCsv = 'SKU,Product,Qty,Price\nA-1,Item A,12,19.99\nB-2,Item B,0,29.99';
    const res = tool.run({ supplierCsv: cleanCsv, handlingMode: 'omit_unsafe_rows' });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toEqual([]);
  });
});

describe('Tool 4: shopify-csv-utf8-bom-encoding-fixer', () => {
  const tool = getTool('shopify-csv-utf8-bom-encoding-fixer');

  it('strips ï»¿ BOM, converts semicolons to commas, repairs mojibake, and RFC-4180 quotes embedded commas', () => {
    const res = tool.run(tool.sampleData);
    expect(res.riskLevel).toBe('critical');
    expect(res.summaryMetrics[0].value).toContain('Semicolon');
    expect(res.summaryMetrics[1].value).toBe('Stripped BOM');

    const output = res.downloadableCsv.content;
    expect(output.startsWith('\uFEFF')).toBe(false);
    expect(output.startsWith('ï»¿')).toBe(false);
    expect(output.startsWith('Handle,Title,')).toBe(true);

    // Check repaired mojibake characters
    expect(output).toContain('Café au Lait Ceramic Mug, 12oz');
    expect(output).toContain('Crème Brûlée');
    expect(output).toContain('Men’s Chelsea Boot — Handcrafted');
    expect(output).toContain('£145.00');
    expect(output).toContain('München Merino Coat');
    expect(output).toContain('€220.00');
    expect(output).toContain('Rosé Silk Scarf, 100% Mulberry');

    // Re-parse repaired CSV as strict comma-delimited RFC-4180 CSV
    const reparsed = parseCsv(output, ',');
    expect(reparsed.headers).toEqual([
      'Handle',
      'Title',
      'Option1 Value',
      'Variant SKU',
      'Variant Price',
      'Variant Inventory Qty',
    ]);
    expect(reparsed.rows).toHaveLength(4);
    expect(reparsed.rows[0]['Title']).toBe('Café au Lait Ceramic Mug, 12oz');
    expect(reparsed.rows[1]['Option1 Value']).toBe('Chestnut, EU 43');
  });

  it('adds UTF-8 BOM when targetBom is with_utf8_bom and handles tab-delimited TSVs', () => {
    const tsv = '\uFEFFHandle\tTitle\tVariant Price\ncafe-tee\tCafÃ© Tee\t29.00';
    const res = tool.run({ rawCsv: tsv, targetBom: 'with_utf8_bom' });
    expect(res.downloadableCsv.content.startsWith('\uFEFFHandle,Title,Variant Price')).toBe(true);
    expect(res.downloadableCsv.content).toContain('Café Tee');
  });

  it('repairs jagged comma-delimited rows caused by unquoted commas', () => {
    const jagged = [
      'Handle,Title,Variant Price,Variant Inventory Qty',
      'linen-shirt,Linen Shirt, Sand,59.00,12',
    ].join('\n');
    const res = tool.run({ rawCsv: jagged, targetBom: 'strip_utf8' });
    expect(res.riskLevel).toBe('critical');
    expect(res.issues.some((i) => i.issue.includes('Unquoted comma'))).toBe(true);
    const reparsed = parseCsv(res.downloadableCsv.content, ',');
    expect(reparsed.rows[0]['Title']).toBe('Linen Shirt, Sand');
    expect(reparsed.rows[0]['Variant Price']).toBe('59.00');
    expect(reparsed.rows[0]['Variant Inventory Qty']).toBe('12');
  });

  it('returns healthy with empty issues when UTF-8 comma CSV is already clean', () => {
    const clean = 'Handle,Title,Variant Price\nplain-tee,Plain Cotton Tee,25.00';
    const res = tool.run({ rawCsv: clean, targetBom: 'strip_utf8' });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toEqual([]);
  });
});

describe('Tool 5: shopify-duplicate-sku-barcode-finder', () => {
  const tool = getTool('shopify-duplicate-sku-barcode-finder');

  it('detects duplicate SKUs, missing SKUs only on rows with stock/price, and cross-handle barcode conflicts', () => {
    const res = tool.run(tool.sampleData);
    expect(res.riskLevel).toBe('critical');
    expect(res.summaryMetrics[0].value).toBe('9'); // rows scanned
    expect(res.summaryMetrics[1].value).toBe('2'); // 2 extra duplicate occurrences of LIN-WHT-S
    expect(res.summaryMetrics[2].value).toBe('1'); // canvas-weekender missing SKU (image row ignored!)
    expect(res.summaryMetrics[3].value).toBe('2'); // 012345678905 and 012345678950

    const annotated = parseCsv(res.downloadableCsv.content);
    expect(annotated.headers).toContain('Audit Status');

    // Image-only row (index 2) must be OK and NOT flagged MISSING_SKU
    expect(annotated.rows[2]['Audit Status']).toBe('OK');
    // Missing SKU row with stock/price (index 5) MUST be flagged MISSING_SKU
    expect(annotated.rows[5]['Audit Status']).toContain('MISSING_SKU');
    // Cross-handle barcode conflict on classic-linen-shirt & leather-duffel
    expect(annotated.rows[0]['Audit Status']).toContain('DUPLICATE_BARCODE_CROSS_HANDLE');
    expect(annotated.rows[6]['Audit Status']).toContain('DUPLICATE_BARCODE_CROSS_HANDLE');
  });

  it('auto-suffixes duplicate SKUs (-DUP2, -DUP3) and prevents suffix collisions', () => {
    const collisionCsv = [
      'Handle,Variant SKU,Variant Barcode,Variant Price,Variant Inventory Qty',
      'p-1,TEE-BLK,111111111111,25.00,10',
      'p-2,TEE-BLK-DUP2,222222222222,25.00,10',
      'p-3,TEE-BLK,333333333333,25.00,10',
      'p-4,TEE-BLK,444444444444,25.00,10',
    ].join('\n');

    const res = tool.run({ productCsv: collisionCsv, dedupeAction: 'auto_suffix' });
    const deduped = parseCsv(res.downloadableCsv.content);
    expect(deduped.rows.map((r) => r['Variant SKU'])).toEqual([
      'TEE-BLK',
      'TEE-BLK-DUP2',
      'TEE-BLK-DUP3',
      'TEE-BLK-DUP4',
    ]);
    expect(res.secondaryDownload).toBeDefined();

    // Also test sampleData auto_suffix -> LIN-WHT-S, LIN-WHT-S-DUP2, LIN-WHT-S-DUP3
    const sampleDeduped = parseCsv(
      tool.run({ ...tool.sampleData, dedupeAction: 'auto_suffix' }).downloadableCsv.content,
    );
    const resortSkus = sampleDeduped.rows
      .filter((r) => r['Handle'] === 'summer-resort-shirt')
      .map((r) => r['Variant SKU']);
    expect(resortSkus).toEqual(['LIN-WHT-S-DUP2', 'LIN-WHT-S-DUP3']);
  });

  it('passes cleanly when SKUs and cross-handle barcodes are unique (including extra image rows)', () => {
    const cleanCatalog = [
      'Handle,Title,Variant SKU,Variant Barcode,Variant Price,Variant Inventory Qty,Image Src',
      'prod-a,Product A,SKU-A1,100000000001,20.00,5,https://cdn.shopify.com/a1.jpg',
      'prod-a,Product A,,,,,https://cdn.shopify.com/a2.jpg',
      'prod-b,Product B,SKU-B1,100000000002,30.00,8,https://cdn.shopify.com/b1.jpg',
    ].join('\n');

    const res = tool.run({ productCsv: cleanCatalog, dedupeAction: 'flag_all' });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toEqual([]);
  });
});
