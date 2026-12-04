import { describe, expect, it } from 'vitest';
import { parseCsv } from '@/lib/csv';
import { bundlesMultilocationTools } from '@/tools/bundles-multilocation';

const EXPECTED_SLUGS = [
  'shopify-bundle-bottleneck-calculator',
  'shared-component-oversell-simulator',
  'multi-location-safety-stock-allocator',
  'fulfillment-location-move-impact-calculator',
  'flash-sale-inventory-buffer-calculator',
  'master-child-sku-sync-ratio-calculator',
  'backorder-restock-eta-date-generator',
  'zero-out-circuit-breaker-threshold-tuner',
];

function getTool(slug: string) {
  const found = bundlesMultilocationTools.find((t) => t.slug === slug);
  if (!found) {
    throw new Error(`Missing tool definition for slug: ${slug}`);
  }
  return found;
}

describe('bundlesMultilocationTools registry & structural contract (Tools 11-18)', () => {
  it('exports the exact 8 slugs in exact order under bundles-multilocation category', () => {
    expect(bundlesMultilocationTools.map((t) => t.slug)).toEqual(EXPECTED_SLUGS);
    for (const tool of bundlesMultilocationTools) {
      expect(tool.category).toBe('bundles-multilocation');
      expect(tool.seo.painPointParagraphs).toHaveLength(3);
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
    }
  });

  it('triggers clear diagnostics, 4 summaryMetrics, tablePreview, and downloadableCsv on sampleData for all 8 tools', () => {
    for (const tool of bundlesMultilocationTools) {
      const res = tool.run(tool.sampleData);
      expect(['critical', 'warning']).toContain(res.riskLevel);
      expect(res.summaryMetrics).toHaveLength(4);
      expect(res.issues.length).toBeGreaterThan(0);
      expect(res.tablePreview).toBeDefined();
      expect(res.tablePreview!.rows.length).toBeGreaterThan(0);
      expect(res.downloadableCsv.content.trim().length).toBeGreaterThan(0);
      expect(res.downloadableCsv.filename.endsWith('.csv')).toBe(true);
      expect(res.stockGuardHook.headline.length).toBeGreaterThan(10);
      expect(res.stockGuardHook.body).toContain('$0 Sandbox');
    }
  });

  it('handles completely empty and malformed inputs gracefully without throwing for all 8 tools', () => {
    for (const tool of bundlesMultilocationTools) {
      expect(() => tool.run({})).not.toThrow();
      const emptyRes = tool.run({});
      expect(emptyRes.summaryMetrics).toHaveLength(4);
      expect(emptyRes.downloadableCsv.content.length).toBeGreaterThan(0);

      const garbageValues: Record<string, string | number> = {};
      for (const field of tool.inputs) {
        if (field.type === 'csv') garbageValues[field.id] = 'not;a;valid\n;;;\nfoo,bar,baz';
        else if (field.type === 'number') garbageValues[field.id] = 'NaN';
        else garbageValues[field.id] = 'unexpected_option';
      }
      expect(() => tool.run(garbageValues)).not.toThrow();
      const garbageRes = tool.run(garbageValues);
      expect(garbageRes.summaryMetrics).toHaveLength(4);
    }
  });
});

