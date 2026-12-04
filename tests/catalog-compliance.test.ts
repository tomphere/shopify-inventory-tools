import { describe, expect, it } from 'vitest';
import {
  catalogComplianceTools,
  computeGs1CheckDigit,
  fnv1a32Hex,
} from '@/tools/catalog-compliance';
import { parseCsv } from '@/lib/csv';
import { SITE_URL } from '@/lib/constants';
import type { ToolDefinition } from '@/lib/types';

function getTool(slug: string): ToolDefinition {
  const found = catalogComplianceTools.find((t) => t.slug === slug);
  if (!found) {
    throw new Error(`Tool not found: ${slug}`);
  }
  return found;
}

describe('catalogComplianceTools suite metadata & resilience contracts', () => {
  it('exports the exact 6 catalog-compliance slugs in order', () => {
    expect(catalogComplianceTools.map((t) => t.slug)).toEqual([
      'gtin-upc-ean-check-digit-validator',
      'shopify-sku-naming-convention-generator',
      'shopify-shipping-weight-unit-converter',
      'shopify-image-url-broken-link-syntax-checker',
      'shopify-seo-handle-slug-cleaner',
      'pre-uninstall-inventory-backup-checklist',
    ]);
    for (const tool of catalogComplianceTools) {
      expect(tool.category).toBe('catalog-compliance');
    }
  });

  it('satisfies SEO, StockGuard CTA, community playbook, and sampleData diagnostics for every tool', () => {
    for (const tool of catalogComplianceTools) {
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
      expect(tool.communityPlaybook.threadArchetype.length).toBeGreaterThan(10);
      expect(tool.communityPlaybook.replyTemplate).toContain(`${SITE_URL}/tools/${tool.slug}/`);
      expect(tool.communityPlaybook.replyTemplate).toMatch(/Sandbox/i);

      const sampleRes = tool.run(tool.sampleData);
      expect(['critical', 'warning']).toContain(sampleRes.riskLevel);
      expect(sampleRes.summaryMetrics).toHaveLength(4);
      expect(sampleRes.issues.length).toBeGreaterThan(0);
      expect(sampleRes.downloadableCsv.content.trim().length).toBeGreaterThan(0);
      expect(sampleRes.tablePreview).toBeDefined();
      expect(sampleRes.stockGuardHook.headline.length).toBeGreaterThan(10);
      expect(sampleRes.stockGuardHook.body).toMatch(/StockGuard/i);
    }
  });

  it('handles empty, whitespace-only, header-only, and malformed inputs gracefully without throwing', () => {
    const emptyVariants: Record<string, string | number>[] = [
      {},
      {
        barcodeCsv: '',
        catalogCsv: '',
        weightCsv: '',
        imageCsv: '',
        handleCsv: '',
        backupCsv: '',
      },
      {
        barcodeCsv: '   \n\r  ',
        catalogCsv: '   \n  ',
        weightCsv: '\uFEFF   ',
        imageCsv: 'Handle,Title\n',
        handleCsv: 'Handle,Title,Status\n',
        backupCsv: 'Completely,Unrelated,Headers\nfoo,bar,baz',
        maxSlugLength: -50,
      },
      {
        barcodeCsv: 'garbage;;data\n1;;2',
        catalogCsv: 'garbage|data\na|b',
        weightCsv: 'x\ty\n1\t2',
        imageCsv: 'Handle,Image Src\nbad-url,http://[broken\n',
        handleCsv: 'Handle,Title\n---,   \n',
        backupCsv: 'Variant SKU,Available\nSKU-1,not_a_number',
        maxSlugLength: 'not-a-number',
      },
    ];

    for (const tool of catalogComplianceTools) {
      for (const payload of emptyVariants) {
        expect(() => {
          const res = tool.run(payload);
          expect(res.summaryMetrics).toHaveLength(4);
          expect(res.downloadableCsv.content.length).toBeGreaterThan(0);
        }).not.toThrow();
      }
    }
  });
});

