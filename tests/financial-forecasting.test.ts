import { describe, expect, it } from 'vitest';
import { parseCsv } from '@/lib/csv';
import { SITE_URL } from '@/lib/constants';
import { financialForecastingTools } from '@/tools/financial-forecasting';
import type { ToolDefinition } from '@/lib/types';

function getTool(slug: string): ToolDefinition {
  const found = financialForecastingTools.find((t) => t.slug === slug);
  if (!found) {
    throw new Error(`Expected tool with slug "${slug}" to exist`);
  }
  return found;
}

function assertNoNaNOrInfinity(text: string, context: string) {
  expect(text, `${context} should not contain NaN`).not.toMatch(/\bNaN\b/);
  expect(text, `${context} should not contain Infinity`).not.toMatch(/\bInfinity\b/);
}

describe('financialForecastingTools — Suite Contract & Metadata', () => {
  const EXPECTED_SLUGS = [
    'shopify-stockout-lost-revenue-calculator',
    'overselling-refund-chargeback-cost-estimator',
    'shopify-reorder-point-rop-calculator',
    'economic-order-quantity-eoq-shopify',
    'dead-stock-carrying-cost-calculator',
    'abc-inventory-classification-analyzer',
    'gmroi-gross-margin-inventory-return',
    'days-sales-of-inventory-dsi-calculator',
  ];

  it('exports the exact 8 financial-forecasting tools in order', () => {
    expect(financialForecastingTools.map((t) => t.slug)).toEqual(EXPECTED_SLUGS);
    for (const tool of financialForecastingTools) {
      expect(tool.category).toBe('financial-forecasting');
    }
  });

  it.each(EXPECTED_SLUGS)('%s satisfies full SEO, Playbook, Hook, and Sample Data contracts', (slug) => {
    const tool = getTool(slug);

    // SEO metadata
    expect(tool.title.length).toBeGreaterThan(10);
    expect(tool.seoTitle.length).toBeGreaterThan(10);
    expect(tool.metaDescription.length).toBeGreaterThan(40);
    expect(tool.seo.painPointHeadline.length).toBeGreaterThan(10);
    expect(tool.seo.painPointParagraphs).toHaveLength(3);
    for (const p of tool.seo.painPointParagraphs) {
      expect(p.length).toBeGreaterThan(80);
    }
    expect(tool.seo.howToSteps).toHaveLength(4);
    expect(tool.seo.technicalNotes.length).toBeGreaterThanOrEqual(3);
    expect(tool.seo.technicalNotes.length).toBeLessThanOrEqual(4);
    expect(tool.seo.faqs).toHaveLength(4);

    // Community Playbook
    expect(tool.communityPlaybook.targetCommunities.length).toBeGreaterThan(0);
    expect(tool.communityPlaybook.searchTriggers.length).toBeGreaterThan(0);
    expect(tool.communityPlaybook.threadArchetype.length).toBeGreaterThan(10);
    expect(tool.communityPlaybook.replyTemplate).toContain(`${SITE_URL}/tools/${slug}/`);
    expect(tool.communityPlaybook.replyTemplate.toLowerCase()).toContain('sandbox');

    // Run on sample data
    const sampleRes = tool.run(tool.sampleData);
    expect(sampleRes.summaryMetrics).toHaveLength(4);
    expect(sampleRes.issues.length).toBeGreaterThan(0);
    expect(sampleRes.riskLevel).not.toBe('healthy');
    expect(sampleRes.tablePreview).toBeDefined();
    expect(sampleRes.tablePreview!.rows.length).toBeGreaterThan(0);
    expect(sampleRes.downloadableCsv.content.length).toBeGreaterThan(20);
    expect(sampleRes.downloadableCsv.filename.endsWith('.csv')).toBe(true);
    expect(sampleRes.stockGuardHook.headline.length).toBeGreaterThan(5);
    expect(sampleRes.stockGuardHook.body.length).toBeGreaterThan(20);

    const parsedExport = parseCsv(sampleRes.downloadableCsv.content);
    expect(parsedExport.headers.length).toBeGreaterThan(3);
    expect(parsedExport.rows.length).toBeGreaterThan(0);

    for (const metric of sampleRes.summaryMetrics) {
      assertNoNaNOrInfinity(metric.value, `${slug} metric ${metric.label}`);
      if (metric.subtext) {
        assertNoNaNOrInfinity(metric.subtext, `${slug} metric subtext`);
      }
    }
    assertNoNaNOrInfinity(sampleRes.downloadableCsv.content, `${slug} csv export`);
  });

  it.each(EXPECTED_SLUGS)('%s handles empty, headers-only, and unknown-header CSVs gracefully', (slug) => {
    const tool = getTool(slug);
    const csvField = tool.inputs.find((f) => f.type === 'csv')!;

    // 1. Completely empty input object
    const emptyRes = tool.run({});
    expect(emptyRes.summaryMetrics).toHaveLength(4);
    expect(emptyRes.issues.length).toBeGreaterThan(0);
    assertNoNaNOrInfinity(JSON.stringify(emptyRes), `${slug} empty input`);

    // 2. Whitespace only
    const wsRes = tool.run({ [csvField.id]: '   \n\n  ' });
    expect(wsRes.summaryMetrics).toHaveLength(4);
    expect(wsRes.issues.length).toBeGreaterThan(0);

    // 3. Headers only
    const headersOnly = `${csvField.placeholder}\n`;
    const headerRes = tool.run({ [csvField.id]: headersOnly });
    expect(headerRes.summaryMetrics).toHaveLength(4);
    expect(headerRes.issues.length).toBeGreaterThan(0);

    // 4. Unrecognized headers
    const wrongRes = tool.run({ [csvField.id]: 'Foo,Bar,Baz\n1,2,3' });
    expect(wrongRes.summaryMetrics).toHaveLength(4);
    expect(wrongRes.issues.length).toBeGreaterThan(0);
    expect(wrongRes.riskLevel).toBe('warning');
  });
});