describe('Tool 11: shopify-bundle-bottleneck-calculator', () => {
  const tool = getTool('shopify-bundle-bottleneck-calculator');

  it('calculates exact floor((avail - safetyBuffer) / qtyPerBundle), picks bottleneck, and honors 0 buffer', () => {
    const res = tool.run({
      safetyBuffer: 2,
      componentStockCsv: [
        'Component SKU,Available',
        'COMP-A,47', // (47 - 2) / 3 = 15
        'COMP-B,20', // (20 - 2) / 2 = 9  <- bottleneck
        'COMP-C,100', // (100 - 2) / 1 = 98
      ].join('\n'),
      bundleRecipeCsv: [
        'Bundle SKU,Component SKU,Qty Per Bundle,Current Listed Qty',
        'BUNDLE-X,COMP-A,3,14',
        'BUNDLE-X,COMP-B,2,14',
        'BUNDLE-X,COMP-C,1,14',
      ].join('\n'),
    });

    const parsedOut = parseCsv(res.downloadableCsv.content);
    expect(parsedOut.rows).toHaveLength(1);
    expect(parsedOut.rows[0]['True Max Sellable Qty']).toBe('9');
    expect(parsedOut.rows[0]['Bottleneck Component']).toBe('COMP-B');
    expect(parsedOut.rows[0]['Sync Delta']).toBe('-5');
    expect(res.riskLevel).toBe('critical');
    expect(res.issues.some((i) => i.itemKey === 'BUNDLE-X' && i.severity === 'critical')).toBe(
      true,
    );

    // Explicitly verify safetyBuffer = 0 does not fall back to default 2
    const zeroBufRes = tool.run({
      safetyBuffer: 0,
      componentStockCsv: 'Component SKU,Available\nCOMP-A,10\nCOMP-B,7',
      bundleRecipeCsv:
        'Bundle SKU,Component SKU,Qty Per Bundle,Current Listed Qty\nKIT-1,COMP-A,2,3\nKIT-1,COMP-B,2,3',
    });
    const zeroOut = parseCsv(zeroBufRes.downloadableCsv.content);
    // COMP-B: floor(7 / 2) = 3; Current Listed = 3 -> healthy!
    expect(zeroOut.rows[0]['True Max Sellable Qty']).toBe('3');
    expect(zeroOut.rows[0]['Safety Buffer']).toBe('0');
    expect(zeroBufRes.riskLevel).toBe('healthy');
    expect(zeroBufRes.issues).toHaveLength(0);
  });

  it('handles missing component SKUs and semicolon + BOM CSVs safely', () => {
    const res = tool.run({
      safetyBuffer: 1,
      componentStockCsv: '\uFEFFComponent SKU;Available\nCOMP-1;15',
      bundleRecipeCsv:
        '\uFEFFBundle SKU;Component SKU;Qty Per Bundle;Current Listed Qty\nKIT-MISSING;COMP-1;1;5\nKIT-MISSING;COMP-UNKNOWN;1;5',
    });
    const out = parseCsv(res.downloadableCsv.content);
    expect(out.rows[0]['True Max Sellable Qty']).toBe('0');
    expect(out.rows[0]['Bottleneck Component']).toBe('COMP-UNKNOWN');
    expect(res.riskLevel).toBe('critical');
  });
});

describe('Tool 12: shared-component-oversell-simulator', () => {
  const tool = getTool('shared-component-oversell-simulator');

  it('computes exact burstDemandUnits = sum(hourly * mult * (latency/3600) * qty) and deficit', () => {
    const res = tool.run({
      syncLatencySeconds: 60,
      trafficMultiplier: 10,
      sharedComponentCsv: [
        'Component SKU,Component Stock,Bundle SKU,Bundle Hourly Velocity,Qty Per Bundle',
        'COMP-HERO,10,BUNDLE-1,30,2', // 30 * 10 * (60/3600) * 2 = 10
        'COMP-HERO,10,BUNDLE-2,18,1', // 18 * 10 * (60/3600) * 1 = 3  => total = 13 > 10 (deficit = 3)
      ].join('\n'),
    });

    const out = parseCsv(res.downloadableCsv.content);
    expect(out.rows).toHaveLength(2);
    expect(Number(out.rows[0]['Bundle Burst Demand Units'])).toBeCloseTo(10, 2);
    expect(Number(out.rows[1]['Bundle Burst Demand Units'])).toBeCloseTo(3, 2);
    expect(Number(out.rows[0]['Total Component Burst Demand'])).toBeCloseTo(13, 2);
    expect(Number(out.rows[0]['Expected Burst Deficit'])).toBeCloseTo(3, 2);
    expect(out.rows[0]['Contention Ratio']).toBe('130.0%');
    expect(Number(out.rows[0]['Recommended Component Buffer'])).toBeGreaterThanOrEqual(13);
    expect(res.riskLevel).toBe('critical');
  });

  it('returns healthy with zero issues when stock vastly exceeds burst window demand', () => {
    const res = tool.run({
      syncLatencySeconds: 30,
      trafficMultiplier: 2,
      sharedComponentCsv: [
        'Component SKU,Component Stock,Bundle SKU,Bundle Hourly Velocity,Qty Per Bundle',
        'COMP-AMPLE,500,KIT-A,12,1',
        'COMP-AMPLE,500,KIT-B,6,1',
      ].join('\n'),
    });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
  });
});