describe('Tool 27: gtin-upc-ean-check-digit-validator', () => {
  const tool = getTool('gtin-upc-ean-check-digit-validator');

  it('computes exact GS1 Modulo-10 check digits for EAN-8, UPC-A, EAN-13, and GTIN-14', () => {
    expect(computeGs1CheckDigit('9638507')).toBe(4); // EAN-8: 96385074
    expect(computeGs1CheckDigit('03600029145')).toBe(2); // UPC-A: 036000291452
    expect(computeGs1CheckDigit('400638133393')).toBe(1); // EAN-13: 4006381333931
    expect(computeGs1CheckDigit('1003600029145')).toBe(9); // GTIN-14: 10036000291459
    expect(computeGs1CheckDigit('590123412345')).toBe(7); // EAN-13: 5901234123457
  });

  it('detects scientific notation, pads 11-digit UPCs, strips spaces, and repairs invalid check digits', () => {
    const csv = [
      'Handle,SKU,Title,Variant Barcode',
      'item-1,SKU-1,Valid EAN-8,96385074',
      'item-2,SKU-2,Valid GTIN-14,10036000291459',
      'item-3,SKU-3,Stripped UPC,36000291452',
      'item-4,SKU-4,Bad Check EAN-13,5901234123450',
      'item-5,SKU-5,Excel Truncated,8.90123E+12',
      'item-6,SKU-6,Whitespace UPC,012345 678900',
      'item-7,SKU-7,Bad Length,123456789',
    ].join('\n');

    const res = tool.run({ barcodeCsv: csv, autoFixCheckDigit: 'yes' });
    expect(res.riskLevel).toBe('critical');

    const exported = parseCsv(res.downloadableCsv.content);
    const bySku = Object.fromEntries(exported.rows.map((r) => [r.SKU, r]));

    expect(bySku['SKU-1']['Variant Barcode']).toBe('96385074');
    expect(bySku['SKU-2']['Variant Barcode']).toBe('10036000291459');
    expect(bySku['SKU-3']['Variant Barcode']).toBe('036000291452'); // padded 0
    expect(bySku['SKU-4']['Variant Barcode']).toBe('5901234123457'); // fixed check digit 0 -> 7
    expect(bySku['SKU-5']['Variant Barcode']).toBe('8.90123E+12'); // never fabricates destroyed digits
    expect(bySku['SKU-6']['Variant Barcode']).toBe('012345678905'); // stripped space + repaired 0 -> 5

    expect(
      res.issues.some(
        (i) => i.itemKey === 'SKU-5' && i.severity === 'critical' && /scientific notation/i.test(i.issue),
      ),
    ).toBe(true);
    expect(
      res.issues.some((i) => i.itemKey === 'SKU-7' && i.severity === 'critical' && /9 digits/i.test(i.issue)),
    ).toBe(true);
  });

  it('keeps original strings in validate_only mode while still reporting repairable count', () => {
    const csv = [
      'Handle,SKU,Title,Variant Barcode',
      'item-3,SKU-3,Stripped UPC,36000291452',
      'item-4,SKU-4,Bad Check EAN-13,5901234123450',
    ].join('\n');

    const res = tool.run({ barcodeCsv: csv, autoFixCheckDigit: 'validate_only' });
    const exported = parseCsv(res.downloadableCsv.content);
    expect(exported.rows[0]['Variant Barcode']).toBe('36000291452');
    expect(exported.rows[1]['Variant Barcode']).toBe('5901234123450');
    expect(res.summaryMetrics[2].label).toBe('Repairable Issues');
    expect(res.summaryMetrics[2].value).toBe('2');
  });

  it('returns healthy status and zero issues when all GTINs are valid and unique', () => {
    const csv = [
      'Handle,SKU,Title,Variant Barcode',
      'item-1,SKU-1,Product A,036000291452',
      'item-2,SKU-2,Product B,4006381333931',
      'item-3,SKU-3,Product C,96385074',
    ].join('\n');

    const res = tool.run({ barcodeCsv: csv, autoFixCheckDigit: 'yes' });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
  });
});

describe('Tool 28: shopify-sku-naming-convention-generator', () => {
  const tool = getTool('shopify-sku-naming-convention-generator');

  it('generates uppercase alphanumeric SKUs with collision counters and detects messy/duplicate SKUs', () => {
    const csv = [
      'Handle,Title,Category,Option1 Value,Option2 Value,Current SKU',
      'tee-a,Classic Tee,Apparel,Forest Green,Large,tee a',
      'tee-b,V-Neck Tee,Apparel,Forest Green,Large,DUP-1',
      'tee-c,Crew Tee,Apparel,Forest Green,Large,DUP-1',
      'mug-a,Café Mug,Drinkware,Default Title,,',
    ].join('\n');

    const res = tool.run({ catalogCsv: csv, brandPrefix: 'Acme!', separator: '-' });
    expect(res.riskLevel).toBe('critical'); // duplicate DUP-1

    const exported = parseCsv(res.downloadableCsv.content);
    expect(exported.rows[0]['Variant SKU']).toBe('ACME-APP-FORESTGREEN-LARGE');
    expect(exported.rows[1]['Variant SKU']).toBe('ACME-APP-FORESTGREEN-LARGE-02');
    expect(exported.rows[2]['Variant SKU']).toBe('ACME-APP-FORESTGREEN-LARGE-03');
    expect(exported.rows[3]['Variant SKU']).toBe('ACME-DRI-STD');

    const uniqueSkus = new Set(exported.rows.map((r) => r['Variant SKU']));
    expect(uniqueSkus.size).toBe(4);
  });

  it('supports underscore separator and returns healthy for compliant unique SKUs', () => {
    const csv = [
      'Handle,Title,Category,Option1 Value,Option2 Value,Current SKU',
      'hoodie,Fleece Hoodie,Apparel,Black,Medium,SG_APP_BLACK_MEDIUM',
      'hoodie,Fleece Hoodie,Apparel,Black,Large,SG_APP_BLACK_LARGE',
    ].join('\n');

    const res = tool.run({ catalogCsv: csv, brandPrefix: 'SG', separator: '_' });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
    const exported = parseCsv(res.downloadableCsv.content);
    expect(exported.rows[0]['Variant SKU']).toBe('SG_APP_BLACK_MEDIUM');
  });
});