describe('Tool 19: shopify-stockout-lost-revenue-calculator', () => {
  const tool = getTool('shopify-stockout-lost-revenue-calculator');

  it('computes Lost Gross Revenue, Lost Gross Profit, Wasted Ads, Lost Future LTV, and Starter ROI accurately', () => {
    // 10 units/day * 5 days = 50 lost units
    // Price $100, COGS $40 => margin $60/unit, grossMarginRatio = 0.60
    // Lost Gross Revenue = 10 * 100 * 5 = $5,000
    // Lost Gross Profit = 10 * 60 * 5 = $3,000
    // Wasted Ad Spend = $80 * 5 = $400
    // Lost Future LTV = 50 * 0.20 * $50 * 0.60 = $300
    // Total Economic Damage = 3000 + 400 + 300 = $3,700
    // Starter ROI ($19/mo) = 3700 / 19 = 194.7x
    const res = tool.run({
      stockoutCsv: `SKU,Avg Daily Units,Selling Price,Unit COGS,Stockout Days,Daily Ad Spend
TEST-HERO,10,$100.00,$40.00,5,$80.00`,
      customerChurnPct: 20,
      repeatOrderValue: 50,
    });

    expect(res.riskLevel).toBe('critical');
    expect(res.summaryMetrics[0].value).toBe('$3,700');
    expect(res.summaryMetrics[1].value).toBe('$5,000');
    expect(res.summaryMetrics[2].value).toBe('$400.00');
    expect(res.summaryMetrics[3].value).toBe('194.7x');

    const exported = parseCsv(res.downloadableCsv.content);
    expect(exported.rows[0]['Lost Gross Revenue']).toBe('5000.00');
    expect(exported.rows[0]['Lost Gross Profit']).toBe('3000.00');
    expect(exported.rows[0]['Wasted Ad Spend']).toBe('400.00');
    expect(exported.rows[0]['Lost Future LTV']).toBe('300.00');
    expect(exported.rows[0]['Total Economic Damage']).toBe('3700.00');
  });

  it('returns healthy with zero issues when Stockout Days is 0 across all SKUs', () => {
    const res = tool.run({
      stockoutCsv: `SKU,Avg Daily Units,Selling Price,Unit COGS,Stockout Days,Daily Ad Spend
HEALTHY-A,15,60.00,20.00,0,50.00
HEALTHY-B,8,40.00,12.00,0,0.00`,
      customerChurnPct: 22,
      repeatOrderValue: 65,
    });

    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
    expect(res.summaryMetrics[0].value).toBe('$0.00');
  });

  it('handles semicolon CSV, UTF-8 BOM, and N/A or negative malformed cells without crashing', () => {
    const res = tool.run({
      stockoutCsv: `\uFEFFSKU;Avg Daily Units;Selling Price;Unit COGS;Stockout Days;Daily Ad Spend
BAD-SKU;N/A;50.00;-10.00;4;TBD`,
      customerChurnPct: 22,
      repeatOrderValue: 65,
    });

    expect(res.summaryMetrics).toHaveLength(4);
    expect(res.issues.length).toBeGreaterThan(0);
    assertNoNaNOrInfinity(res.downloadableCsv.content, 'malformed stockout');
  });
});