describe('Tool 13: multi-location-safety-stock-allocator', () => {
  const tool = getTool('multi-location-safety-stock-allocator');

  it('preserves exact pool sum in both abundant (Phase 1 + Phase 2) and scarce (Phase 1 proportional) modes', () => {
    const res = tool.run({
      safetyDays: 5,
      locationCsv: [
        'SKU,Location,Daily Sales,Lead Time Days,Current Stock,Incoming Pool',
        // Abundant pool: Current = 22+145+15 = 182, max Incoming = 100 -> Total Pool = 282
        // Safety targets (5d): 90, 60, 30 (sum 180). Remaining 102 split by 18:12:6 -> 51, 34, 17
        'SKU-ABUNDANT,NJ,18,14,22,100',
        'SKU-ABUNDANT,LA,12,10,145,100',
        'SKU-ABUNDANT,TX,6,12,15,100',
        // Tricky non-divisible remainder pool: Current = 10+10+10 = 30, Incoming = 17 -> Total Pool = 47
        // Safety targets (5d): 5, 5, 5 (sum 15). Remaining 32 split equally 1:1:1 -> 11, 11, 10 => Finals 16, 16, 15 (sum=47)
        'SKU-PRIME,NJ,1,7,10,17',
        'SKU-PRIME,LA,1,7,10,17',
        'SKU-PRIME,TX,1,7,10,17',
        // Scarce pool: Current = 10+20 = 30, Incoming = 11 -> Total Pool = 41
        // Safety targets: 50, 25 (sum 75 > 41). Proportional largest remainder: 41 * 2/3 = 27.33 -> 27, 41 * 1/3 = 13.67 -> 14 (sum=41)
        'SKU-SCARCE,NJ,10,14,10,11',
        'SKU-SCARCE,LA,5,14,20,11',
      ].join('\n'),
    });

    const out = parseCsv(res.downloadableCsv.content);
    const bySku = (sku: string) => out.rows.filter((r) => r.SKU === sku);

    const abundantRows = bySku('SKU-ABUNDANT');
    expect(abundantRows.map((r) => Number(r['Final Allocated Qty']))).toEqual([141, 94, 47]);
    expect(abundantRows.reduce((s, r) => s + Number(r['Final Allocated Qty']), 0)).toBe(282);

    const primeRows = bySku('SKU-PRIME');
    expect(primeRows.reduce((s, r) => s + Number(r['Final Allocated Qty']), 0)).toBe(47);

    const scarceRows = bySku('SKU-SCARCE');
    expect(scarceRows.every((r) => Number(r['Phase 2 Demand Alloc']) === 0)).toBe(true);
    expect(scarceRows.map((r) => Number(r['Final Allocated Qty']))).toEqual([27, 14]);
    expect(scarceRows.reduce((s, r) => s + Number(r['Final Allocated Qty']), 0)).toBe(41);
    expect(res.riskLevel).toBe('critical');
  });

  it('returns healthy when every location already holds at least its safety floor', () => {
    const res = tool.run({
      safetyDays: 5,
      locationCsv: [
        'SKU,Location,Daily Sales,Lead Time Days,Current Stock,Incoming Pool',
        'SKU-OK,NJ,4,7,30,10',
        'SKU-OK,LA,2,7,20,10',
      ].join('\n'),
    });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
    const out = parseCsv(res.downloadableCsv.content);
    expect(out.rows.reduce((s, r) => s + Number(r['Final Allocated Qty']), 0)).toBe(60);
  });
});