describe('Tool 29: shopify-shipping-weight-unit-converter', () => {
  const tool = getTool('shopify-shipping-weight-unit-converter');

  it('normalizes unit aliases, converts accurately between g/kg/lb/oz, and reconciles Variant Grams', () => {
    const csv = [
      'Handle,SKU,Variant Grams,Variant Weight,Variant Weight Unit,Variant Requires Shipping',
      'item-lb,SKU-LB,454,1,lbs,true',
      'item-oz,SKU-OZ,454,16,ounces,true',
      'item-kg,SKU-KG,2500,2.5,kgs,true',
      'item-mismatch,SKU-MIS,500,2,pound,true',
      'item-zero,SKU-ZERO,0,0,grams,true',
      'item-digital,SKU-DIG,0,0,g,false',
    ].join('\n');

    // Convert to ounces
    const resOz = tool.run({ weightCsv: csv, targetUnit: 'oz' });
    expect(resOz.riskLevel).toBe('critical'); // SKU-ZERO is shippable with 0 weight
    const rowsOz = Object.fromEntries(
      parseCsv(resOz.downloadableCsv.content).rows.map((r) => [r.SKU, r]),
    );

    expect(Number(rowsOz['SKU-LB']['Variant Weight'])).toBe(16); // exact 1 lb = 16 oz
    expect(rowsOz['SKU-LB']['Variant Weight Unit']).toBe('oz');
    expect(Number(rowsOz['SKU-OZ']['Variant Weight'])).toBe(16);
    expect(Number(rowsOz['SKU-KG']['Variant Weight'])).toBeCloseTo(88.185, 3);
    // Mismatch: 2 lb = 907.18474g -> Variant Grams updated to 907, 2 lb = 32 oz
    expect(Number(rowsOz['SKU-MIS']['Variant Grams'])).toBe(907);
    expect(Number(rowsOz['SKU-MIS']['Variant Weight'])).toBe(32);

    // Digital item should NOT produce a 0-weight alert; SKU-ZERO should
    expect(resOz.issues.some((i) => i.itemKey === 'SKU-ZERO' && i.severity === 'critical')).toBe(true);
    expect(resOz.issues.some((i) => i.itemKey === 'SKU-DIG')).toBe(false);

    // Convert 453.59237 g -> lb
    const lbRes = tool.run({
      weightCsv:
        'Handle,SKU,Variant Grams,Variant Weight,Variant Weight Unit,Variant Requires Shipping\np1,S1,453.59237,453.59237,g,true',
      targetUnit: 'lb',
    });
    const lbRow = parseCsv(lbRes.downloadableCsv.content).rows[0];
    expect(Number(lbRow['Variant Weight'])).toBe(1);
    expect(lbRes.riskLevel).toBe('healthy');
    expect(lbRes.issues).toHaveLength(0);
  });

  it('derives Variant Weight from Variant Grams when Variant Weight is blank', () => {
    const csv = [
      'Handle,SKU,Variant Grams,Variant Weight,Variant Weight Unit,Variant Requires Shipping',
      'item-g,SKU-G,1000,,,true',
    ].join('\n');

    const res = tool.run({ weightCsv: csv, targetUnit: 'kg' });
    const row = parseCsv(res.downloadableCsv.content).rows[0];
    expect(Number(row['Variant Weight'])).toBe(1);
    expect(row['Variant Weight Unit']).toBe('kg');
    expect(Number(row['Variant Grams'])).toBe(1000);
  });
});