describe('Tool 20: overselling-refund-chargeback-cost-estimator', () => {
  const tool = getTool('overselling-refund-chargeback-cost-estimator');

  it('calculates unrecoverable gateway fees, CX labor, coupons, and chargeback costs accurately', () => {
    // 100 oversold orders, $100 AOV, $10 coupon
    // Gateway = 100 * (100 * 0.029 + 0.30) = 100 * 3.20 = $320.00
    // Support = 100 * 6.50 = $650.00
    // Coupons = 100 * 10 = $1,000.00
    // Chargebacks = 100 * 0.02 * 15 = $30.00
    // Total Direct Cost = 320 + 650 + 1000 + 30 = $2,000.00
    const res = tool.run({
      oversellCsv: `SKU,Oversold Orders,Avg Order Value,Apology Coupon
FLASH-DROP-1,100,100.00,10.00`,
      gatewayPct: 2.9,
      gatewayFixed: 0.3,
      supportCostPerOrder: 6.5,
      chargebackRatePct: 2.0,
      chargebackFee: 15,
    });

    expect(res.riskLevel).toBe('critical');
    expect(res.summaryMetrics[0].value).toBe('$2,000');
    expect(res.summaryMetrics[1].value).toBe('$320.00');
    expect(res.summaryMetrics[2].value).toBe('$1,650');
    expect(res.summaryMetrics[3].value).toBe('$30.00');
    expect(
      res.issues.some((i) => i.issue.includes('0.90% Visa/Mastercard')),
    ).toBe(true);
  });

  it('triggers Visa/MC threshold alert at >= 0.9% and suppresses it at 0.8%', () => {
    const atThreshold = tool.run({
      oversellCsv: `SKU,Oversold Orders,Avg Order Value,Apology Coupon\nSKU-1,5,50,0`,
      chargebackRatePct: 0.9,
    });
    expect(atThreshold.issues.some((i) => i.issue.includes('0.90%'))).toBe(true);

    const belowThreshold = tool.run({
      oversellCsv: `SKU,Oversold Orders,Avg Order Value,Apology Coupon\nSKU-1,5,50,0`,
      chargebackRatePct: 0.8,
    });
    expect(belowThreshold.issues.some((i) => i.issue.includes('0.90%'))).toBe(false);
  });

  it('reports healthy with zero issues when oversold orders are 0', () => {
    const res = tool.run({
      oversellCsv: `SKU,Oversold Orders,Avg Order Value,Apology Coupon\nOK-SKU,0,85,5`,
      chargebackRatePct: 2.0,
    });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
  });
});

