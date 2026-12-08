import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detectNativeExportFormat,
  filterShopifyImageNoiseRows,
  isShopifyExtraImageNoiseRow,
  parseCsv,
} from '@/lib/csv';
import {
  extractExpectedHeaders,
  inspectCsvColumns,
  prepareCsvWithMapping,
} from '@/lib/column-mapper';
import { getToolBySlug } from '@/tools';

const RAW_SHOPIFY_PRODUCTS_EXPORT = [
  'Handle,Title,Option1 Name,Option1 Value,Variant SKU,Variant Inventory Qty,Variant Price,Variant Compare At Price,Cost per item,Image Src,Image Position,Image Alt Text',
  'merino-hoodie,Merino Wool Hoodie,Size,M,HOODIE-M,42,120.00,150.00,48.00,https://cdn.shopify.com/hoodie-front.jpg,1,Merino Hoodie Front',
  'merino-hoodie,,,,,,,,,https://cdn.shopify.com/hoodie-back.jpg,2,Merino Hoodie Back',
  'merino-hoodie,,,,,,,,,https://cdn.shopify.com/hoodie-detail.jpg,3,Merino Hoodie Fabric',
  'merino-hoodie,,Size,L,HOODIE-L,18,120.00,150.00,,https://cdn.shopify.com/hoodie-l.jpg,4,',
  'linen-shirt,Linen Summer Shirt,Size,S,SHIRT-S,5,80.00,,28.00,https://cdn.shopify.com/shirt.jpg,1,Linen Shirt',
  'linen-shirt,,,,,,,,,https://cdn.shopify.com/shirt-2.jpg,2,Linen Shirt Side',
].join('\n');

const EXCEL_SHEETS_TSV_PASTE = [
  'Handle\tVariant SKU\tVariant Inventory Qty\tVariant Price\tCost per item',
  'ceramic-mug\tMUG-WHT\t60\t24.00\t8.40',
  'ceramic-mug\tMUG-BLK\t12\t24.00\t',
].join('\n');