describe('Tool 14: fulfillment-location-move-impact-calculator', () => {
  const tool = getTool('fulfillment-location-move-impact-calculator');

  it('catches un-restocked origin, un-deducted target, and negative target in restock_orig mode', () => {
    const res = tool.run({
      assumeOrigWasCommitted: 'restock_orig',
      moveEventsCsv: [
        'Order,SKU,Qty,Original Location,Target Location,Orig Available Before,Target Available Before,Actual Orig Available After,Actual Target Available After',
        'ORD-1,SKU-1,3,NJ,LA,10,8,10,5', // Missing +3 Orig restock (expected 13, actual 10 -> adj +3)
        'ORD-2,SKU-2,2,NJ,TX,15,10,17,10', // Missing -2 Target cut (expected 8, actual 10 -> adj -2)
        'ORD-3,SKU-3,1,TX,LA,5,0,4,-1', // Double cut TX (exp 6, act 4 -> adj +2) AND LA negative (-1)
        'ORD-4,SKU-4,4,NJ,TX,20,30,24,26', // Exact match
      ].join('\n'),
    });

    const out = parseCsv(res.downloadableCsv.content);
    expect(out.rows[0]['Expected Orig After']).toBe('13');
    expect(out.rows[0]['Orig Reconciliation Adj']).toBe('3');
    expect(out.rows[0]['Target Reconciliation Adj']).toBe('0');

    expect(out.rows[1]['Expected Target After']).toBe('8');
    expect(out.rows[1]['Target Reconciliation Adj']).toBe('-2');

    expect(out.rows[2]['Orig Reconciliation Adj']).toBe('2');
    expect(out.rows[2]['Diagnostic Status']).toContain('Target Negative Balance');

    expect(out.rows[3]['Diagnostic Status']).toBe('Reconciled (Exact)');
    expect(res.riskLevel).toBe('critical');
  });

  it('applies Orig Before expectation in transfer_uncommitted mode and returns healthy on exact match', () => {
    const res = tool.run({
      assumeOrigWasCommitted: 'transfer_uncommitted',
      moveEventsCsv: [
        'Order,SKU,Qty,Original Location,Target Location,Orig Available Before,Target Available Before,Actual Orig Available After,Actual Target Available After',
        'ORD-10,SKU-A,2,NJ,LA,10,12,10,10',
      ].join('\n'),
    });
    const out = parseCsv(res.downloadableCsv.content);
    expect(out.rows[0]['Expected Orig After']).toBe('10');
    expect(out.rows[0]['Expected Target After']).toBe('10');
    expect(out.rows[0]['Orig Reconciliation Adj']).toBe('0');
    expect(out.rows[0]['Target Reconciliation Adj']).toBe('0');
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
  });
});

describe('Tool 15: flash-sale-inventory-buffer-calculator', () => {
  const tool = getTool('flash-sale-inventory-buffer-calculator');

  it('computes exact Peak Units/Min, Race Exposure Buffer, and Safe Published Available Qty', () => {
    const res = tool.run({
      webhookDelaySec: 30, // 0.5 min
      cartHoldMinutes: 5, // total window = 5.5 min
      flashCsv: [
        'SKU,On Hand,Normal Hourly Sales,Flash Multiplier,Price',
        'DROP-1,50,12,15,100', // Peak = 180/60 = 3.0/min; burst = 3*5.5 = 16.5 -> buffer 17; safe = 33
        'DROP-2,10,30,10,50', // Peak = 5.0/min; burst = 27.5 -> buffer 28 >= 10 -> safe = 0 (critical)
      ].join('\n'),
    });

    const out = parseCsv(res.downloadableCsv.content);
    expect(Number(out.rows[0]['Peak Units Per Min'])).toBeCloseTo(3.0, 2);
    expect(Number(out.rows[0]['Burst Exposure Units'])).toBeCloseTo(16.5, 2);
    expect(out.rows[0]['Recommended Buffer Units']).toBe('17');
    expect(out.rows[0]['Safe Published Available Qty']).toBe('33');

    expect(out.rows[1]['Recommended Buffer Units']).toBe('28');
    expect(out.rows[1]['Safe Published Available Qty']).toBe('0');
    expect(res.riskLevel).toBe('critical');
  });

  it('returns healthy when buffer share is minimal relative to On Hand', () => {
    const res = tool.run({
      webhookDelaySec: 30,
      cartHoldMinutes: 5,
      flashCsv: 'SKU,On Hand,Normal Hourly Sales,Flash Multiplier,Price\nCORE-1,1000,4,5,25',
    });
    // Peak = 20/60 = 0.333/min; burst = 1.83 -> buffer 2 -> 0.2% of 1000 -> healthy
    const out = parseCsv(res.downloadableCsv.content);
    expect(out.rows[0]['Recommended Buffer Units']).toBe('2');
    expect(out.rows[0]['Safe Published Available Qty']).toBe('998');
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
  });
});