describe('Tool 21: shopify-reorder-point-rop-calculator', () => {
  const tool = getTool('shopify-reorder-point-rop-calculator');

  it('computes exact Safety Stock, ROP, Days Until ROP, Status, and Suggested PO Qty', () => {
    // SKU-REORDER:
    //   Safety Stock = ceil(20*15 - 10*10) = 200
    //   ROP = ceil(10*10 + 200) = 300
    //   Current = 250 <= 300 => REORDER NOW, Days = (250-300)/10 = -5
    //   Suggested PO = ceil(10*(10+30) + 200 - 250) = 350
    // SKU-APPROACHING:
    //   Safety Stock = ceil(15*12 - 10*10) = 80
    //   ROP = ceil(10*10 + 80) = 180
    //   Current = 230 => Days = (230-180)/10 = 5.0 (<=7 => APPROACHING ROP)
    //   Suggested PO = ceil(10*(10+30) + 80 - 230) = 250
    // SKU-HEALTHY:
    //   Safety Stock = ceil(10*10 - 10*10) = 0
    //   ROP = 100
    //   Current = 600 => Days = 50 (>7 => HEALTHY), Suggested PO = max(0, 400 - 600) = 0
    const res = tool.run({
      ropCsv: `SKU,Current Available,Avg Daily Sales,Max Daily Sales,Avg Lead Time Days,Max Lead Time Days,Target Days Cover
SKU-REORDER,250,10,20,10,15,30
SKU-APPROACHING,230,10,15,10,12,30
SKU-HEALTHY,600,10,10,10,10,30`,
    });

    const exported = parseCsv(res.downloadableCsv.content);
    expect(exported.rows[0]['Safety Stock']).toBe('200');
    expect(exported.rows[0]['ROP']).toBe('300');
    expect(exported.rows[0]['Days Until ROP']).toBe('-5');
    expect(exported.rows[0]['Status']).toBe('REORDER NOW');
    expect(exported.rows[0]['Suggested PO Qty']).toBe('350');

    expect(exported.rows[1]['Safety Stock']).toBe('80');
    expect(exported.rows[1]['ROP']).toBe('180');
    expect(exported.rows[1]['Days Until ROP']).toBe('5');
    expect(exported.rows[1]['Status']).toBe('APPROACHING ROP');
    expect(exported.rows[1]['Suggested PO Qty']).toBe('250');

    expect(exported.rows[2]['Status']).toBe('HEALTHY');
    expect(exported.rows[2]['Suggested PO Qty']).toBe('0');
  });

  it('handles IEEE-754 decimal multiplication cleanly without off-by-1 ceil bugs', () => {
    // 0.14 * 100 === 14.000000000000002 in raw JS float! safeCeil must yield 14, not 15.
    const res = tool.run({
      ropCsv: `SKU,Current Available,Avg Daily Sales,Max Daily Sales,Avg Lead Time Days,Max Lead Time Days,Target Days Cover
FLOAT-EDGE,50,0.14,0.14,100,100,30`,
    });

    const exported = parseCsv(res.downloadableCsv.content);
    expect(exported.rows[0]['Safety Stock']).toBe('0');
    expect(exported.rows[0]['ROP']).toBe('14');
    expect(exported.rows[0]['Status']).toBe('HEALTHY');
  });

  it('returns healthy with empty issues when all SKUs exceed ROP by > 7 days', () => {
    const res = tool.run({
      ropCsv: `SKU,Current Available,Avg Daily Sales,Max Daily Sales,Avg Lead Time Days,Max Lead Time Days,Target Days Cover
SAFE-SKU,500,5,8,7,10,30`,
    });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
  });
});

describe('Tool 22: economic-order-quantity-eoq-shopify', () => {
  const tool = getTool('economic-order-quantity-eoq-shopify');

  it('computes Wilson EOQ, rounds up to Case Pack, floors at MOQ, and quantifies exact annual savings', () => {
    // D=1000, Cost=$10, Ordering=$50, Holding=20% ($2/unit)
    // Raw EOQ = sqrt(2 * 1000 * 50 / 2) = sqrt(50000) = 223.6068
    // Case Pack = 24, MOQ = 100 => ceil(223.6068 / 24) * 24 = 10 * 24 = 240
    // Current Qty = 50:
    //   Current Cost = (1000/50)*50 + (50/2)*2 = 1000 + 50 = $1,050.00
    //   Optimal Cost = (1000/240)*50 + (240/2)*2 = 208.3333 + 240 = $448.3333
    //   Annual Savings = 1050 - 448.3333 = $601.67
    //   Optimal Orders/Yr = 1000 / 240 = 4.17
    const res = tool.run({
      eoqCsv: `SKU,Annual Demand Units,Unit Cost,Ordering Cost Per PO,Holding Cost Pct,Supplier MOQ,Case Pack,Current Order Qty
WIDGET-PRO,1000,10.00,50.00,20,100,24,50`,
    });

    const exported = parseCsv(res.downloadableCsv.content);
    expect(Number(exported.rows[0]['Raw EOQ'])).toBeCloseTo(223.61, 2);
    expect(exported.rows[0]['Optimal EOQ (MOQ & Case Pack)']).toBe('240');
    expect(Number(exported.rows[0]['Optimal Orders Per Year'])).toBeCloseTo(4.17, 2);
    expect(exported.rows[0]['Current Annual Total Cost']).toBe('1050.00');
    expect(exported.rows[0]['Optimal Annual Total Cost']).toBe('448.33');
    expect(exported.rows[0]['Annual Savings']).toBe('601.67');
  });

  it('enforces MOQ floor and then aligns up to Case Pack when MOQ > raw EOQ', () => {
    // Raw EOQ = sqrt(2*500*25 / (10*0.25)) = sqrt(25000 / 2.5) = 100
    // MOQ = 150, Case Pack = 24 => ceil(max(100, 150) / 24) * 24 = ceil(6.25)*24 = 7*24 = 168
    const res = tool.run({
      eoqCsv: `SKU,Annual Demand Units,Unit Cost,Ordering Cost Per PO,Holding Cost Pct,Supplier MOQ,Case Pack,Current Order Qty
MOQ-TEST,500,10,25,25,150,24,168`,
    });

    const exported = parseCsv(res.downloadableCsv.content);
    expect(exported.rows[0]['Optimal EOQ (MOQ & Case Pack)']).toBe('168');
    expect(Number(exported.rows[0]['Optimal EOQ (MOQ & Case Pack)']) % 24).toBe(0);
    expect(Number(exported.rows[0]['Optimal EOQ (MOQ & Case Pack)'])).toBeGreaterThanOrEqual(150);
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
  });
});