describe('Tool 30: shopify-image-url-broken-link-syntax-checker', () => {
  const tool = getTool('shopify-image-url-broken-link-syntax-checker');

  it('repairs http->https, spaces->%20, Google Drive, Dropbox dl=0, missing alt text, and flags broken links', () => {
    const csv = [
      'Handle,Title,Variant SKU,Image Src,Variant Image,Image Alt Text',
      'shirt,Linen Shirt,SKU-1,http://cdn.brand.com/linen shirt.jpg,,',
      'mug,Ceramic Mug,SKU-2,https://drive.google.com/file/d/1DriveFileId99/view?usp=sharing,,Mug',
      'belt,Leather Belt,SKU-3,https://www.dropbox.com/s/abc/belt.jpg?dl=0,http://cdn.brand.com/belt var.png,',
      'local,Local File,SKU-4,C:\\Users\\Me\\pic.png,https://localhost/bad.jpg,Local',
      'noext,No Extension,SKU-5,https://cdn.brand.com/images/product-photo,,NoExt',
    ].join('\n');

    const res = tool.run({ imageCsv: csv, autoUpgradeHttps: 'yes' });
    expect(res.riskLevel).toBe('critical');

    const rows = Object.fromEntries(
      parseCsv(res.downloadableCsv.content).rows.map((r) => [r['Variant SKU'], r]),
    );

    expect(rows['SKU-1']['Image Src']).toBe('https://cdn.brand.com/linen%20shirt.jpg');
    expect(rows['SKU-1']['Image Alt Text']).toBe('Linen Shirt');
    expect(rows['SKU-2']['Image Src']).toBe(
      'https://drive.google.com/uc?export=view&id=1DriveFileId99',
    );
    expect(rows['SKU-3']['Image Src']).toBe('https://www.dropbox.com/s/abc/belt.jpg?dl=1');
    expect(rows['SKU-3']['Variant Image']).toBe('https://cdn.brand.com/belt%20var.png');
    expect(rows['SKU-3']['Image Alt Text']).toBe('Leather Belt');

    expect(res.issues.some((i) => i.itemKey === 'SKU-4' && i.severity === 'critical')).toBe(true);
    expect(res.issues.some((i) => i.itemKey === 'SKU-5' && /extension/i.test(i.issue))).toBe(true);
  });

  it('preserves original URLs and blank Alt Text in audit_only mode', () => {
    const csv = [
      'Handle,Title,Variant SKU,Image Src,Variant Image,Image Alt Text',
      'shirt,Linen Shirt,SKU-1,http://cdn.brand.com/linen shirt.jpg,,',
    ].join('\n');

    const res = tool.run({ imageCsv: csv, autoUpgradeHttps: 'audit_only' });
    const row = parseCsv(res.downloadableCsv.content).rows[0];
    expect(row['Image Src']).toBe('http://cdn.brand.com/linen shirt.jpg');
    expect(row['Image Alt Text']).toBe('');
    expect(res.issues.length).toBeGreaterThanOrEqual(3); // http, space, missing alt
  });

  it('returns healthy when all URLs are valid HTTPS images with Alt Text', () => {
    const csv = [
      'Handle,Title,Variant SKU,Image Src,Variant Image,Image Alt Text',
      'shirt,Linen Shirt,SKU-1,https://cdn.shopify.com/s/files/1/shirt.webp?v=123,,Linen Shirt',
    ].join('\n');

    const res = tool.run({ imageCsv: csv, autoUpgradeHttps: 'yes' });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
  });
});