describe('Tool 16: master-child-sku-sync-ratio-calculator', () => {
  const tool = getTool('master-child-sku-sync-ratio-calculator');

  it('computes floor(max(0, master - buffer) / packSize) and detects shared virtual pool over-commitment', () => {
    const res = tool.run({
      masterBuffer: 3,
      packCsv: [
        'Master SKU,Master On Hand,Child SKU,Pack Size,Current Shopify Qty',
        // Usable = 40 - 3 = 37
        // Child maxes: 1pk=37, 3pk=12, 6pk=6, 12cs=3
        // Suppose each is <= individual cap (30, 5, 3, 1), STILL combined = 30 + 15 + 18 + 12 = 75 > 40!
        'CAN-MASTER,40,CAN-1PK,1,30',
        'CAN-MASTER,40,CAN-3PK,3,5',
        'CAN-MASTER,40,CAN-6PK,6,3',
        'CAN-MASTER,40,CAN-12CS,12,1',
      ].join('\n'),
    });

    const out = parseCsv(res.downloadableCsv.content);
    expect(out.rows.map((r) => Number(r['True Child Available']))).toEqual([37, 12, 6, 3]);
    expect(out.rows[0]['Master Pool Committed Total']).toBe('75');
    expect(out.rows[0]['Pool Over-Commit Units']).toBe('35');
    expect(res.riskLevel).toBe('critical');
    expect(res.issues.some((i) => i.itemKey === 'CAN-MASTER' && i.severity === 'critical')).toBe(
      true,
    );
  });

  it('returns healthy when combined virtual commitments stay within Master On Hand and child caps', () => {
    const res = tool.run({
      masterBuffer: 0,
      packCsv: [
        'Master SKU,Master On Hand,Child SKU,Pack Size,Current Shopify Qty',
        'BAR-MASTER,50,BAR-1PK,1,20',
        'BAR-MASTER,50,BAR-6PK,6,5', // 20 + 30 = 50 <= 50, and 20 <= 50, 5 <= 8
      ].join('\n'),
    });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
  });
});

describe('Tool 17: backorder-restock-eta-date-generator', () => {
  const tool = getTool('backorder-restock-eta-date-generator');

  it('advances Saturday (+2d) and Sunday (+1d) arrivals to Monday in UTC when skipWeekends=yes', () => {
    // 2026-05-01 is Friday.
    // Row 1: 5 + 7 + 2 = 14 base + ceil(14 * 10 / 100)=2 => 16 days => 2026-05-17 (Sunday) -> Mon 2026-05-18
    // Row 2: 5 + 8 + 2 = 15 base + 0 buffer => 15 days => 2026-05-16 (Saturday) -> Mon 2026-05-18
    const skipRes = tool.run({
      skipWeekends: 'yes',
      poCsv: [
        'SKU,PO Ship Date,Production Days,Transit Days,Receiving Days,Buffer Pct',
        'SKU-SUN,2026-05-01,5,7,2,10',
        'SKU-SAT,2026-05-01,5,8,2,0',
      ].join('\n'),
    });
    const skipOut = parseCsv(skipRes.downloadableCsv.content);
    expect(skipOut.rows[0]['Raw ETA Date']).toBe('2026-05-17');
    expect(skipOut.rows[0]['Weekend Shift Days']).toBe('1');
    expect(skipOut.rows[0]['Exact Restock ETA Date']).toBe('2026-05-18');
    expect(skipOut.rows[0]['ETA Weekday']).toBe('Monday');

    expect(skipOut.rows[1]['Raw ETA Date']).toBe('2026-05-16');
    expect(skipOut.rows[1]['Weekend Shift Days']).toBe('2');
    expect(skipOut.rows[1]['Exact Restock ETA Date']).toBe('2026-05-18');
    expect(skipOut.rows[1]['ETA Weekday']).toBe('Monday');

    // Verify skipWeekends = 'no' preserves exact calendar Sat/Sun dates
    const calRes = tool.run({
      skipWeekends: 'no',
      poCsv: 'SKU,PO Ship Date,Production Days,Transit Days,Receiving Days,Buffer Pct\nSKU-SAT,2026-05-01,5,8,2,0',
    });
    const calOut = parseCsv(calRes.downloadableCsv.content);
    expect(calOut.rows[0]['Exact Restock ETA Date']).toBe('2026-05-16');
    expect(calOut.rows[0]['ETA Weekday']).toBe('Saturday');
    expect(calRes.riskLevel).toBe('warning');
  });

  it('rejects invalid calendar dates like 2026-02-30 and returns healthy for clean weekday POs', () => {
    const badRes = tool.run({
      skipWeekends: 'yes',
      poCsv: 'SKU,PO Ship Date,Production Days,Transit Days,Receiving Days,Buffer Pct\nBAD-FEB,2026-02-30,5,5,2,10',
    });
    expect(badRes.riskLevel).toBe('critical');

    // 2026-05-04 (Mon) + 7+5+2 = 14 + ceil(1.4)=2 => 16 days => 2026-05-20 (Wednesday)
    const cleanRes = tool.run({
      skipWeekends: 'yes',
      poCsv: 'SKU,PO Ship Date,Production Days,Transit Days,Receiving Days,Buffer Pct\nGOOD-SKU,2026-05-04,7,5,2,10',
    });
    const cleanOut = parseCsv(cleanRes.downloadableCsv.content);
    expect(cleanOut.rows[0]['Exact Restock ETA Date']).toBe('2026-05-20');
    expect(cleanOut.rows[0]['ETA Weekday']).toBe('Wednesday');
    expect(cleanRes.riskLevel).toBe('healthy');
    expect(cleanRes.issues).toHaveLength(0);
  });
});