describe('Tool 23: dead-stock-carrying-cost-calculator', () => {
  const tool = getTool('dead-stock-carrying-cost-calculator');

  it('calculates Tied-Up Capital, Accrued Cost, 90d Burn, Break-Even Liquidation Price, and Clearance Tiers', () => {
    // SKU-DEAD: 100 units, $20 cost, $50 price, 365 days in stock, 0 monthly sold, 28% rate
    // Tied-Up Capital = $2,000
    // Accrued Cost = 2000 * 0.28 * (365/365) = $560.00
    // Projected 90d Burn = 2000 * 0.28 * (90/365) = $138.08
    // Future 90d Unit Cost = 20 * 0.28 * (90/365) = 1.38082...
    // Break-Even Liquidation Price = 20 - 1.38082 = $18.62
    // Tier = 50%
    const res = tool.run({
      agingCsv: `SKU,Units On Hand,Unit Cost,Selling Price,Days In Stock,Monthly Units Sold
SKU-DEAD,100,20.00,50.00,365,0
SKU-SLOW,160,10.00,30.00,140,20
SKU-MILD,100,10.00,30.00,95,25
SKU-FAST,50,10.00,30.00,20,100`,
      annualCarryingRatePct: 28,
    });

    const exported = parseCsv(res.downloadableCsv.content);
    expect(exported.rows[0]['Tied-Up Capital']).toBe('2000.00');
    expect(exported.rows[0]['Accrued Carrying Cost']).toBe('560.00');
    expect(exported.rows[0]['Projected 90-Day Burn']).toBe('138.08');
    expect(exported.rows[0]['Break-Even Liquidation Price']).toBe('18.62');
    expect(exported.rows[0]['Recommended Discount Pct']).toBe('50%');

    // SKU-SLOW: 160/20 = 8 months supply => 35%
    expect(exported.rows[1]['Months Supply Remaining']).toBe('8');
    expect(exported.rows[1]['Recommended Discount Pct']).toBe('35%');

    // SKU-MILD: 100/25 = 4 months supply => 20%
    expect(exported.rows[2]['Months Supply Remaining']).toBe('4');
    expect(exported.rows[2]['Recommended Discount Pct']).toBe('20%');

    // SKU-FAST: 50/100 = 0.5 months supply, 20 days => 0%
    expect(exported.rows[3]['Months Supply Remaining']).toBe('0.5');
    expect(exported.rows[3]['Recommended Discount Pct']).toBe('0%');
  });

  it('reports healthy when all SKUs turn under 3 months with < 90 days in stock', () => {
    const res = tool.run({
      agingCsv: `SKU,Units On Hand,Unit Cost,Selling Price,Days In Stock,Monthly Units Sold
FAST-1,100,12,35,30,80`,
      annualCarryingRatePct: 28,
    });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
  });
});