describe('Global Rule #5: Zero-Friction Native CSV, TSV Paste & Column Mapper', () => {
  it('detects native Shopify products_export.csv and strips extra image noise rows cleanly', () => {
    const parsed = parseCsv(RAW_SHOPIFY_PRODUCTS_EXPORT);
    expect(parsed.rows).toHaveLength(6);

    const format = detectNativeExportFormat(parsed);
    expect(format.format).toBe('shopify_products');

    expect(isShopifyExtraImageNoiseRow(parsed.rows[0], parsed.headers)).toBe(false);
    expect(isShopifyExtraImageNoiseRow(parsed.rows[1], parsed.headers)).toBe(true);
    expect(isShopifyExtraImageNoiseRow(parsed.rows[2], parsed.headers)).toBe(true);
    expect(isShopifyExtraImageNoiseRow(parsed.rows[3], parsed.headers)).toBe(false);
    expect(isShopifyExtraImageNoiseRow(parsed.rows[5], parsed.headers)).toBe(true);

    const filtered = filterShopifyImageNoiseRows(parsed);
    expect(filtered.skippedNoiseRows).toBe(3);
    expect(filtered.rows).toHaveLength(3);
    expect(filtered.rows.map((r) => r['Variant SKU'])).toEqual([
      'HOODIE-M',
      'HOODIE-L',
      'SHIRT-S',
    ]);
  });

  it('auto-detects direct Excel / Google Sheets tab-delimited TSV paste', () => {
    const parsed = parseCsv(EXCEL_SHEETS_TSV_PASTE);
    expect(parsed.delimiter).toBe('\t');
    expect(parsed.rows).toHaveLength(2);
    const format = detectNativeExportFormat(parsed);
    expect(format.format).toBe('excel_sheets_tsv');
  });

  it('auto-maps Shopify Cost per item, Variant Price, Variant Inventory Qty and fills blank COGS with % fallback', () => {
    const tool = getToolBySlug('shopify-stockout-lost-revenue-calculator')!;
    const expected = extractExpectedHeaders(String(tool.sampleData.stockoutCsv));

    const inspection = inspectCsvColumns(RAW_SHOPIFY_PRODUCTS_EXPORT, expected);
    expect(inspection.skippedNoiseRows).toBe(3);
    expect(inspection.validRows).toBe(3);
    expect(inspection.costColumnNeedsFallback).toBe(true);
    expect(inspection.mappings.find((m) => m.expected === 'SKU')?.matchedSource).toBe(
      'Variant SKU',
    );
    expect(inspection.mappings.find((m) => m.expected === 'Selling Price')?.matchedSource).toBe(
      'Variant Price',
    );
    expect(inspection.mappings.find((m) => m.expected === 'Unit COGS')?.matchedSource).toBe(
      'Cost per item',
    );

    const prepared = prepareCsvWithMapping(RAW_SHOPIFY_PRODUCTS_EXPORT, expected, {
      skipImageNoise: true,
      useEstimatedCogs: true,
      estimatedCogsPct: 40,
      applySmartDefaults: true,
    });

    expect(prepared.transformed).toBe(true);
    expect(prepared.dataRowCount).toBe(3);
    expect(prepared.skippedNoiseRows).toBe(3);

    const normalized = parseCsv(prepared.csv);
    expect(normalized.rows).toHaveLength(3);
    // HOODIE-M had explicit Cost per item = 48.00 -> preserved
    expect(normalized.rows[0]['Unit COGS']).toBe('48.00');
    // HOODIE-L had blank Cost per item, Variant Price = 120.00 -> 40% fallback = 48
    expect(Number(normalized.rows[1]['Unit COGS'])).toBe(48);

    // Feed directly into tool.run() and confirm actionable non-zero result
    const result = tool.run({
      ...tool.sampleData,
      stockoutCsv: prepared.csv,
    });
    expect(result.summaryMetrics).toHaveLength(4);
    expect(result.tablePreview?.rows.length).toBe(3);
  });

  it('supports manual Column Mapper overrides for custom non-English supplier headers', () => {
    const customSupplierCsv = [
      'Artikelnummer;Lagerbestand;Verkaufspreis;EK_Preis',
      'DE-100;0;59.90;22.00',
      'DE-200;15;89.90;30.00',
    ].join('\n');

    const expected = ['SKU', 'Available', 'Selling Price', 'Unit Cost'];
    const prepared = prepareCsvWithMapping(customSupplierCsv, expected, {
      columnOverrides: {
        SKU: 'Artikelnummer',
        Available: 'Lagerbestand',
        'Selling Price': 'Verkaufspreis',
        'Unit Cost': 'EK_Preis',
      },
    });

    expect(prepared.transformed).toBe(true);
    const out = parseCsv(prepared.csv);
    expect(out.headers.slice(0, 4)).toEqual(['SKU', 'Available', 'Selling Price', 'Unit Cost']);
    expect(out.rows[0]).toMatchObject({
      SKU: 'DE-100',
      Available: '0',
      'Selling Price': '59.90',
      'Unit Cost': '22.00',
    });
  });

  it('runs raw Shopify products_export.csv cleanly across ROP, DSI, and Compare-At tools with zero image-row false errors', () => {
    const compareTool = getToolBySlug('shopify-bulk-price-compare-at-validator')!;
    const compareExpected = extractExpectedHeaders(String(compareTool.sampleData.priceCsv));
    const comparePrep = prepareCsvWithMapping(RAW_SHOPIFY_PRODUCTS_EXPORT, compareExpected);
    const compareRes = compareTool.run({
      ...compareTool.sampleData,
      priceCsv: comparePrep.csv,
    });
    // Without noise filtering, the 3 image rows with blank Variant Price would look like $0 giveaway rows!
    expect(compareRes.issues.filter((i) => i.severity === 'critical')).toHaveLength(0);

    const ropTool = getToolBySlug('shopify-reorder-point-rop-calculator')!;
    const ropExpected = extractExpectedHeaders(String(ropTool.sampleData.ropCsv));
    const ropPrep = prepareCsvWithMapping(RAW_SHOPIFY_PRODUCTS_EXPORT, ropExpected);
    const ropRes = ropTool.run({ ropCsv: ropPrep.csv });
    expect(ropRes.tablePreview?.rows.length).toBe(3);

    const dsiTool = getToolBySlug('days-sales-of-inventory-dsi-calculator')!;
    const dsiExpected = extractExpectedHeaders(String(dsiTool.sampleData.dsiCsv));
    const dsiPrep = prepareCsvWithMapping(EXCEL_SHEETS_TSV_PASTE, dsiExpected, {
      estimatedCogsPct: 35,
    });
    const dsiRes = dsiTool.run({ dsiCsv: dsiPrep.csv });
    expect(dsiRes.tablePreview?.rows.length).toBe(2);
  });

  it('explicitly allows OAI-SearchBot and AI search crawlers in public/robots.txt', () => {
    const robots = fs.readFileSync(path.resolve(process.cwd(), 'public', 'robots.txt'), 'utf8');
    expect(robots).toContain('User-agent: *');
    expect(robots).toContain('User-agent: OAI-SearchBot');
    expect(robots).toContain('Allow: /');
    expect(robots).toContain('Sitemap: https://tomphere.github.io/shopify-inventory-tools/sitemap.xml');
    expect(robots).toContain('Sitemap: https://tomphere.github.io/shopify-inventory-tools/sitemap.txt');
  });
});