describe('Tool 31: shopify-seo-handle-slug-cleaner', () => {
  const tool = getTool('shopify-seo-handle-slug-cleaner');

  it('normalizes diacritics, strips clone suffixes, trims at word boundaries, enforces uniqueness, and generates 301 Redirects CSV', () => {
    const csv = [
      'Handle,Title,Status',
      'Café_Crème__Mug-copy-1,Café Crème Mug,active',
      'Summer-Shirt-1-1,Summer Shirt,active',
      'hdmi-2-1-braided-cable,HDMI 2.1 Cable,active',
      'organic-cotton-heavyweight-hoodie-limited-edition,Hoodie,active',
      'Clean-Slug,Clean Slug,active',
      'Clean-Slug,Clean Slug Two,draft',
    ].join('\n');

    const res = tool.run({ handleCsv: csv, maxSlugLength: 30 });
    expect(res.riskLevel).toBe('critical'); // collision on Clean-Slug

    const handles = parseCsv(res.downloadableCsv.content).rows.map((r) => r.Handle);
    expect(handles[0]).toBe('cafe-creme-mug');
    expect(handles[1]).toBe('summer-shirt');
    expect(handles[2]).toBe('hdmi-2-1-braided-cable'); // preserves legitimate -2-1
    expect(handles[3]).toBe('organic-cotton-heavyweight'); // trimmed cleanly at word boundary <= 30
    expect(handles[3].length).toBeLessThanOrEqual(30);
    expect(handles[4]).toBe('clean-slug');
    expect(handles[5]).toBe('clean-slug-2');

    expect(res.secondaryDownload).toBeDefined();
    expect(res.secondaryDownload!.filename).toBe('shopify-301-url-redirects.csv');
    const redirects = parseCsv(res.secondaryDownload!.content);
    expect(redirects.headers).toEqual(['Redirect from', 'Redirect to']);

    const redirectMap = Object.fromEntries(
      redirects.rows.map((r) => [r['Redirect from'], r['Redirect to']]),
    );
    expect(redirectMap['/products/Café_Crème__Mug-copy-1']).toBe('/products/cafe-creme-mug');
    expect(redirectMap['/products/Summer-Shirt-1-1']).toBe('/products/summer-shirt');
    expect(redirectMap['/products/hdmi-2-1-braided-cable']).toBeUndefined(); // unchanged
    expect(redirectMap['/products/Clean-Slug']).toBe('/products/clean-slug');
  });

  it('returns healthy and empty redirect rows when all handles are already clean and unique', () => {
    const csv = [
      'Handle,Title,Status',
      'organic-cotton-tee,Organic Cotton Tee,active',
      'ceramic-espresso-cup,Ceramic Espresso Cup,active',
    ].join('\n');

    const res = tool.run({ handleCsv: csv, maxSlugLength: 60 });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
    expect(parseCsv(res.secondaryDownload!.content).rows).toHaveLength(0);
  });
});

describe('Tool 32: pre-uninstall-inventory-backup-checklist', () => {
  const tool = getTool('pre-uninstall-inventory-backup-checklist');

  it('computes identical deterministic FNV-1a 32-bit hex checksum regardless of CSV row order', () => {
    expect(fnv1a32Hex('')).toBe('811c9dc5');
    expect(fnv1a32Hex('foobar')).toBe('bf9cf968');

    const rowsA = [
      'Handle,Title,Variant SKU,Location,Available,On hand,Committed,Price',
      'tee,Tee,SKU-B,Warehouse-1,10,12,2,25.00',
      'mug,Mug,SKU-A,Warehouse-2,5,5,0,15.00',
    ].join('\n');

    const rowsB = [
      'Handle,Title,Variant SKU,Location,Available,On hand,Committed,Price',
      'mug,Mug,SKU-A,Warehouse-2,5,5,0,15.00',
      'tee,Tee,SKU-B,Warehouse-1,10,12,2,25.00',
    ].join('\n');

    const resA = tool.run({ backupCsv: rowsA, appBeingRemoved: 'Old ERP Sync' });
    const resB = tool.run({ backupCsv: rowsB, appBeingRemoved: 'Old ERP Sync' });

    expect(resA.summaryMetrics[0].value).toMatch(/^[0-9a-f]{8}$/);
    expect(resA.summaryMetrics[0].value).toBe(resB.summaryMetrics[0].value);
    expect(resA.riskLevel).toBe('healthy');
    expect(resA.issues).toHaveLength(0);
    // Retail value: 12 * 25 + 5 * 15 = 300 + 75 = $375.00
    expect(resA.summaryMetrics[2].value).toBe('17');
    expect(resA.summaryMetrics[3].value).toBe('$375.00');
  });

  it('flags negative/committed anomalies, counts retail value at risk, builds 6-point checklist, and highlights Zero-Write Uninstall', () => {
    const res = tool.run(tool.sampleData);
    expect(res.riskLevel).toBe('critical');
    expect(res.tablePreview?.rows).toHaveLength(6); // 6-point Pre-Uninstall Safety Checklist
    expect(res.secondaryDownload).toBeDefined();
    expect(parseCsv(res.secondaryDownload!.content).rows).toHaveLength(6);
    expect(res.stockGuardHook.body).toMatch(/Zero-Write Uninstall Policy/i);
    expect(res.stockGuardHook.body).toMatch(/1-Click Rollback/i);
    expect(res.issues.some((i) => /Negative Available/i.test(i.issue))).toBe(true);
    expect(res.issues.some((i) => /Negative On hand/i.test(i.issue))).toBe(true);
    expect(res.issues.some((i) => /Negative Committed/i.test(i.issue))).toBe(true);
    expect(res.issues.some((i) => /exceeds On hand/i.test(i.issue))).toBe(true);
  });
});