describe('Tool 24: abc-inventory-classification-analyzer', () => {
  const tool = getTool('abc-inventory-classification-analyzer');

  it('enforces exact Pareto 80/15/5 boundaries and flags Grade A <14d & Grade C >120d', () => {
    // Total Revenue = 5000 + 3000 + 1000 + 500 + 300 + 200 = 10,000
    // Cumulative shares:
    //   SKU-A1: 5000 => 50.0% => Grade A (10 units on hand, 50/90 = 0.555/d => 18d cover >= 14d)
    //   SKU-A2: 5000+3000=8000 => 80.0% => Grade A (5 units on hand, 300/90 = 3.333/d => 1.5d cover < 14d => CRITICAL!)
    //   SKU-B1: +1000=9000 => 90.0% => Grade B
    //   SKU-B2: +500=9500 => 95.0% => Grade B
    //   SKU-C1: +300=9800 => 98.0% => Grade C (100 units on hand, 30/90=0.333/d => 300d cover > 120d => WARNING!)
    //   SKU-C2: +200=10000 => 100.0% => Grade C (10 units on hand, 20/90=0.222/d => 45d cover <= 120d)
    const res = tool.run({
      salesCsv: `SKU,Title,Units Sold 90d,Unit Price,Unit Cost,Units On Hand
SKU-C2,Small Item,20,10,3,10
SKU-A2,Urgent Winner,300,10,3,5
SKU-C1,Hoarding Item,30,10,4,100
SKU-A1,Top Winner,500,10,3,100
SKU-B2,Mid B2,50,10,3,20
SKU-B1,Mid B1,100,10,3,40`,
    });

    const exported = parseCsv(res.downloadableCsv.content);
    // Verify descending sort order
    expect(exported.rows.map((r) => r['SKU'])).toEqual([
      'SKU-A1',
      'SKU-A2',
      'SKU-B1',
      'SKU-B2',
      'SKU-C1',
      'SKU-C2',
    ]);
    expect(exported.rows.map((r) => r['ABC Grade'])).toEqual(['A', 'A', 'B', 'B', 'C', 'C']);
    expect(exported.rows[1]['Diagnostic Flag']).toBe('URGENT STOCKOUT THREAT (<14d)');
    expect(exported.rows[4]['Diagnostic Flag']).toBe('HOARDING CAPITAL (>120d)');
    expect(res.riskLevel).toBe('critical');
    expect(res.summaryMetrics[0].value).toBe('80%');
    expect(res.summaryMetrics[1].value).toBe('1');
  });

  it('always assigns top 1 revenue SKU to Grade A even if it alone exceeds 80% of total revenue', () => {
    const res = tool.run({
      salesCsv: `SKU,Title,Units Sold 90d,Unit Price,Unit Cost,Units On Hand
MEGA-HERO,Mega Hero,920,10,3,400
SMALL-1,Small One,50,10,3,20
SMALL-2,Small Two,30,10,3,10`,
    });

    const exported = parseCsv(res.downloadableCsv.content);
    expect(exported.rows[0]['SKU']).toBe('MEGA-HERO');
    expect(exported.rows[0]['Cumulative Share Pct']).toBe('92');
    expect(exported.rows[0]['ABC Grade']).toBe('A');
    expect(exported.rows[1]['ABC Grade']).toBe('C');
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
  });
});