describe('Tool 18: zero-out-circuit-breaker-threshold-tuner', () => {
  const tool = getTool('zero-out-circuit-breaker-threshold-tuner');

  it('calculates exact p, sigma, clamps threshold inside [5%, 35%], and preserves strict <= balanced <= relaxed', () => {
    const strict = tool.run({
      totalActiveSkus: 1200,
      dailyNaturalStockouts: 18,
      syncsPerDay: 6,
      falsePositiveTolerance: 'strict',
      historicalIncidentsCsv: '',
    });
    const balanced = tool.run({
      totalActiveSkus: 1200,
      dailyNaturalStockouts: 18,
      syncsPerDay: 6,
      falsePositiveTolerance: 'balanced',
      historicalIncidentsCsv: '',
    });
    const relaxed = tool.run({
      totalActiveSkus: 1200,
      dailyNaturalStockouts: 18,
      syncsPerDay: 6,
      falsePositiveTolerance: 'relaxed',
      historicalIncidentsCsv: '',
    });

    // p = 18 / (1200 * 6) = 0.0025 => 0.250%
    expect(balanced.summaryMetrics[1].value).toBe('0.250%');
    // sigma = sqrt(0.0025 * 0.9975 / 1200) = 0.0014416... => 0.144%
    expect(balanced.summaryMetrics[1].subtext).toContain('0.144%');

    const getPct = (res: ReturnType<typeof tool.run>) => parseFloat(res.summaryMetrics[0].value);
    const sPct = getPct(strict);
    const bPct = getPct(balanced);
    const rPct = getPct(relaxed);

    expect(sPct).toBeGreaterThanOrEqual(5);
    expect(rPct).toBeLessThanOrEqual(35);
    expect(sPct).toBeLessThanOrEqual(bPct);
    expect(bPct).toBeLessThanOrEqual(rPct);
    expect(balanced.riskLevel).toBe('healthy');
    expect(balanced.issues).toHaveLength(0);

    // Extreme churn clamps cleanly to 35% without NaN
    const extreme = tool.run({
      totalActiveSkus: 100,
      dailyNaturalStockouts: 5000,
      syncsPerDay: 1,
      falsePositiveTolerance: 'relaxed',
      historicalIncidentsCsv: '',
    });
    expect(getPct(extreme)).toBe(35);
  });

  it('backtests historicalIncidentsCsv to mark BLOCKED vs PASSED for tuned vs 20% default', () => {
    const res = tool.run({
      totalActiveSkus: 1200,
      dailyNaturalStockouts: 18,
      syncsPerDay: 6,
      falsePositiveTolerance: 'balanced', // 12%
      historicalIncidentsCsv: [
        'Date,Supplier,Zeroed SKUs,Feed SKUs,Notes',
        '2026-10-01,Normal_Feed,6,1200,Natural sellout', // 0.5% -> PASSED / PASSED
        '2026-10-15,Partial_Drop,192,1200,Dropped 1 warehouse', // 16% -> BLOCKED (tuned 12%) / PASSED (20% default)
        '2026-11-01,Full_Crash,480,1200,Supplier N/A outage', // 40% -> BLOCKED / BLOCKED
      ].join('\n'),
    });

    const out = parseCsv(res.downloadableCsv.content);
    expect(out.rows).toHaveLength(3);
    expect(out.rows[0]['Verdict (Tuned)']).toBe('PASSED');
    expect(out.rows[0]['Verdict (20% Default)']).toBe('PASSED');

    expect(out.rows[1]['Verdict (Tuned)']).toBe('BLOCKED');
    expect(out.rows[1]['Verdict (20% Default)']).toBe('PASSED');

    expect(out.rows[2]['Verdict (Tuned)']).toBe('BLOCKED');
    expect(out.rows[2]['Verdict (20% Default)']).toBe('BLOCKED');
    expect(res.riskLevel).toBe('critical');
  });
});