describe('Tool 25: gmroi-gross-margin-inventory-return', () => {
  const tool = getTool('gmroi-gross-margin-inventory-return');

  it('computes Gross Margin $, Gross Margin %, Turnover, GMROI, and STAR/SOLID/CASH TRAP tiers accurately', () => {
    // STAR: Rev 10000, COGS 4000 => GM$ 6000 (60%), AvgInv 2000 => Turn 2.00x, GMROI 3.00
    // SOLID-HIGH: Rev 10000, COGS 4020 => GM$ 5980, AvgInv 2000 => GMROI 2.99
    // SOLID-LOW: Rev 6000, COGS 3000 => GM$ 3000, AvgInv 2000 => GMROI 1.50
    // CASH-TRAP: Rev 5980, COGS 3000 => GM$ 2980, AvgInv 2000 => GMROI 1.49
    const res = tool.run({
      gmroiCsv: `SKU,Category,Annual Revenue,Annual COGS,Avg Inventory At Cost
STAR-300,Core,10000,4000,2000
SOLID-299,Core,10000,4020,2000
SOLID-150,Core,6000,3000,2000
TRAP-149,Tail,5980,3000,2000`,
    });

    const exported = parseCsv(res.downloadableCsv.content);
    expect(exported.rows[0]['GMROI']).toBe('3.00');
    expect(exported.rows[0]['Classification']).toBe('STAR');
    expect(exported.rows[1]['GMROI']).toBe('2.99');
    expect(exported.rows[1]['Classification']).toBe('SOLID');
    expect(exported.rows[2]['GMROI']).toBe('1.50');
    expect(exported.rows[2]['Classification']).toBe('SOLID');
    expect(exported.rows[3]['GMROI']).toBe('1.49');
    expect(exported.rows[3]['Classification']).toBe('CASH TRAP');
    expect(res.riskLevel).toBe('warning');
  });

  it('flags GMROI < 1.00 as critical and returns healthy when all SKUs are >= 1.50', () => {
    const crit = tool.run({
      gmroiCsv: `SKU,Category,Annual Revenue,Annual COGS,Avg Inventory At Cost
DUD-SKU,Bags,3000,2200,1000`,
    });
    expect(crit.riskLevel).toBe('critical');
    expect(crit.issues[0].severity).toBe('critical');

    const healthy = tool.run({
      gmroiCsv: `SKU,Category,Annual Revenue,Annual COGS,Avg Inventory At Cost
WINNER-1,Skincare,12000,3000,2000`,
    });
    expect(healthy.riskLevel).toBe('healthy');
    expect(healthy.issues).toHaveLength(0);
  });
});

describe('Tool 26: days-sales-of-inventory-dsi-calculator', () => {
  const tool = getTool('days-sales-of-inventory-dsi-calculator');

  it('computes Financial DSI, Unit Days of Supply, Stockout Buffer Margin, and Flags accurately', () => {
    // SKU-RISK: 100 units * $10 = $1,000, 30d COGS = $3,000 => DSI = (1000/3000)*30 = 10d
    //   30d Units = 300 (10/d) => Unit Days = 10d, Lead Time = 14d => Buffer = -4d => STOCKOUT RISK
    // SKU-OPT: 450 units * $10 = $4,500, 30d COGS = $3,000 => DSI = 45d
    //   30d Units = 300 (10/d) => Unit Days = 45d, Lead Time = 14d => Buffer = 31d => OPTIMAL
    // SKU-OVER: 1200 units * $10 = $12,000, 30d COGS = $3,000 => DSI = 120d
    //   30d Units = 300 (10/d) => Unit Days = 120d, Lead Time = 14d => Buffer = 106d => OVERSTOCK
    const res = tool.run({
      dsiCsv: `SKU,Units On Hand,Unit Cost,Last 30d COGS,Last 30d Units Sold,Lead Time Days
SKU-RISK,100,10,3000,300,14
SKU-OPT,450,10,3000,300,14
SKU-OVER,1200,10,3000,300,14`,
    });

    const exported = parseCsv(res.downloadableCsv.content);
    expect(exported.rows[0]['Financial DSI Days']).toBe('10');
    expect(exported.rows[0]['Unit Days of Supply']).toBe('10');
    expect(exported.rows[0]['Stockout Buffer Margin Days']).toBe('-4');
    expect(exported.rows[0]['Flag']).toBe('STOCKOUT RISK');

    expect(exported.rows[1]['Financial DSI Days']).toBe('45');
    expect(exported.rows[1]['Stockout Buffer Margin Days']).toBe('31');
    expect(exported.rows[1]['Flag']).toBe('OPTIMAL');

    expect(exported.rows[2]['Financial DSI Days']).toBe('120');
    expect(exported.rows[2]['Stockout Buffer Margin Days']).toBe('106');
    expect(exported.rows[2]['Flag']).toBe('OVERSTOCK');
    expect(res.riskLevel).toBe('critical');
  });

  it('reports healthy with zero issues when all SKUs are OPTIMAL', () => {
    const res = tool.run({
      dsiCsv: `SKU,Units On Hand,Unit Cost,Last 30d COGS,Last 30d Units Sold,Lead Time Days
BALANCED-1,400,10,3000,300,14`,
    });
    expect(res.riskLevel).toBe('healthy');
    expect(res.issues).toHaveLength(0);
  });
});
