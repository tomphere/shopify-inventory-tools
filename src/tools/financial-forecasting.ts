import {
  findColumn,
  formatCurrency,
  formatNumber,
  getCell,
  parseCsv,
  parseNumberSafe,
  stringifyCsv,
} from '@/lib/csv';
import { SITE_URL } from '@/lib/constants';
import type {
  DiagnosticIssue,
  DownloadableFile,
  SummaryMetric,
  TablePreview,
  ToolDefinition,
  ToolRunResult,
} from '@/lib/types';

function cleanZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function roundTo(val: number, decimals = 2): number {
  if (!Number.isFinite(val)) return 0;
  const factor = 10 ** decimals;
  return cleanZero(Math.round((val + Number.EPSILON) * factor) / factor);
}

function safeCeil(val: number): number {
  if (!Number.isFinite(val)) return 0;
  const nearestInt = Math.round(val);
  if (Math.abs(val - nearestInt) < 1e-9) {
    return cleanZero(nearestInt);
  }
  return cleanZero(Math.ceil(val));
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function readStringParam(values: Record<string, string | number>, key: string): string {
  const raw = values?.[key];
  if (raw === undefined || raw === null) return '';
  return String(raw);
}

function readNumParam(
  values: Record<string, string | number>,
  key: string,
  fallback: number,
  opts?: { min?: number; max?: number },
): number {
  const raw = values?.[key];
  const parsed = parseNumberSafe(raw);
  let num = parsed.value === null ? fallback : parsed.value;
  if (!Number.isFinite(num)) num = fallback;
  if (opts?.min !== undefined) num = Math.max(opts.min, num);
  if (opts?.max !== undefined) num = Math.min(opts.max, num);
  return cleanZero(num);
}

function parseCellNumber(
  row: Record<string, string>,
  headers: string[],
  aliases: string[],
  sku: string,
  fieldLabel: string,
  issues: DiagnosticIssue[],
  opts?: { allowNegative?: boolean; defaultIfBlank?: number; fallback?: number },
): number {
  const raw = getCell(row, headers, aliases);
  if (!raw && opts?.defaultIfBlank !== undefined) {
    return opts.defaultIfBlank;
  }
  const parsed = parseNumberSafe(raw);
  if (parsed.value === null) {
    if (raw) {
      issues.push({
        severity: 'warning',
        itemKey: sku,
        scope: fieldLabel,
        issue: `Non-numeric value "${raw}" in ${fieldLabel}`,
        impact: `Treated as ${opts?.fallback ?? 0} so financial totals do not become NaN.`,
        fixApplied: `Normalized "${raw}" → ${opts?.fallback ?? 0}`,
      });
    }
    return opts?.fallback ?? 0;
  }
  if (!opts?.allowNegative && parsed.value < 0) {
    issues.push({
      severity: 'warning',
      itemKey: sku,
      scope: fieldLabel,
      issue: `Negative value (${parsed.value}) in ${fieldLabel}`,
      impact: `Clamped to 0 to avoid distorting cost or revenue totals.`,
      fixApplied: `Clamped ${parsed.value} → 0`,
    });
    return 0;
  }
  return cleanZero(parsed.value);
}

function buildEmptyInputResult(params: {
  slug: string;
  headline: string;
  expectedColumns: string[];
  exportFilename: string;
  exportButtonLabel: string;
  metricLabels: [string, string, string, string];
  stockGuardHook: ToolRunResult['stockGuardHook'];
}): ToolRunResult {
  const summaryMetrics: SummaryMetric[] = [
    { label: params.metricLabels[0], value: '$0.00', subtext: 'Awaiting valid CSV rows', tone: 'neutral' },
    { label: params.metricLabels[1], value: '0', subtext: 'No data rows parsed', tone: 'neutral' },
    { label: params.metricLabels[2], value: '$0.00', subtext: 'Paste or upload CSV', tone: 'neutral' },
    { label: params.metricLabels[3], value: '0', subtext: 'Load sample data to preview', tone: 'neutral' },
  ];

  const downloadableCsv: DownloadableFile = {
    filename: params.exportFilename,
    buttonLabel: params.exportButtonLabel,
    content: stringifyCsv(params.expectedColumns, []),
    mimeType: 'text/csv;charset=utf-8',
  };

  return {
    riskLevel: 'warning',
    headline: params.headline,
    summary: `No parseable data rows were found. Paste a CSV with columns: ${params.expectedColumns.join(', ')}, or click "Load Sample Faulty Shopify CSV" to inspect a live benchmark.`,
    summaryMetrics,
    issues: [
      {
        severity: 'warning',
        itemKey: 'CSV Input',
        scope: 'Parser',
        issue: 'No inventory data rows detected in CSV input',
        impact: 'Calculations cannot run until at least one SKU row and header line are supplied.',
        fixApplied: `Provide comma-, semicolon-, or tab-delimited columns: ${params.expectedColumns.join(', ')}`,
      },
    ],
    tablePreview: {
      title: 'Awaiting CSV Input',
      headers: params.expectedColumns,
      rows: [],
    },
    downloadableCsv,
    stockGuardHook: params.stockGuardHook,
  };
}

function buildMissingColumnsResult(params: {
  expectedColumns: string[];
  detectedHeaders: string[];
  missingColumns: string[];
  exportFilename: string;
  exportButtonLabel: string;
  metricLabels: [string, string, string, string];
  stockGuardHook: ToolRunResult['stockGuardHook'];
}): ToolRunResult {
  return {
    riskLevel: 'warning',
    headline: 'Required CSV columns were not recognized',
    summary: `Detected headers [${params.detectedHeaders.join(', ')}], but could not locate: ${params.missingColumns.join(', ')}. Rename or map those columns and re-run.`,
    summaryMetrics: [
      { label: params.metricLabels[0], value: '$0.00', subtext: 'Missing required columns', tone: 'warning' },
      { label: params.metricLabels[1], value: '0', subtext: '0 valid rows analyzed', tone: 'neutral' },
      { label: params.metricLabels[2], value: '$0.00', subtext: 'Check header mapping', tone: 'neutral' },
      { label: params.metricLabels[3], value: '0', subtext: 'Load sample to compare format', tone: 'neutral' },
    ],
    issues: [
      {
        severity: 'warning',
        itemKey: 'CSV Headers',
        scope: 'Schema Validation',
        issue: `Missing required columns: ${params.missingColumns.join(', ')}`,
        impact: 'Metrics could not be computed accurately from unrecognized column names.',
        fixApplied: `Use expected column names: ${params.expectedColumns.join(', ')}`,
      },
    ],
    tablePreview: {
      title: 'Schema Mismatch — Expected Columns',
      headers: params.expectedColumns,
      rows: [],
    },
    downloadableCsv: {
      filename: params.exportFilename,
      buttonLabel: params.exportButtonLabel,
      content: stringifyCsv(params.expectedColumns, []),
      mimeType: 'text/csv;charset=utf-8',
    },
    stockGuardHook: params.stockGuardHook,
  };
}

// ============================================================================
// TOOL 19: Shopify Stockout Lost Revenue & LTV Damage Calculator
// ============================================================================

const STOCKOUT_SAMPLE_CSV = `SKU,Avg Daily Units,Selling Price,Unit COGS,Stockout Days,Daily Ad Spend
LINEN-DRESS-BLK-M,18,88.00,26.00,7,185.00
HYDRATE-SERUM-30ML,24,54.00,11.50,5,140.00
MERINO-HOODIE-GRY-L,9,118.00,42.00,10,95.00
TRAVEL-MUG-SAGE,14,34.00,9.80,3,0.00
CANVAS-TOTE-TAN,6,42.00,14.00,0,45.00`;

const stockoutLostRevenueTool: ToolDefinition = {
  slug: 'shopify-stockout-lost-revenue-calculator',
  category: 'financial-forecasting',
  shortName: 'Stockout Cost Calculator',
  title: 'Shopify Stockout Lost Revenue & LTV Damage Calculator',
  seoTitle: 'Shopify Stockout Lost Revenue & LTV Damage Calculator | Free CSV Tool',
  metaDescription:
    'Quantify exact lost gross revenue, lost margin, wasted Meta/Google ad spend, and churned customer LTV from Shopify stockouts—and see the ROI vs StockGuard.',
  h1: 'Shopify Stockout Lost Revenue & LTV Damage Calculator',
  subtitle:
    'Calculate the true financial damage of out-of-stock SKUs—combining missed gross profit, ad spend burned on OOS product pages, and permanent repeat-customer churn.',
  badge: 'Financial Impact · Tool 19',
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV',
  inputs: [
    {
      id: 'stockoutCsv',
      label: 'Stockout SKU Impact CSV',
      type: 'csv',
      rows: 7,
      placeholder: 'SKU, Avg Daily Units, Selling Price, Unit COGS, Stockout Days, Daily Ad Spend',
      helperText:
        'Required columns: SKU, Avg Daily Units, Selling Price, Unit COGS, Stockout Days, Daily Ad Spend (supports comma, semicolon, or tab CSV).',
    },
    {
      id: 'customerChurnPct',
      label: 'Stockout Customer Churn Rate (%)',
      type: 'number',
      defaultValue: 22,
      helperText: 'Share of first-time or loyal shoppers who buy from a competitor instead of waiting (industry average: 21–25%).',
    },
    {
      id: 'repeatOrderValue',
      label: 'Average Repeat Order Value ($)',
      type: 'number',
      defaultValue: 65,
      helperText: 'Expected future order value lost per churned buyer over the next 12 months.',
    },
  ],
  sampleData: {
    stockoutCsv: STOCKOUT_SAMPLE_CSV,
    customerChurnPct: 22,
    repeatOrderValue: 65,
  },
  run(values) {
    const csvText = readStringParam(values, 'stockoutCsv');
    const churnPct = readNumParam(values, 'customerChurnPct', 22, { min: 0, max: 100 });
    const repeatOrderValue = readNumParam(values, 'repeatOrderValue', 65, { min: 0 });
    const churnRatio = churnPct / 100;

    const stockGuardHook: ToolRunResult['stockGuardHook'] = {
      riskBadge: 'Zero-Out Protection',
      headline: 'Stop Paying Ad Budgets Into Accidental CSV Zero-Outs',
      body: 'Most catastrophic Shopify stockouts happen when a supplier CSV contains "N/A" or blank rows and overwrites live quantities to 0. StockGuard blocks sudden 20%+ inventory drops with a Zero-Out Circuit Breaker and gives you 1-Click Rollback.',
      featureHighlight: '$0 Sandbox Plan Forever · 20% Zero-Out Circuit Breaker · Starter $19/mo',
    };

    const parsed = parseCsv(csvText);
    if (parsed.rows.length === 0) {
      return buildEmptyInputResult({
        slug: 'shopify-stockout-lost-revenue-calculator',
        headline: 'Paste your stockout SKU CSV to calculate lost revenue & LTV damage',
        expectedColumns: ['SKU', 'Avg Daily Units', 'Selling Price', 'Unit COGS', 'Stockout Days', 'Daily Ad Spend'],
        exportFilename: 'executive-stockout-loss-report.csv',
        exportButtonLabel: 'Download Executive Stockout Loss CSV',
        metricLabels: ['Total Economic Damage', 'Lost Gross Revenue', 'Wasted Ad Spend', 'StockGuard $19/mo ROI'],
        stockGuardHook,
      });
    }

    const hasDaily = Boolean(findColumn(parsed.headers, ['Avg Daily Units', 'Daily Units', 'Units Per Day', 'Velocity']));
    const hasPrice = Boolean(findColumn(parsed.headers, ['Selling Price', 'Unit Price', 'Retail Price', 'Price']));
    const hasDays = Boolean(findColumn(parsed.headers, ['Stockout Days', 'Days Out', 'Days OOS', 'OOS Days']));
    if (!hasDaily && !hasPrice && !hasDays) {
      return buildMissingColumnsResult({
        expectedColumns: ['SKU', 'Avg Daily Units', 'Selling Price', 'Unit COGS', 'Stockout Days', 'Daily Ad Spend'],
        detectedHeaders: parsed.headers,
        missingColumns: ['Avg Daily Units', 'Selling Price', 'Stockout Days'],
        exportFilename: 'executive-stockout-loss-report.csv',
        exportButtonLabel: 'Download Executive Stockout Loss CSV',
        metricLabels: ['Total Economic Damage', 'Lost Gross Revenue', 'Wasted Ad Spend', 'StockGuard $19/mo ROI'],
        stockGuardHook,
      });
    }

    const issues: DiagnosticIssue[] = [];
    let totalLostRevenue = 0;
    let totalLostProfit = 0;
    let totalWastedAdSpend = 0;
    let totalLostLtv = 0;
    let totalEconomicDamage = 0;
    let totalLostUnits = 0;
    let affectedSkus = 0;

    interface RowOut {
      sku: string;
      dailyUnits: number;
      price: number;
      cogs: number;
      days: number;
      dailyAdSpend: number;
      lostRevenue: number;
      lostProfit: number;
      wastedAdSpend: number;
      lostLtv: number;
      totalDamage: number;
    }

    const results: RowOut[] = [];

    parsed.rows.forEach((row, idx) => {
      const sku = getCell(row, parsed.headers, ['SKU', 'Variant SKU', 'Product SKU', 'Item']) || `ROW-${idx + 1}`;
      const dailyUnits = parseCellNumber(
        row,
        parsed.headers,
        ['Avg Daily Units', 'Daily Units', 'Units Per Day', 'Velocity'],
        sku,
        'Avg Daily Units',
        issues,
      );
      const price = parseCellNumber(
        row,
        parsed.headers,
        ['Selling Price', 'Unit Price', 'Retail Price', 'Price'],
        sku,
        'Selling Price',
        issues,
      );
      const cogs = parseCellNumber(
        row,
        parsed.headers,
        ['Unit COGS', 'COGS', 'Cost Per Item', 'Unit Cost', 'Cost'],
        sku,
        'Unit COGS',
        issues,
      );
      const days = parseCellNumber(
        row,
        parsed.headers,
        ['Stockout Days', 'Days Out', 'Days OOS', 'OOS Days'],
        sku,
        'Stockout Days',
        issues,
      );
      const dailyAdSpend = parseCellNumber(
        row,
        parsed.headers,
        ['Daily Ad Spend', 'Ad Spend', 'Daily Spend'],
        sku,
        'Daily Ad Spend',
        issues,
        { defaultIfBlank: 0 },
      );

      if (price > 0 && cogs > price) {
        issues.push({
          severity: 'warning',
          itemKey: sku,
          scope: 'Unit Economics',
          issue: `Unit COGS (${formatCurrency(cogs)}) exceeds Selling Price (${formatCurrency(price)})`,
          impact: 'SKU carries negative unit margin even before ad spend.',
          fixApplied: 'Floored LTV margin ratio at 0% while keeping actual unit loss visible.',
        });
      }

      const lostUnits = dailyUnits * days;
      const lostRevenue = dailyUnits * price * days;
      const unitMargin = price - cogs;
      const lostProfit = dailyUnits * unitMargin * days;
      const wastedAdSpend = dailyAdSpend * days;
      const grossMarginRatio = price > 0 ? Math.max(0, unitMargin / price) : 0;
      const lostLtv = lostUnits * churnRatio * repeatOrderValue * grossMarginRatio;
      const totalDamage = lostProfit + wastedAdSpend + lostLtv;

      if (days > 0 && (lostUnits > 0 || wastedAdSpend > 0)) {
        affectedSkus++;
        if (wastedAdSpend > 0) {
          issues.push({
            severity: totalDamage >= 1000 || wastedAdSpend >= 200 ? 'critical' : 'warning',
            itemKey: sku,
            scope: `${formatNumber(days, 0)}d Stockout + Active Ads`,
            issue: `Burned ${formatCurrency(wastedAdSpend)} in ads during a ${formatNumber(days, 0)}-day stockout (${formatNumber(lostUnits, 0)} missed units)`,
            impact: `${formatCurrency(totalDamage)} total damage (${formatCurrency(lostProfit)} lost gross profit + ${formatCurrency(lostLtv)} lost repeat LTV).`,
            fixApplied: 'Pause SKU ad sets immediately on OOS or protect inventory with StockGuard 20% Zero-Out Circuit Breaker.',
          });
        } else if (totalDamage > 0) {
          issues.push({
            severity: totalDamage >= 1000 ? 'critical' : 'warning',
            itemKey: sku,
            scope: `${formatNumber(days, 0)}d Stockout`,
            issue: `Missed ${formatNumber(lostUnits, 0)} unit sales worth ${formatCurrency(lostRevenue)} gross revenue`,
            impact: `${formatCurrency(totalDamage)} economic damage including ${formatCurrency(lostLtv)} churned future LTV.`,
            fixApplied: 'Backfill safety buffer and monitor supplier feed updates in $0 Sandbox before publishing.',
          });
        }
      }

      totalLostUnits += lostUnits;
      totalLostRevenue += lostRevenue;
      totalLostProfit += lostProfit;
      totalWastedAdSpend += wastedAdSpend;
      totalLostLtv += lostLtv;
      totalEconomicDamage += totalDamage;

      results.push({
        sku,
        dailyUnits,
        price,
        cogs,
        days,
        dailyAdSpend,
        lostRevenue,
        lostProfit,
        wastedAdSpend,
        lostLtv,
        totalDamage,
      });
    });

    const starterCost = 19;
    const roiMultiple = totalEconomicDamage > 0 ? totalEconomicDamage / starterCost : 0;
    const hasCritical = issues.some((i) => i.severity === 'critical') || totalEconomicDamage >= 2500;
    const riskLevel: ToolRunResult['riskLevel'] = hasCritical
      ? 'critical'
      : issues.length > 0 || totalEconomicDamage > 0
        ? 'warning'
        : 'healthy';

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'Total Economic Damage',
        value: formatCurrency(totalEconomicDamage),
        subtext: `${formatCurrency(totalLostProfit)} profit + ${formatCurrency(totalLostLtv)} LTV + ads`,
        tone: totalEconomicDamage >= 1000 ? 'danger' : totalEconomicDamage > 0 ? 'warning' : 'success',
      },
      {
        label: 'Lost Gross Revenue',
        value: formatCurrency(totalLostRevenue),
        subtext: `${formatNumber(totalLostUnits, 0)} missed units across ${affectedSkus} OOS SKUs`,
        tone: totalLostRevenue > 0 ? 'warning' : 'success',
      },
      {
        label: 'Wasted Ad Spend',
        value: formatCurrency(totalWastedAdSpend),
        subtext: totalWastedAdSpend > 0 ? 'Clicks sent to Sold Out pages' : 'No ad spend burned on OOS SKUs',
        tone: totalWastedAdSpend > 0 ? 'danger' : 'success',
      },
      {
        label: 'StockGuard $19/mo ROI',
        value: `${formatNumber(roiMultiple, 1)}x`,
        subtext:
          roiMultiple > 0
            ? `Loss equals ${Math.max(1, Math.round(roiMultiple))} months of Starter ($19/mo)`
            : '0 stockout loss detected',
        tone: roiMultiple >= 10 ? 'danger' : roiMultiple > 0 ? 'warning' : 'success',
      },
    ];

    const tablePreview: TablePreview = {
      title: 'SKU Stockout Economic Damage Breakdown',
      headers: [
        'SKU',
        'OOS Days',
        'Lost Revenue',
        'Lost Gross Profit',
        'Wasted Ads',
        'Lost Future LTV',
        'Total Damage',
      ],
      rows: results.map((r) => [
        r.sku,
        roundTo(r.days, 1),
        formatCurrency(r.lostRevenue),
        formatCurrency(r.lostProfit),
        formatCurrency(r.wastedAdSpend),
        formatCurrency(r.lostLtv),
        formatCurrency(r.totalDamage),
      ]),
    };

    const csvHeaders = [
      'SKU',
      'Avg Daily Units',
      'Selling Price',
      'Unit COGS',
      'Stockout Days',
      'Daily Ad Spend',
      'Lost Units',
      'Lost Gross Revenue',
      'Lost Gross Profit',
      'Wasted Ad Spend',
      'Lost Future LTV',
      'Total Economic Damage',
      'Starter $19 ROI Multiple',
    ];
    const csvRows = results.map((r) => ({
      SKU: r.sku,
      'Avg Daily Units': roundTo(r.dailyUnits, 2),
      'Selling Price': roundTo(r.price, 2).toFixed(2),
      'Unit COGS': roundTo(r.cogs, 2).toFixed(2),
      'Stockout Days': roundTo(r.days, 1),
      'Daily Ad Spend': roundTo(r.dailyAdSpend, 2).toFixed(2),
      'Lost Units': roundTo(r.dailyUnits * r.days, 1),
      'Lost Gross Revenue': roundTo(r.lostRevenue, 2).toFixed(2),
      'Lost Gross Profit': roundTo(r.lostProfit, 2).toFixed(2),
      'Wasted Ad Spend': roundTo(r.wastedAdSpend, 2).toFixed(2),
      'Lost Future LTV': roundTo(r.lostLtv, 2).toFixed(2),
      'Total Economic Damage': roundTo(r.totalDamage, 2).toFixed(2),
      'Starter $19 ROI Multiple': `${roundTo(r.totalDamage / starterCost, 1)}x`,
    }));

    return {
      riskLevel,
      headline:
        totalEconomicDamage > 0
          ? `${formatCurrency(totalEconomicDamage)} total economic damage (${formatNumber(roiMultiple, 1)}x StockGuard Starter $19/mo)`
          : 'Zero stockout revenue damage across analyzed SKUs',
      summary:
        totalEconomicDamage > 0
          ? `Across ${affectedSkus} stocked-out SKU(s), you missed ${formatCurrency(totalLostRevenue)} in gross sales (${formatCurrency(totalLostProfit)} gross profit), burned ${formatCurrency(totalWastedAdSpend)} on OOS ads, and lost ${formatCurrency(totalLostLtv)} in future repeat margin at ${churnPct}% churn.`
          : `All ${results.length} analyzed SKUs reported 0 stockout days, avoiding lost margin, wasted ad spend, and customer churn.`,
      summaryMetrics,
      issues,
      tablePreview,
      downloadableCsv: {
        filename: 'executive-stockout-loss-report.csv',
        buttonLabel: 'Download Executive Stockout Loss CSV',
        content: stringifyCsv(csvHeaders, csvRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook,
    };
  },
  seo: {
    painPointHeadline: 'Why Stockouts Cost 3x More Than Your Missed Shopify Orders',
    painPointParagraphs: [
      'Most Shopify merchants evaluate a stockout by glancing at missed top-line revenue—but top-line sales barely scratch the surface of the damage. When a hero SKU silently flips to 0 Available due to a broken supplier CSV import or slow bundle sync, your Meta and Google Shopping campaigns rarely pause in sync. Every click landing on a "Sold Out" PDP burns pure cash with zero chance of conversion while spiking your blended CAC across the entire ad account.',
      'Even worse, stockouts destroy compounding retention economics. Independent ecommerce benchmarks show 21% to 25% of shoppers who encounter an out-of-stock hero product immediately buy a substitute from Amazon or a direct competitor—and never return for their second or third order. That invisible customer churn quietly erases high-margin repeat LTV you already paid full acquisition cost to earn.',
      'Use this free calculator to build an executive P&L impact report for every stockout incident. Once you see that even a single 5-day stockout costs 50x to 200x more than StockGuard’s $19/mo Starter plan, putting a 20% Zero-Out Circuit Breaker and immutable Pre-Sync Snapshots in front of your catalog becomes an obvious financial safeguard.',
    ],
    howToSteps: [
      {
        title: 'Export Recent OOS SKUs & Daily Velocity',
        description:
          'Pull daily unit sales velocity, retail price, unit COGS, and active ad spend for any SKU that went out of stock (or paste our faulty sample CSV).',
      },
      {
        title: 'Set Your Churn & Repeat Order Assumptions',
        description:
          'Adjust your store’s stockout churn rate (default 22%) and average repeat order value (default $65) to model lost future margin.',
      },
      {
        title: 'Audit Profit, Wasted Ads & Future LTV',
        description:
          'Inspect per-SKU economic damage without double-counting COGS, and immediately spotlight campaigns still burning budget on Sold Out pages.',
      },
      {
        title: 'Download the Executive Loss CSV',
        description:
          'Export the complete SKU breakdown to justify safety-stock budgets, supplier SLA penalties, or automated CSV zero-out protection.',
      },
    ],
    technicalNotes: [
      'Total Economic Damage = Lost Gross Profit + Wasted Ad Spend + Lost Future LTV (Lost Gross Revenue is reported separately so COGS is never double-counted as a loss).',
      'Lost Future LTV uses gross-margin-adjusted repeat value: (Daily Units × Stockout Days) × (Churn % / 100) × Repeat Order Value × max(0, (Price − COGS) / Price).',
      'StockGuard ROI multiple divides Total Economic Damage by the $19/mo Starter plan rate ($0 Sandbox available forever for dry-run verification).',
      'All calculations run locally in your browser with zero server uploads.',
    ],
    faqs: [
      {
        question: 'Why does Total Economic Damage add Lost Gross Profit instead of Lost Gross Revenue?',
        answer:
          'When a product goes out of stock, you do not pay your supplier for the unit COGS you never sold. Adding Lost Gross Profit (Price minus COGS), Wasted Ad Spend, and margin-adjusted Lost Future LTV measures true net cash impact without inflating numbers.',
      },
      {
        question: 'How does an accidental Shopify CSV import cause a stockout?',
        answer:
          'If a vendor inventory feed uses "N/A", blanks, or "-" for missing items, or shifts columns, Shopify or generic sync apps can overwrite live inventory to 0. StockGuard prevents this with a 20% Zero-Out Circuit Breaker and 1-Click Rollback.',
      },
      {
        question: 'What is a realistic Stockout Customer Churn Rate for DTC brands?',
        answer:
          'For consumable, apparel, and beauty brands with close alternatives, 20% to 25% of frustrated shoppers churn permanently after a stockout. You can lower it to 10–15% for exclusive proprietary goods or raise it to 30%+ for competitive commodities.',
      },
      {
        question: 'Does this tool send my SKU costs or ad spend to any server?',
        answer:
          'No. Every calculation executes 100% client-side in your browser memory—no CSV rows, margins, or ad spend metrics ever leave your device.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: ['r/shopify', 'r/ecommerce', 'Shopify Community Forums', 'DTC Slack & Twitter/X'],
    searchTriggers: [
      'supplier CSV zeroed out my inventory',
      'how much do stockouts actually cost',
      'meta ads still running on sold out products',
      'convince boss to invest in inventory software',
    ],
    threadArchetype:
      'Merchant venting after a supplier sheet or sync glitch wiped out stock on a best-seller while ads kept running.',
    replyTemplate: `Ouch—the hidden killer with stockouts isn't just the missed orders, it's the Meta/Google spend burned on sold-out PDPs plus the ~22% of shoppers who churn to a competitor and never make their second purchase.

If you want to put an exact dollar figure on the incident (especially to show leadership or hold a supplier accountable), I put together a free client-side calculator that computes lost gross profit, wasted ad spend, and margin-adjusted LTV loss from a quick SKU CSV:
${SITE_URL}/tools/shopify-stockout-lost-revenue-calculator/

Also, if a bad CSV import caused the wipeout, StockGuard has a free $0 Sandbox forever that dry-runs vendor CSVs behind a 20% zero-out circuit breaker before anything touches live Shopify stock.`,
  },
};

// ============================================================================
// TOOL 20: Overselling Refund, Payment Fee & Chargeback Cost Estimator
// ============================================================================

const OVERSELL_SAMPLE_CSV = `SKU,Oversold Orders,Avg Order Value,Apology Coupon
LIMITED-SNEAKER-09,42,148.00,15.00
SILK-PILLOW-DUO,28,74.00,10.00
MATCHA-STARTER-KIT,19,62.00,5.00
BUNDLE-GIFT-BOX,11,112.00,12.00
BASIC-SOCK-3PK,0,28.00,0.00`;

const oversellingCostTool: ToolDefinition = {
  slug: 'overselling-refund-chargeback-cost-estimator',
  category: 'financial-forecasting',
  shortName: 'Oversell Penalty Estimator',
  title: 'Overselling Refund, Payment Fee & Chargeback Cost Estimator',
  seoTitle: 'Shopify Overselling Refund, Stripe Fee & Chargeback Cost Estimator',
  metaDescription:
    'Calculate unrecoverable Stripe/Shopify Payments fees (2.9% + $0.30), CX labor, apology coupons, and Visa/Mastercard chargeback penalties from oversold orders.',
  h1: 'Overselling Refund, Payment Fee & Chargeback Cost Estimator',
  subtitle:
    'See the hidden cash bleed of oversold Shopify orders—including non-refundable card processing fees, CX cancellation labor, apology coupons, and dispute threshold risk.',
  badge: 'Margin Protection · Tool 20',
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV',
  inputs: [
    {
      id: 'oversellCsv',
      label: 'Oversold SKUs CSV',
      type: 'csv',
      rows: 7,
      placeholder: 'SKU, Oversold Orders, Avg Order Value, Apology Coupon',
      helperText: 'Columns: SKU, Oversold Orders, Avg Order Value, Apology Coupon.',
    },
    {
      id: 'gatewayPct',
      label: 'Payment Gateway Percentage Fee (%)',
      type: 'number',
      defaultValue: 2.9,
      helperText: 'Shopify Payments / Stripe keeps the original processing % even when you issue a full refund.',
    },
    {
      id: 'gatewayFixed',
      label: 'Payment Gateway Fixed Fee ($)',
      type: 'number',
      defaultValue: 0.30,
      helperText: 'Non-refundable fixed transaction fee per order (standard US rate: $0.30).',
    },
    {
      id: 'supportCostPerOrder',
      label: 'CX Support & Manual Refund Cost ($/order)',
      type: 'number',
      defaultValue: 6.50,
      helperText: 'Support agent time, apology email handling, and ERP/pick-list cancellation overhead per order.',
    },
    {
      id: 'chargebackRatePct',
      label: 'Oversell Chargeback / Dispute Rate (%)',
      type: 'number',
      defaultValue: 2.0,
      helperText: 'Share of angry oversold customers filing a card dispute. Visa/MC monitoring starts at 0.9%.',
    },
    {
      id: 'chargebackFee',
      label: 'Chargeback Penalty Fee ($/dispute)',
      type: 'number',
      defaultValue: 15,
      helperText: 'Standard non-refundable Shopify Payments / Stripe dispute fee ($15 per chargeback).',
    },
  ],
  sampleData: {
    oversellCsv: OVERSELL_SAMPLE_CSV,
    gatewayPct: 2.9,
    gatewayFixed: 0.30,
    supportCostPerOrder: 6.50,
    chargebackRatePct: 2.0,
    chargebackFee: 15,
  },
  run(values) {
    const csvText = readStringParam(values, 'oversellCsv');
    const gatewayPct = readNumParam(values, 'gatewayPct', 2.9, { min: 0, max: 100 });
    const gatewayFixed = readNumParam(values, 'gatewayFixed', 0.30, { min: 0 });
    const supportCostPerOrder = readNumParam(values, 'supportCostPerOrder', 6.50, { min: 0 });
    const chargebackRatePct = readNumParam(values, 'chargebackRatePct', 2.0, { min: 0, max: 100 });
    const chargebackFee = readNumParam(values, 'chargebackFee', 15, { min: 0 });

    const stockGuardHook: ToolRunResult['stockGuardHook'] = {
      riskBadge: 'Oversell Prevention',
      headline: 'Eliminate Flash-Sale & Multi-Location Overselling Before Fees Hit',
      body: 'Most Shopify oversells happen when shared-component bundles or multi-warehouse transfers go out of sync during spikes. StockGuard runs real-time Shared-Component Bundle Sync and Multi-Location Move Restock—starting in a $0 Sandbox Plan Forever.',
      featureHighlight: 'Shared-Component Bundle Sync · Multi-Location Move Restock · Starter $19/mo',
    };

    const parsed = parseCsv(csvText);
    if (parsed.rows.length === 0) {
      return buildEmptyInputResult({
        slug: 'overselling-refund-chargeback-cost-estimator',
        headline: 'Paste your oversold SKUs CSV to estimate unrecoverable refund & chargeback costs',
        expectedColumns: ['SKU', 'Oversold Orders', 'Avg Order Value', 'Apology Coupon'],
        exportFilename: 'oversell-cost-breakdown.csv',
        exportButtonLabel: 'Download Oversell Cost Breakdown CSV',
        metricLabels: [
          'Total Direct Oversell Cost',
          'Unrecoverable Gateway Fees',
          'Support & Coupons',
          'Chargeback Penalties',
        ],
        stockGuardHook,
      });
    }

    const hasOrders = Boolean(findColumn(parsed.headers, ['Oversold Orders', 'Orders', 'Cancelled Orders']));
    const hasAov = Boolean(findColumn(parsed.headers, ['Avg Order Value', 'AOV', 'Order Value']));
    if (!hasOrders && !hasAov) {
      return buildMissingColumnsResult({
        expectedColumns: ['SKU', 'Oversold Orders', 'Avg Order Value', 'Apology Coupon'],
        detectedHeaders: parsed.headers,
        missingColumns: ['Oversold Orders', 'Avg Order Value'],
        exportFilename: 'oversell-cost-breakdown.csv',
        exportButtonLabel: 'Download Oversell Cost Breakdown CSV',
        metricLabels: [
          'Total Direct Oversell Cost',
          'Unrecoverable Gateway Fees',
          'Support & Coupons',
          'Chargeback Penalties',
        ],
        stockGuardHook,
      });
    }

    const issues: DiagnosticIssue[] = [];
    let totalOrders = 0;
    let totalRefundedSales = 0;
    let totalGatewayFees = 0;
    let totalSupport = 0;
    let totalCoupons = 0;
    let totalExpectedChargebacks = 0;
    let totalChargebackFees = 0;
    let totalDirectCost = 0;

    interface RowOut {
      sku: string;
      orders: number;
      aov: number;
      coupon: number;
      gatewayFees: number;
      supportLabor: number;
      couponCost: number;
      expectedChargebacks: number;
      chargebackFees: number;
      directCost: number;
    }

    const results: RowOut[] = [];

    parsed.rows.forEach((row, idx) => {
      const sku = getCell(row, parsed.headers, ['SKU', 'Variant SKU', 'Product SKU', 'Item']) || `ROW-${idx + 1}`;
      const orders = parseCellNumber(
        row,
        parsed.headers,
        ['Oversold Orders', 'Cancelled Orders', 'Orders'],
        sku,
        'Oversold Orders',
        issues,
      );
      const aov = parseCellNumber(
        row,
        parsed.headers,
        ['Avg Order Value', 'Order Value', 'AOV'],
        sku,
        'Avg Order Value',
        issues,
      );
      const coupon = parseCellNumber(
        row,
        parsed.headers,
        ['Apology Coupon', 'Coupon', 'Discount', 'Concession'],
        sku,
        'Apology Coupon',
        issues,
        { defaultIfBlank: 0 },
      );

      const gatewayFees = orders * (aov * (gatewayPct / 100) + gatewayFixed);
      const supportLabor = orders * supportCostPerOrder;
      const couponCost = orders * coupon;
      const expectedChargebacks = orders * (chargebackRatePct / 100);
      const chargebackFees = expectedChargebacks * chargebackFee;
      const directCost = gatewayFees + supportLabor + couponCost + chargebackFees;

      totalOrders += orders;
      totalRefundedSales += orders * aov;
      totalGatewayFees += gatewayFees;
      totalSupport += supportLabor;
      totalCoupons += couponCost;
      totalExpectedChargebacks += expectedChargebacks;
      totalChargebackFees += chargebackFees;
      totalDirectCost += directCost;

      if (orders > 0) {
        issues.push({
          severity: directCost >= 300 || orders >= 20 ? 'critical' : 'warning',
          itemKey: sku,
          scope: `${formatNumber(orders, 0)} Oversold Orders`,
          issue: `${formatCurrency(gatewayFees)} unrecoverable card fees + ${formatCurrency(supportLabor + couponCost)} CX/coupon bleed`,
          impact: `Total direct margin penalty of ${formatCurrency(directCost)} (${formatCurrency(directCost / orders)}/cancelled order) on ${formatCurrency(orders * aov)} refunded revenue.`,
          fixApplied: 'Enable StockGuard Shared-Component Bundle Sync & Multi-Location Move Restock.',
        });
      }

      results.push({
        sku,
        orders,
        aov,
        coupon,
        gatewayFees,
        supportLabor,
        couponCost,
        expectedChargebacks,
        chargebackFees,
        directCost,
      });
    });

    const breachesCardThreshold = totalOrders > 0 && chargebackRatePct >= 0.9;
    if (breachesCardThreshold) {
      issues.unshift({
        severity: 'critical',
        itemKey: 'Account Health',
        scope: 'Visa / Mastercard Monitoring',
        issue: `Estimated chargeback rate (${chargebackRatePct.toFixed(2)}%) meets or exceeds the 0.90% Visa/Mastercard monitoring threshold`,
        impact: `Projected ${formatNumber(totalExpectedChargebacks, 2)} disputes (${formatCurrency(totalChargebackFees)} direct fees) risk Shopify Payments rolling reserves or payout freezes.`,
        fixApplied: 'Cap oversell exposure immediately with real-time bundle & safety-stock circuit breakers.',
      });
    }

    const avgCostPerOrder = totalOrders > 0 ? totalDirectCost / totalOrders : 0;
    const riskLevel: ToolRunResult['riskLevel'] =
      breachesCardThreshold || issues.some((i) => i.severity === 'critical')
        ? 'critical'
        : issues.length > 0 || totalDirectCost > 0
          ? 'warning'
          : 'healthy';

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'Total Direct Oversell Cost',
        value: formatCurrency(totalDirectCost),
        subtext:
          totalOrders > 0
            ? `${formatCurrency(avgCostPerOrder)} burned per cancelled order`
            : '0 oversold orders recorded',
        tone: totalDirectCost >= 250 ? 'danger' : totalDirectCost > 0 ? 'warning' : 'success',
      },
      {
        label: 'Unrecoverable Gateway Fees',
        value: formatCurrency(totalGatewayFees),
        subtext: `${gatewayPct}% + $${gatewayFixed.toFixed(2)} kept by Stripe/Shopify on refunds`,
        tone: totalGatewayFees > 0 ? 'danger' : 'success',
      },
      {
        label: 'Support & Apology Coupons',
        value: formatCurrency(totalSupport + totalCoupons),
        subtext: `${formatCurrency(totalSupport)} CX labor · ${formatCurrency(totalCoupons)} coupons`,
        tone: totalSupport + totalCoupons > 0 ? 'warning' : 'success',
      },
      {
        label: 'Chargeback Exposure',
        value: formatCurrency(totalChargebackFees),
        subtext: breachesCardThreshold
          ? `ALERT: ${chargebackRatePct.toFixed(1)}% breaches 0.9% Visa/MC limit`
          : `${formatNumber(totalExpectedChargebacks, 2)} est. disputes at ${chargebackRatePct.toFixed(1)}%`,
        tone: breachesCardThreshold ? 'danger' : totalChargebackFees > 0 ? 'warning' : 'success',
      },
    ];

    const tablePreview: TablePreview = {
      title: 'Overselling Refund & Dispute Cost Breakdown',
      headers: [
        'SKU',
        'Oversold Orders',
        'Gateway Fees Lost',
        'Support Labor',
        'Apology Coupons',
        'Est. Chargeback Fees',
        'Total Direct Cost',
      ],
      rows: results.map((r) => [
        r.sku,
        roundTo(r.orders, 0),
        formatCurrency(r.gatewayFees),
        formatCurrency(r.supportLabor),
        formatCurrency(r.couponCost),
        formatCurrency(r.chargebackFees),
        formatCurrency(r.directCost),
      ]),
    };

    const csvHeaders = [
      'SKU',
      'Oversold Orders',
      'Avg Order Value',
      'Refunded Gross Sales',
      'Unrecoverable Gateway Fees',
      'Support Labor Cost',
      'Apology Coupons',
      'Expected Chargebacks',
      'Expected Chargeback Fees',
      'Total Direct Cost',
      'Cost Per Oversold Order',
      'Visa 0.9% Threshold Warning',
    ];
    const csvRows = results.map((r) => ({
      SKU: r.sku,
      'Oversold Orders': roundTo(r.orders, 0),
      'Avg Order Value': roundTo(r.aov, 2).toFixed(2),
      'Refunded Gross Sales': roundTo(r.orders * r.aov, 2).toFixed(2),
      'Unrecoverable Gateway Fees': roundTo(r.gatewayFees, 2).toFixed(2),
      'Support Labor Cost': roundTo(r.supportLabor, 2).toFixed(2),
      'Apology Coupons': roundTo(r.couponCost, 2).toFixed(2),
      'Expected Chargebacks': roundTo(r.expectedChargebacks, 2).toFixed(2),
      'Expected Chargeback Fees': roundTo(r.chargebackFees, 2).toFixed(2),
      'Total Direct Cost': roundTo(r.directCost, 2).toFixed(2),
      'Cost Per Oversold Order': (r.orders > 0 ? roundTo(r.directCost / r.orders, 2) : 0).toFixed(2),
      'Visa 0.9% Threshold Warning': r.orders > 0 && chargebackRatePct >= 0.9 ? 'BREACH (>=0.9%)' : 'OK',
    }));

    return {
      riskLevel,
      headline:
        totalDirectCost > 0
          ? `${formatCurrency(totalDirectCost)} direct oversell cash loss across ${formatNumber(totalOrders, 0)} cancelled orders`
          : 'Zero oversell refund or chargeback loss detected',
      summary:
        totalDirectCost > 0
          ? `Refunding ${formatCurrency(totalRefundedSales)} in oversold orders still cost you ${formatCurrency(totalGatewayFees)} in non-refundable card fees, ${formatCurrency(totalSupport + totalCoupons)} in CX labor and coupons, and ${formatCurrency(totalChargebackFees)} in dispute fees${breachesCardThreshold ? `—while exceeding the 0.9% Visa/Mastercard monitoring limit` : ''}.`
          : `All ${results.length} analyzed SKUs had 0 oversold orders, incurring $0 in unrecoverable processing fees or dispute penalties.`,
      summaryMetrics,
      issues,
      tablePreview,
      downloadableCsv: {
        filename: 'oversell-cost-breakdown.csv',
        buttonLabel: 'Download Oversell Cost Breakdown CSV',
        content: stringifyCsv(csvHeaders, csvRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook,
    };
  },
  seo: {
    painPointHeadline: 'Why "Just Refunding" an Oversold Shopify Order Still Drains 10%–18% of Your Cash',
    painPointParagraphs: [
      'Many merchants treat overselling as a minor customer-service hiccup—refund the customer, send a quick apology email, and move on. Unfortunately, Stripe and Shopify Payments changed their refund policies years ago: when you refund a captured order, you do NOT get back the 2.9% + $0.30 processing fee. On a $120 order, that single refund immediately burns $3.78 of pure margin before a support agent even opens the ticket.',
      'Once you factor in manual CX labor ($5–$8 per cancellation), 10–15% apology discount codes, and angry buyers hitting "Dispute Charge" on their banking app, each oversold order routinely costs $12 to $25 out of pocket. Worse, if oversell-driven disputes push your store’s chargeback rate past Visa and Mastercard’s 0.9% monitoring threshold, your Shopify Payments payouts can face rolling reserves or suspension.',
      'This estimator turns those invisible support and gateway leaks into a clean per-SKU breakdown so you can prioritize real-time bundle component sync and multi-location safety stock.',
    ],
    howToSteps: [
      {
        title: 'List Oversold SKUs & Order Counts',
        description:
          'Paste your oversold SKU counts, average order value, and any apology coupon amount issued to affected buyers.',
      },
      {
        title: 'Confirm Your Gateway & CX Rates',
        description:
          'Verify your Shopify Payments/Stripe fee structure (default 2.9% + $0.30), support handling cost per ticket, and dispute rate.',
      },
      {
        title: 'Check the 0.9% Visa/Mastercard Threshold',
        description:
          'See whether your oversell dispute rate breaches card-network monitoring thresholds alongside total out-of-pocket cash burned.',
      },
      {
        title: 'Export the Oversell Cost Breakdown CSV',
        description:
          'Download the full cost audit to justify eliminating manual bundle spreadsheets and laggy location syncs.',
      },
    ],
    technicalNotes: [
      'Unrecoverable Processing Fee = Oversold Orders × (AOV × (Gateway % / 100) + Fixed Fee), matching Stripe & Shopify Payments non-refundable fee policy.',
      'Expected Chargeback Fees = Oversold Orders × (Chargeback Rate % / 100) × Dispute Fee ($15 standard).',
      'Visa Dispute Monitoring Program (VDMP) triggers elevated scrutiny starting at a 0.90% monthly dispute-to-transaction ratio.',
      '100% browser-based math—zero store credentials or order data ever leave your computer.',
    ],
    faqs: [
      {
        question: 'Does Shopify Payments really keep the 2.9% + $0.30 fee when I refund an oversold order?',
        answer:
          'Yes. Across the US and most regions, Shopify Payments and Stripe do not return original card-processing fees when a merchant issues a full or partial refund for an oversold order.',
      },
      {
        question: 'Why does Visa/Mastercard flag stores at 0.9% chargebacks?',
        answer:
          'Card networks monitor merchant dispute ratios monthly. Reaching 0.9% triggers early monitoring alerts, and crossing 1.0%+ can bring fines, rolling payout reserves, or merchant account termination.',
      },
      {
        question: 'What causes most Shopify overselling during promotions?',
        answer:
          'Two culprits dominate: shared-component bundles where individual unit sales fail to decrement bundle availability in real time, and multi-location fulfillment transfers where stock moves between warehouses without instant restock rules.',
      },
      {
        question: 'How does StockGuard stop overselling without risking my live catalog?',
        answer:
          'StockGuard includes a $0 Sandbox Plan Forever so you can dry-run bundle BOM sync and multi-location move restock rules safely, backed by immutable pre-sync snapshots and 1-Click Rollback.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: ['r/shopify', 'r/stripe', 'Shopify Community Forums', 'Shopify Plus Operators'],
    searchTriggers: [
      'oversold orders stripe fee refund',
      'shopify payments reserve chargebacks overselling',
      'bundle oversold during flash sale',
      'cost of overselling shopify',
    ],
    threadArchetype:
      'Merchant shocked that Shopify Payments kept processing fees on 30+ oversold flash-sale refunds or panicked about chargebacks.',
    replyTemplate: `Yep—Shopify Payments/Stripe keeps the 2.9% + $0.30 on refunds, and once you add CX ticket labor, apology coupons, and $15 dispute fees, overselling usually costs $15–$25 per cancelled order (plus creeping toward Visa's 0.9% dispute radar).

If you want to tally the exact margin hit across affected SKUs, I built a free browser-only estimator here:
${SITE_URL}/tools/overselling-refund-chargeback-cost-estimator/

Longer term, if bundles or multi-warehouse moves caused the oversell, StockGuard has a $0 Sandbox Plan forever where you can test Shared-Component Bundle Sync and Multi-Location Move Restock before flipping it live.`,
  },
};

// ============================================================================
// TOOL 21: Shopify Reorder Point (ROP) & Safety Stock Calculator
// ============================================================================

const ROP_SAMPLE_CSV = `SKU,Current Available,Avg Daily Sales,Max Daily Sales,Avg Lead Time Days,Max Lead Time Days,Target Days Cover
VITAMIN-C-60CT,48,12,20,14,21,30
CERAMIDE-CREAM,145,10,16,10,15,30
COLLAGEN-POWDER,-4,8,14,18,25,35
LIP-BALM-MINT,620,15,22,7,11,30
SUNSCREEN-SPF50,190,14,19,12,16,30`;

const ropCalculatorTool: ToolDefinition = {
  slug: 'shopify-reorder-point-rop-calculator',
  category: 'financial-forecasting',
  shortName: 'Reorder Point (ROP) Tool',
  title: 'Shopify Reorder Point (ROP) & Safety Stock Calculator',
  seoTitle: 'Shopify Reorder Point (ROP) & Safety Stock Calculator | Free PO Planner',
  metaDescription:
    'Calculate exact Safety Stock, Reorder Points (ROP), Days Until ROP, and Supplier PO Quantities from daily Shopify sales velocity and supplier lead-time variance.',
  h1: 'Shopify Reorder Point (ROP) & Safety Stock Calculator',
  subtitle:
    'Know the exact unit threshold to cut supplier POs before stockouts strike—factoring in demand spikes, lead-time delays, and your target days of inventory cover.',
  badge: 'Replenishment · Tool 21',
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV',
  inputs: [
    {
      id: 'ropCsv',
      label: 'SKU Sales Velocity & Supplier Lead Time CSV',
      type: 'csv',
      rows: 7,
      placeholder:
        'SKU, Current Available, Avg Daily Sales, Max Daily Sales, Avg Lead Time Days, Max Lead Time Days, Target Days Cover',
      helperText:
        'Columns: SKU, Current Available, Avg Daily Sales, Max Daily Sales, Avg Lead Time Days, Max Lead Time Days, Target Days Cover.',
    },
  ],
  sampleData: {
    ropCsv: ROP_SAMPLE_CSV,
  },
  run(values) {
    const csvText = readStringParam(values, 'ropCsv');

    const stockGuardHook: ToolRunResult['stockGuardHook'] = {
      riskBadge: 'Safety Stock Protection',
      headline: 'Don’t Let a Bad Supplier CSV Wipe Out Your Carefully Calculated ROP',
      body: 'Calculated safety stock only works if your Shopify quantities stay accurate. StockGuard’s 20% Zero-Out Circuit Breaker stops vendor feed glitches from resetting live stock to 0, while Multi-Location Move Restock keeps warehouse transfers balanced.',
      featureHighlight: '20% Zero-Out Circuit Breaker · 1-Click Rollback · $0 Sandbox Plan Forever',
    };

    const parsed = parseCsv(csvText);
    if (parsed.rows.length === 0) {
      return buildEmptyInputResult({
        slug: 'shopify-reorder-point-rop-calculator',
        headline: 'Paste your SKU velocity & lead-time CSV to calculate Safety Stock & Reorder Points',
        expectedColumns: [
          'SKU',
          'Current Available',
          'Avg Daily Sales',
          'Max Daily Sales',
          'Avg Lead Time Days',
          'Max Lead Time Days',
          'Target Days Cover',
        ],
        exportFilename: 'shopify-rop-po-plan.csv',
        exportButtonLabel: 'Download ROP & PO Plan CSV',
        metricLabels: ['SKUs To Reorder Now', 'Total Suggested PO Units', 'Total Safety Stock', 'Lowest Runway'],
        stockGuardHook,
      });
    }

    const hasAvgSales = Boolean(findColumn(parsed.headers, ['Avg Daily Sales', 'Avg Daily Units', 'Daily Sales']));
    const hasLeadTime = Boolean(findColumn(parsed.headers, ['Avg Lead Time Days', 'Avg Lead Time', 'Lead Time Days']));
    if (!hasAvgSales && !hasLeadTime) {
      return buildMissingColumnsResult({
        expectedColumns: [
          'SKU',
          'Current Available',
          'Avg Daily Sales',
          'Max Daily Sales',
          'Avg Lead Time Days',
          'Max Lead Time Days',
          'Target Days Cover',
        ],
        detectedHeaders: parsed.headers,
        missingColumns: ['Avg Daily Sales', 'Avg Lead Time Days'],
        exportFilename: 'shopify-rop-po-plan.csv',
        exportButtonLabel: 'Download ROP & PO Plan CSV',
        metricLabels: ['SKUs To Reorder Now', 'Total Suggested PO Units', 'Total Safety Stock', 'Lowest Runway'],
        stockGuardHook,
      });
    }

    const issues: DiagnosticIssue[] = [];
    type RopStatus = 'REORDER NOW' | 'APPROACHING ROP' | 'HEALTHY';

    interface RowOut {
      sku: string;
      currentAvailable: number;
      avgDailySales: number;
      maxDailySales: number;
      avgLeadTime: number;
      maxLeadTime: number;
      targetDaysCover: number;
      safetyStock: number;
      rop: number;
      daysUntilRop: number | null;
      status: RopStatus;
      suggestedPoQty: number;
    }

    const results: RowOut[] = [];
    let reorderNowCount = 0;
    let approachingCount = 0;
    let totalSuggestedPoQty = 0;
    let totalSafetyStock = 0;
    let skusNeedingPo = 0;
    let minDaysUntilRop: number | null = null;
    let minDaysSku = '';

    parsed.rows.forEach((row, idx) => {
      const sku = getCell(row, parsed.headers, ['SKU', 'Variant SKU', 'Product SKU', 'Item']) || `ROW-${idx + 1}`;
      const currentAvailable = parseCellNumber(
        row,
        parsed.headers,
        ['Current Available', 'Available', 'On Hand', 'Current Stock', 'Variant Inventory Qty'],
        sku,
        'Current Available',
        issues,
        { allowNegative: true },
      );
      const avgDailySales = parseCellNumber(
        row,
        parsed.headers,
        ['Avg Daily Sales', 'Avg Daily Units', 'Daily Sales'],
        sku,
        'Avg Daily Sales',
        issues,
      );
      const maxDailySales = parseCellNumber(
        row,
        parsed.headers,
        ['Max Daily Sales', 'Peak Daily Sales', 'Max Sales'],
        sku,
        'Max Daily Sales',
        issues,
        { defaultIfBlank: avgDailySales, fallback: avgDailySales },
      );
      const avgLeadTime = parseCellNumber(
        row,
        parsed.headers,
        ['Avg Lead Time Days', 'Avg Lead Time', 'Lead Time Days', 'Lead Time'],
        sku,
        'Avg Lead Time Days',
        issues,
      );
      const maxLeadTime = parseCellNumber(
        row,
        parsed.headers,
        ['Max Lead Time Days', 'Max Lead Time', 'Worst Lead Time'],
        sku,
        'Max Lead Time Days',
        issues,
        { defaultIfBlank: avgLeadTime, fallback: avgLeadTime },
      );
      const targetDaysCover = parseCellNumber(
        row,
        parsed.headers,
        ['Target Days Cover', 'Target Cover', 'Days Cover'],
        sku,
        'Target Days Cover',
        issues,
        { defaultIfBlank: 30, fallback: 30 },
      );

      if (maxDailySales < avgDailySales) {
        issues.push({
          severity: 'warning',
          itemKey: sku,
          scope: 'Demand Bounds',
          issue: `Max Daily Sales (${maxDailySales}) is lower than Avg Daily Sales (${avgDailySales})`,
          impact: 'Safety Stock formula may under-buffer demand spikes.',
          fixApplied: 'Floored Safety Stock at 0; verify peak daily sales input.',
        });
      }
      if (maxLeadTime < avgLeadTime) {
        issues.push({
          severity: 'warning',
          itemKey: sku,
          scope: 'Lead Time Bounds',
          issue: `Max Lead Time (${maxLeadTime}d) is lower than Avg Lead Time (${avgLeadTime}d)`,
          impact: 'Safety Stock formula may under-buffer supplier delays.',
          fixApplied: 'Floored Safety Stock at 0; verify worst-case supplier lead time.',
        });
      }

      const safetyStock = Math.max(
        0,
        safeCeil(maxDailySales * maxLeadTime - avgDailySales * avgLeadTime),
      );
      const rop = safeCeil(avgDailySales * avgLeadTime + safetyStock);
      const daysUntilRop = avgDailySales > 0 ? (currentAvailable - rop) / avgDailySales : null;

      let status: RopStatus = 'HEALTHY';
      if (currentAvailable <= rop || (daysUntilRop !== null && daysUntilRop <= 0)) {
        status = 'REORDER NOW';
        reorderNowCount++;
      } else if (daysUntilRop !== null && daysUntilRop <= 7) {
        status = 'APPROACHING ROP';
        approachingCount++;
      }

      const suggestedPoQty = Math.max(
        0,
        safeCeil(avgDailySales * (avgLeadTime + targetDaysCover) + safetyStock - currentAvailable),
      );

      totalSafetyStock += safetyStock;
      totalSuggestedPoQty += suggestedPoQty;
      if (suggestedPoQty > 0) skusNeedingPo++;

      if (daysUntilRop !== null && (minDaysUntilRop === null || daysUntilRop < minDaysUntilRop)) {
        minDaysUntilRop = daysUntilRop;
        minDaysSku = sku;
      }

      if (status === 'REORDER NOW') {
        issues.push({
          severity: 'critical',
          itemKey: sku,
          scope: `${formatNumber(currentAvailable, 0)} Avail vs ${formatNumber(rop, 0)} ROP`,
          issue:
            currentAvailable < 0
              ? `Negative stock (${currentAvailable} units oversold) below ${rop}-unit ROP`
              : `Inventory (${currentAvailable} units) has fallen at or below Reorder Point (${rop} units)`,
          impact: `Lead time is ${avgLeadTime}d (max ${maxLeadTime}d)—without an immediate PO of ${suggestedPoQty} units, stockout occurs before arrival.`,
          fixApplied: `Cut PO immediately for ${suggestedPoQty} units (covers ${targetDaysCover}d target + ${safetyStock} safety stock).`,
        });
      } else if (status === 'APPROACHING ROP') {
        issues.push({
          severity: 'warning',
          itemKey: sku,
          scope: `${roundTo(daysUntilRop ?? 0, 1)}d Until ROP`,
          issue: `Approaching Reorder Point (${currentAvailable} avail vs ${rop} ROP) in ${roundTo(daysUntilRop ?? 0, 1)} days`,
          impact: `Only ${roundTo(daysUntilRop ?? 0, 1)} days remain before entering safety-stock consumption.`,
          fixApplied: `Schedule supplier PO for ${suggestedPoQty} units this week.`,
        });
      }

      results.push({
        sku,
        currentAvailable,
        avgDailySales,
        maxDailySales,
        avgLeadTime,
        maxLeadTime,
        targetDaysCover,
        safetyStock,
        rop,
        daysUntilRop,
        status,
        suggestedPoQty,
      });
    });

    const riskLevel: ToolRunResult['riskLevel'] =
      reorderNowCount > 0 || issues.some((i) => i.severity === 'critical')
        ? 'critical'
        : approachingCount > 0 || issues.length > 0
          ? 'warning'
          : 'healthy';

    const minDaysDisplay =
      minDaysUntilRop === null ? 'N/A' : `${roundTo(minDaysUntilRop, 1)}d`;

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'SKUs To Reorder Now',
        value: `${reorderNowCount} / ${results.length}`,
        subtext: `${approachingCount} approaching ROP within 7 days`,
        tone: reorderNowCount > 0 ? 'danger' : approachingCount > 0 ? 'warning' : 'success',
      },
      {
        label: 'Total Suggested PO Qty',
        value: formatNumber(totalSuggestedPoQty),
        subtext: `Units across ${skusNeedingPo} SKUs needing replenishment`,
        tone: reorderNowCount > 0 ? 'warning' : 'neutral',
      },
      {
        label: 'Total Safety Stock',
        value: formatNumber(totalSafetyStock),
        subtext: 'Buffer units absorbing demand & lead-time spikes',
        tone: 'neutral',
      },
      {
        label: 'Lowest Runway to ROP',
        value: minDaysDisplay,
        subtext: minDaysSku ? `Tightest SKU: ${minDaysSku}` : 'No velocity rows',
        tone:
          minDaysUntilRop !== null && minDaysUntilRop <= 0
            ? 'danger'
            : minDaysUntilRop !== null && minDaysUntilRop <= 7
              ? 'warning'
              : 'success',
      },
    ];

    const tablePreview: TablePreview = {
      title: 'Reorder Point (ROP) & PO Replenishment Plan',
      headers: [
        'SKU',
        'Available',
        'Safety Stock',
        'ROP',
        'Days Until ROP',
        'Status',
        'Suggested PO Qty',
      ],
      rows: results.map((r) => [
        r.sku,
        roundTo(r.currentAvailable, 0),
        r.safetyStock,
        r.rop,
        r.daysUntilRop === null ? 'No Sales' : roundTo(r.daysUntilRop, 1),
        r.status,
        r.suggestedPoQty,
      ]),
    };

    const csvHeaders = [
      'SKU',
      'Current Available',
      'Avg Daily Sales',
      'Max Daily Sales',
      'Avg Lead Time Days',
      'Max Lead Time Days',
      'Target Days Cover',
      'Safety Stock',
      'ROP',
      'Days Until ROP',
      'Status',
      'Suggested PO Qty',
    ];
    const csvRows = results.map((r) => ({
      SKU: r.sku,
      'Current Available': roundTo(r.currentAvailable, 0),
      'Avg Daily Sales': roundTo(r.avgDailySales, 2),
      'Max Daily Sales': roundTo(r.maxDailySales, 2),
      'Avg Lead Time Days': roundTo(r.avgLeadTime, 1),
      'Max Lead Time Days': roundTo(r.maxLeadTime, 1),
      'Target Days Cover': roundTo(r.targetDaysCover, 1),
      'Safety Stock': r.safetyStock,
      ROP: r.rop,
      'Days Until ROP': r.daysUntilRop === null ? 'N/A' : roundTo(r.daysUntilRop, 1),
      Status: r.status,
      'Suggested PO Qty': r.suggestedPoQty,
    }));

    return {
      riskLevel,
      headline:
        reorderNowCount > 0
          ? `${reorderNowCount} SKU(s) breached Reorder Point — order ${formatNumber(totalSuggestedPoQty)} units now`
          : approachingCount > 0
            ? `${approachingCount} SKU(s) approaching Reorder Point within 7 days`
            : 'All SKUs are safely above Reorder Point thresholds',
      summary:
        reorderNowCount > 0 || approachingCount > 0
          ? `Analyzed ${results.length} SKUs: ${reorderNowCount} require immediate POs, ${approachingCount} enter the 7-day reorder window soon, and ${formatNumber(totalSuggestedPoQty)} total units are recommended to hit target days cover.`
          : `All ${results.length} SKUs maintain healthy inventory buffers above their lead-time and safety-stock Reorder Points.`,
      summaryMetrics,
      issues,
      tablePreview,
      downloadableCsv: {
        filename: 'shopify-rop-po-plan.csv',
        buttonLabel: 'Download ROP & PO Plan CSV',
        content: stringifyCsv(csvHeaders, csvRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook,
    };
  },
  seo: {
    painPointHeadline: 'Stop Guessing When to Reorder—Prevent Lead-Time Stockouts Without Overbuying',
    painPointParagraphs: [
      'Cutting supplier purchase orders based on gut feel leaves Shopify brands bouncing between two expensive extremes: ordering too late and hitting a 2-week stockout while waiting on ocean or air freight, or ordering way too early and tying up working capital in stagnant warehouse pallets.',
      'True Reorder Point (ROP) math fixes this by separating average lead-time demand from worst-case volatility. By calculating Safety Stock using both your peak daily sales and your supplier’s longest historical lead time, you automatically build an exact shock absorber that keeps shelves full when a TikTok post spikes demand or customs delays a shipment.',
      'Paste your SKU velocity and lead-time metrics to instantly classify every variant into REORDER NOW, APPROACHING ROP (within 7 days), or HEALTHY, and export a ready-to-send Purchase Order quantity sheet.',
    ],
    howToSteps: [
      {
        title: 'Gather Current Stock & Sales Velocity',
        description:
          'Export Current Available inventory from Shopify and compute 30–90 day Average Daily Sales plus Peak (Max) Daily Sales per SKU.',
      },
      {
        title: 'Add Supplier Lead-Time Variance',
        description:
          'Enter both typical Average Lead Time Days and worst-case Max Lead Time Days alongside your Target Days Cover (e.g. 30–45 days).',
      },
      {
        title: 'Prioritize REORDER NOW Alerts',
        description:
          'Review critical items already below ROP (including negative oversold quantities) and SKUs crossing ROP within 7 days.',
      },
      {
        title: 'Export Your PO Replenishment CSV',
        description:
          'Download the ROP & PO Plan CSV containing exact Safety Stock, ROP thresholds, and Suggested PO Quantities.',
      },
    ],
    technicalNotes: [
      'Safety Stock = ceil((Max Daily Sales × Max Lead Time Days) − (Avg Daily Sales × Avg Lead Time Days)), floored at 0.',
      'Reorder Point (ROP) = ceil((Avg Daily Sales × Avg Lead Time Days) + Safety Stock).',
      'Days Until ROP = (Current Available − ROP) / Avg Daily Sales; items with <= 0 days are flagged REORDER NOW, 0 < days <= 7 are APPROACHING ROP, and > 7 are HEALTHY.',
      'Suggested PO Qty = max(0, ceil(Avg Daily Sales × (Avg Lead Time + Target Days Cover) + Safety Stock − Current Available)).',
    ],
    faqs: [
      {
        question: 'What is the difference between Safety Stock and Reorder Point (ROP)?',
        answer:
          'Safety Stock is the extra cushion held exclusively for unexpected demand surges or supplier delays. Reorder Point (ROP) is the stock level that triggers your next PO—equal to normal sales during lead time plus Safety Stock.',
      },
      {
        question: 'How does the calculator handle negative Shopify Available counts?',
        answer:
          'If a SKU is oversold (e.g. -4 Available), Days Until ROP goes negative, Status immediately marks REORDER NOW, and Suggested PO Qty automatically adds those 4 backordered units so your replenishment covers the deficit.',
      },
      {
        question: 'What should I use for Max Daily Sales if a SKU went viral once?',
        answer:
          'Avoid extreme one-day Black Friday outliers unless you are preparing for Q4. Using your 90th-percentile busy week daily average gives a realistic Safety Stock without bloating warehouse costs.',
      },
      {
        question: 'Can StockGuard protect my Shopify stock counts once I set ROP alerts?',
        answer:
          'Yes—StockGuard protects live inventory from vendor CSV zero-outs using a 20% Zero-Out Circuit Breaker and 1-Click Rollback, with a $0 Sandbox Plan Forever to dry-run any import.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: ['r/shopify', 'r/supplychain', 'Shopify Community Forums', 'Ecommerce Ops Communities'],
    searchTriggers: [
      'shopify reorder point formula spreadsheet',
      'how to calculate safety stock with variable lead time',
      'when to place supplier PO shopify',
      'best reorder point calculator csv',
    ],
    threadArchetype:
      'Merchant asking how to calculate safety stock and reorder points in Excel when supplier lead times keep slipping.',
    replyTemplate: `The clean formula that accounts for both demand spikes and late suppliers is:
Safety Stock = ceil((Max Daily Sales * Max Lead Time) - (Avg Daily Sales * Avg Lead Time))
ROP = ceil((Avg Daily Sales * Avg Lead Time) + Safety Stock)

If you want to run your whole SKU sheet in one paste instead of wiring Excel formulas, I built a free client-side ROP & PO planner that outputs Safety Stock, Days Until ROP, and Suggested PO Qty as a downloadable CSV:
${SITE_URL}/tools/shopify-reorder-point-rop-calculator/

Also worth noting—if you update stock via supplier CSVs, StockGuard has a free $0 Sandbox Plan forever with a 20% zero-out circuit breaker so bad vendor rows can't wipe out your safety buffer.`,
  },
};

// ============================================================================
// TOOL 22: Economic Order Quantity (EOQ) & Ordering Cost Optimizer
// ============================================================================

const EOQ_SAMPLE_CSV = `SKU,Annual Demand Units,Unit Cost,Ordering Cost Per PO,Holding Cost Pct,Supplier MOQ,Case Pack,Current Order Qty
CERAMIC-VASE-WHT,2400,14.50,85.00,26,50,12,60
SCENTED-CANDLE-VAN,4800,6.20,65.00,28,100,24,1200
LINEN-THROW-OAT,1500,22.00,110.00,25,40,10,50
BRASS-TRAY-SM,960,18.00,75.00,24,24,12,192
HAND-SOAP-CEDAR,3600,4.50,55.00,28,144,24,600`;

const eoqCalculatorTool: ToolDefinition = {
  slug: 'economic-order-quantity-eoq-shopify',
  category: 'financial-forecasting',
  shortName: 'EOQ Cost Optimizer',
  title: 'Economic Order Quantity (EOQ) & PO Cost Optimizer for Shopify',
  seoTitle: 'Shopify Economic Order Quantity (EOQ) Calculator | MOQ & Case Pack Optimizer',
  metaDescription:
    'Optimize Shopify purchase order batch sizes with classic Wilson EOQ rounded to Supplier MOQ and Case Packs—and quantify exact annual ordering + holding savings.',
  h1: 'Economic Order Quantity (EOQ) & Ordering Cost Optimizer',
  subtitle:
    'Balance per-PO freight & admin fees against annual warehouse carrying costs—automatically rounded up to your supplier’s Case Pack and floored at MOQ.',
  badge: 'PO Optimization · Tool 22',
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV',
  inputs: [
    {
      id: 'eoqCsv',
      label: 'EOQ & Supplier Constraints CSV',
      type: 'csv',
      rows: 7,
      placeholder:
        'SKU, Annual Demand Units, Unit Cost, Ordering Cost Per PO, Holding Cost Pct, Supplier MOQ, Case Pack, Current Order Qty',
      helperText:
        'Columns: SKU, Annual Demand Units, Unit Cost, Ordering Cost Per PO, Holding Cost Pct, Supplier MOQ, Case Pack, Current Order Qty.',
    },
  ],
  sampleData: {
    eoqCsv: EOQ_SAMPLE_CSV,
  },
  run(values) {
    const csvText = readStringParam(values, 'eoqCsv');

    const stockGuardHook: ToolRunResult['stockGuardHook'] = {
      riskBadge: 'Case Pack & Master/Child Sync',
      headline: 'Receiving Case Packs? Sync Master Cases to Individual Shopify Units Automatically',
      body: 'Ordering in supplier Case Packs only stays clean if your receiving workflow and bundle SKUs convert master cartons to sellable units accurately. StockGuard powers Shared-Component Bundle Sync and Multi-Location Move Restock—start free on the $0 Sandbox Plan Forever.',
      featureHighlight: 'Shared-Component Bundle Sync · $0 Sandbox Plan Forever · Starter $19/mo',
    };

    const parsed = parseCsv(csvText);
    if (parsed.rows.length === 0) {
      return buildEmptyInputResult({
        slug: 'economic-order-quantity-eoq-shopify',
        headline: 'Paste your SKU demand & supplier MOQ CSV to optimize PO batch sizes',
        expectedColumns: [
          'SKU',
          'Annual Demand Units',
          'Unit Cost',
          'Ordering Cost Per PO',
          'Holding Cost Pct',
          'Supplier MOQ',
          'Case Pack',
          'Current Order Qty',
        ],
        exportFilename: 'shopify-eoq-optimization.csv',
        exportButtonLabel: 'Download EOQ Optimization CSV',
        metricLabels: [
          'Annual EOQ Savings',
          'Current Annual Cost',
          'Optimal EOQ Annual Cost',
          'Suboptimal PO SKUs',
        ],
        stockGuardHook,
      });
    }

    const hasDemand = Boolean(findColumn(parsed.headers, ['Annual Demand Units', 'Annual Demand', 'Demand']));
    const hasCost = Boolean(findColumn(parsed.headers, ['Unit Cost', 'Cost Per Item', 'COGS', 'Cost']));
    if (!hasDemand && !hasCost) {
      return buildMissingColumnsResult({
        expectedColumns: [
          'SKU',
          'Annual Demand Units',
          'Unit Cost',
          'Ordering Cost Per PO',
          'Holding Cost Pct',
          'Supplier MOQ',
          'Case Pack',
          'Current Order Qty',
        ],
        detectedHeaders: parsed.headers,
        missingColumns: ['Annual Demand Units', 'Unit Cost'],
        exportFilename: 'shopify-eoq-optimization.csv',
        exportButtonLabel: 'Download EOQ Optimization CSV',
        metricLabels: [
          'Annual EOQ Savings',
          'Current Annual Cost',
          'Optimal EOQ Annual Cost',
          'Suboptimal PO SKUs',
        ],
        stockGuardHook,
      });
    }

    const issues: DiagnosticIssue[] = [];
    interface RowOut {
      sku: string;
      annualDemand: number;
      unitCost: number;
      orderingCost: number;
      holdingPct: number;
      moq: number;
      casePack: number;
      currentQty: number;
      rawEoq: number;
      optimalOrderQty: number;
      currentAnnualCost: number;
      optimalAnnualCost: number;
      annualSavings: number;
      optimalOrdersPerYear: number;
      currentOrdersPerYear: number;
    }

    const results: RowOut[] = [];
    let totalCurrentCost = 0;
    let totalOptimalCost = 0;
    let totalSavings = 0;
    let totalCurrentOrders = 0;
    let totalOptimalOrders = 0;
    let misSizedCount = 0;
    let overOrderedCount = 0;
    let underOrderedCount = 0;

    parsed.rows.forEach((row, idx) => {
      const sku = getCell(row, parsed.headers, ['SKU', 'Variant SKU', 'Product SKU', 'Item']) || `ROW-${idx + 1}`;
      const annualDemand = parseCellNumber(
        row,
        parsed.headers,
        ['Annual Demand Units', 'Annual Demand', 'Demand'],
        sku,
        'Annual Demand Units',
        issues,
      );
      const unitCost = parseCellNumber(
        row,
        parsed.headers,
        ['Unit Cost', 'Cost Per Item', 'COGS', 'Cost Per Unit', 'Cost'],
        sku,
        'Unit Cost',
        issues,
      );
      const orderingCost = parseCellNumber(
        row,
        parsed.headers,
        ['Ordering Cost Per PO', 'Ordering Cost', 'PO Cost', 'Setup Cost'],
        sku,
        'Ordering Cost Per PO',
        issues,
      );
      const holdingPct = parseCellNumber(
        row,
        parsed.headers,
        ['Holding Cost Pct', 'Holding Pct', 'Carrying Cost Pct', 'Holding Rate'],
        sku,
        'Holding Cost Pct',
        issues,
        { defaultIfBlank: 25, fallback: 25 },
      );
      const rawMoq = parseCellNumber(
        row,
        parsed.headers,
        ['Supplier MOQ', 'MOQ', 'Min Order Qty'],
        sku,
        'Supplier MOQ',
        issues,
        { defaultIfBlank: 1, fallback: 1 },
      );
      const rawCasePack = parseCellNumber(
        row,
        parsed.headers,
        ['Case Pack', 'Pack Size', 'Case Qty'],
        sku,
        'Case Pack',
        issues,
        { defaultIfBlank: 1, fallback: 1 },
      );
      const currentQty = parseCellNumber(
        row,
        parsed.headers,
        ['Current Order Qty', 'Current Qty', 'Order Qty'],
        sku,
        'Current Order Qty',
        issues,
      );

      const moq = Math.max(1, safeCeil(rawMoq));
      const casePack = Math.max(1, safeCeil(rawCasePack));
      const holdingDollarPerUnit = unitCost * (holdingPct / 100);

      let rawEoq = 0;
      let optimalOrderQty = 0;

      if (annualDemand > 0) {
        if (holdingDollarPerUnit <= 0) {
          issues.push({
            severity: 'warning',
            itemKey: sku,
            scope: 'Holding Cost',
            issue: 'Unit Cost or Holding Cost Pct is 0, making theoretical EOQ infinite',
            impact: 'Cannot minimize holding vs ordering tradeoff without a positive carrying cost.',
            fixApplied: 'Fell back to Supplier MOQ aligned to Case Pack.',
          });
          rawEoq = moq;
        } else if (orderingCost <= 0) {
          rawEoq = moq;
        } else {
          rawEoq = Math.sqrt((2 * annualDemand * orderingCost) / holdingDollarPerUnit);
        }
        const flooredAtMoq = Math.max(rawEoq, moq);
        optimalOrderQty = safeCeil(flooredAtMoq / casePack) * casePack;
      }

      const currentAnnualCost =
        annualDemand > 0 && currentQty > 0
          ? (annualDemand / currentQty) * orderingCost + (currentQty / 2) * holdingDollarPerUnit
          : 0;
      const optimalAnnualCost =
        annualDemand > 0 && optimalOrderQty > 0
          ? (annualDemand / optimalOrderQty) * orderingCost +
            (optimalOrderQty / 2) * holdingDollarPerUnit
          : 0;

      const annualSavings =
        currentQty > 0 ? Math.max(0, currentAnnualCost - optimalAnnualCost) : 0;
      const optimalOrdersPerYear = optimalOrderQty > 0 ? annualDemand / optimalOrderQty : 0;
      const currentOrdersPerYear = currentQty > 0 ? annualDemand / currentQty : 0;

      totalCurrentCost += currentAnnualCost;
      totalOptimalCost += optimalAnnualCost;
      totalSavings += annualSavings;
      totalCurrentOrders += currentOrdersPerYear;
      totalOptimalOrders += optimalOrdersPerYear;

      const relativeGap =
        optimalOrderQty > 0 ? Math.abs(currentQty - optimalOrderQty) / optimalOrderQty : 0;

      if (annualDemand > 0 && currentQty > 0 && (annualSavings >= 50 || relativeGap >= 0.25)) {
        misSizedCount++;
        const isOver = currentQty > optimalOrderQty;
        if (isOver) overOrderedCount++;
        else underOrderedCount++;

        issues.push({
          severity: annualSavings >= 300 ? 'critical' : 'warning',
          itemKey: sku,
          scope: isOver ? 'Over-Ordered Batch' : 'Under-Ordered Batch',
          issue: isOver
            ? `Current PO qty (${currentQty}) is ${roundTo(currentQty / Math.max(1, optimalOrderQty), 1)}x optimal EOQ (${optimalOrderQty}), bloating carrying costs`
            : `Current PO qty (${currentQty}) orders ${roundTo(currentOrdersPerYear, 1)}x/yr vs optimal ${roundTo(optimalOrdersPerYear, 1)}x/yr (${optimalOrderQty} units)`,
          impact: `Wasting ${formatCurrency(annualSavings)}/yr in excess ${isOver ? 'warehouse holding' : 'PO processing & freight'} fees.`,
          fixApplied: `Adjust standard PO qty to ${optimalOrderQty} units (${Math.round(optimalOrderQty / casePack)} cases of ${casePack}, >= MOQ ${moq}).`,
        });
      }

      if (annualDemand > 0 && currentQty === 0) {
        issues.push({
          severity: 'warning',
          itemKey: sku,
          scope: 'Missing Baseline PO Qty',
          issue: 'Current Order Qty is 0 while Annual Demand is positive',
          impact: 'Current annual cost comparison cannot be measured without your current PO batch size.',
          fixApplied: `Recommended starting PO qty is ${optimalOrderQty} units (${roundTo(optimalOrdersPerYear, 1)} POs/yr).`,
        });
      }

      if (annualDemand > 0 && currentQty > 0 && currentQty < moq) {
        issues.push({
          severity: 'warning',
          itemKey: sku,
          scope: 'MOQ Compliance',
          issue: `Current Order Qty (${currentQty}) is below Supplier MOQ (${moq})`,
          impact: 'Supplier orders below MOQ risk rejection or surcharge penalties.',
          fixApplied: `Floored Optimal EOQ at MOQ-aligned ${optimalOrderQty} units.`,
        });
      }

      results.push({
        sku,
        annualDemand,
        unitCost,
        orderingCost,
        holdingPct,
        moq,
        casePack,
        currentQty,
        rawEoq,
        optimalOrderQty,
        currentAnnualCost,
        optimalAnnualCost,
        annualSavings,
        optimalOrdersPerYear,
        currentOrdersPerYear,
      });
    });

    const riskLevel: ToolRunResult['riskLevel'] =
      issues.some((i) => i.severity === 'critical') || totalSavings >= 1000
        ? 'critical'
        : issues.length > 0 || totalSavings >= 50
          ? 'warning'
          : 'healthy';

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'Annual EOQ Savings',
        value: formatCurrency(totalSavings),
        subtext:
          totalCurrentCost > 0
            ? `${roundTo((totalSavings / totalCurrentCost) * 100, 1)}% ordering + holding cost reduction`
            : 'Already at optimal batch sizes',
        tone: totalSavings >= 500 ? 'danger' : totalSavings > 0 ? 'warning' : 'success',
      },
      {
        label: 'Current Annual Order+Hold',
        value: formatCurrency(totalCurrentCost),
        subtext: `${formatNumber(totalCurrentOrders, 1)} POs/yr at current batch sizes`,
        tone: 'neutral',
      },
      {
        label: 'Optimal EOQ Annual Cost',
        value: formatCurrency(totalOptimalCost),
        subtext: `${formatNumber(totalOptimalOrders, 1)} POs/yr (MOQ & case-pack aligned)`,
        tone: 'success',
      },
      {
        label: 'Suboptimal PO SKUs',
        value: `${misSizedCount} / ${results.length}`,
        subtext: `${overOrderedCount} over-ordered · ${underOrderedCount} too frequent`,
        tone: misSizedCount > 0 ? 'warning' : 'success',
      },
    ];

    const tablePreview: TablePreview = {
      title: 'EOQ Batch Size & Annual Cost Savings Comparison',
      headers: [
        'SKU',
        'Raw EOQ',
        'Optimal EOQ (Pack/MOQ)',
        'Current Qty',
        'Orders / Yr',
        'Current Cost',
        'Optimal Cost',
        'Annual Savings',
      ],
      rows: results.map((r) => [
        r.sku,
        roundTo(r.rawEoq, 1),
        r.optimalOrderQty,
        roundTo(r.currentQty, 0),
        roundTo(r.optimalOrdersPerYear, 1),
        formatCurrency(r.currentAnnualCost),
        formatCurrency(r.optimalAnnualCost),
        formatCurrency(r.annualSavings),
      ]),
    };

    const csvHeaders = [
      'SKU',
      'Annual Demand Units',
      'Unit Cost',
      'Ordering Cost Per PO',
      'Holding Cost Pct',
      'Supplier MOQ',
      'Case Pack',
      'Current Order Qty',
      'Raw EOQ',
      'Optimal EOQ (MOQ & Case Pack)',
      'Optimal Orders Per Year',
      'Current Annual Total Cost',
      'Optimal Annual Total Cost',
      'Annual Savings',
    ];
    const csvRows = results.map((r) => ({
      SKU: r.sku,
      'Annual Demand Units': roundTo(r.annualDemand, 0),
      'Unit Cost': roundTo(r.unitCost, 2).toFixed(2),
      'Ordering Cost Per PO': roundTo(r.orderingCost, 2).toFixed(2),
      'Holding Cost Pct': roundTo(r.holdingPct, 2),
      'Supplier MOQ': r.moq,
      'Case Pack': r.casePack,
      'Current Order Qty': roundTo(r.currentQty, 0),
      'Raw EOQ': roundTo(r.rawEoq, 2),
      'Optimal EOQ (MOQ & Case Pack)': r.optimalOrderQty,
      'Optimal Orders Per Year': roundTo(r.optimalOrdersPerYear, 2),
      'Current Annual Total Cost': roundTo(r.currentAnnualCost, 2).toFixed(2),
      'Optimal Annual Total Cost': roundTo(r.optimalAnnualCost, 2).toFixed(2),
      'Annual Savings': roundTo(r.annualSavings, 2).toFixed(2),
    }));

    return {
      riskLevel,
      headline:
        totalSavings > 0
          ? `Save ${formatCurrency(totalSavings)}/yr by aligning ${misSizedCount} SKU PO quantities to MOQ/Case-Pack EOQ`
          : 'Your current purchase order quantities are already EOQ-optimal',
      summary:
        totalSavings > 0
          ? `Comparing your current PO batch sizes (${formatCurrency(totalCurrentCost)}/yr) against MOQ- and Case-Pack-aligned EOQ (${formatCurrency(totalOptimalCost)}/yr) unlocks ${formatCurrency(totalSavings)} in annual savings across ${results.length} SKUs.`
          : `All ${results.length} analyzed SKUs sit within optimal Economic Order Quantity thresholds under your supplier MOQ and Case Pack constraints.`,
      summaryMetrics,
      issues,
      tablePreview,
      downloadableCsv: {
        filename: 'shopify-eoq-optimization.csv',
        buttonLabel: 'Download EOQ Optimization CSV',
        content: stringifyCsv(csvHeaders, csvRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook,
    };
  },
  seo: {
    painPointHeadline: 'Stop Bleeding Cash on Either Too-Frequent Freight Fees or Bloated Warehouse Pallets',
    painPointParagraphs: [
      'Every Shopify purchase order trades off two competing costs: fixed Ordering Cost (freight minimums, customs brokerage, receiving labor, and PO admin) versus Holding Cost (cost of capital, 3PL pallet storage, insurance, and shrinkage). Ordering tiny batches every two weeks drowns your margins in fixed shipping and setup fees—while buying 9 months of stock upfront freezes working capital and racks up 3PL storage bills.',
      'Classical Economic Order Quantity (EOQ) calculates the exact mathematical sweet spot where annual ordering cost equals annual holding cost, minimizing total inventory expense. However, textbook EOQ formulas break down in real wholesale purchasing because suppliers require Minimum Order Quantities (MOQs) and ship in rigid master Case Packs.',
      'This tool computes Wilson EOQ for every SKU, automatically floors at your Supplier MOQ and rounds up to the next full Case Pack, and quantifies your exact dollar savings versus your current PO habits.',
    ],
    howToSteps: [
      {
        title: 'Compile Annual Unit Demand & Cost',
        description:
          'Pull trailing 12-month unit sales (or projected annual demand), landed unit cost, and fixed cost per PO (shipping/admin/receiving).',
      },
      {
        title: 'Add Holding % & Supplier Pack Rules',
        description:
          'Enter annual carrying rate (typically 22%–30%), Supplier MOQ, Case Pack quantity, and your current typical order quantity.',
      },
      {
        title: 'Spot Over-Ordered & Over-Frequent SKUs',
        description:
          'Compare Current Annual Cost against Optimal EOQ Annual Cost to immediately see which SKUs waste the most money.',
      },
      {
        title: 'Export Your MOQ/Case-Pack PO Sheet',
        description:
          'Download the EOQ Optimization CSV with exact optimal order quantities and target PO cadences per year.',
      },
    ],
    technicalNotes: [
      'Raw EOQ = sqrt((2 × Annual Demand × Ordering Cost Per PO) / (Unit Cost × (Holding Cost Pct / 100))).',
      'Practical PO Qty = ceil(max(Raw EOQ, Supplier MOQ) / Case Pack) × Case Pack, guaranteeing both MOQ compliance and full-case ordering.',
      'Annual Total Cost(Q) = (Annual Demand / Q) × Ordering Cost + (Q / 2) × Unit Holding Cost.',
      'All calculations run locally in your browser with zero external API calls.',
    ],
    faqs: [
      {
        question: 'Why does the calculator round EOQ up to Case Pack after applying MOQ?',
        answer:
          'If a supplier only ships in cartons of 12 and requires an MOQ of 50, ordering 50 units is physically impossible without breaking a case. Flooring at MOQ and rounding up to full Case Packs guarantees every PO quantity is valid for your factory or distributor.',
      },
      {
        question: 'What should I include in Ordering Cost Per PO?',
        answer:
          'Include fixed per-shipment freight minimums, customs clearance/drayage fees, 3PL inbound receiving fees, and buyer admin time per PO—not the per-unit product cost itself.',
      },
      {
        question: 'What is a typical Holding Cost Percentage for Shopify brands?',
        answer:
          'Most DTC brands fall between 22% and 32% annually, combining 3PL pallet storage, insurance, inventory financing/opportunity cost of capital, and damage/obsolescence.',
      },
      {
        question: 'How does EOQ work alongside Reorder Point (ROP)?',
        answer:
          'ROP tells you WHEN to order (your unit trigger), while EOQ tells you HOW MUCH to order on each PO to minimize total annual logistics and holding costs.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: ['r/shopify', 'r/FulfillmentByAmazon', 'r/supplychain', 'Shopify Ops Slack'],
    searchTriggers: [
      'eoq formula with moq and case pack',
      'how much should i order from supplier',
      'balancing freight cost vs 3pl storage cost',
      'economic order quantity calculator ecommerce',
    ],
    threadArchetype:
      'Founder asking whether to order bigger batches to save on freight or smaller batches to save cash flow and 3PL fees.',
    replyTemplate: `That exact tradeoff (PO freight/setup fees vs. annual 3PL & capital carrying cost) is what Wilson EOQ solves: sqrt((2 * AnnualDemand * CostPerPO) / (UnitCost * HoldingRate)). The catch is you always have to floor it at Supplier MOQ and round up to full Case Packs.

If you want to benchmark your current PO sizes against optimal batch sizes, I made a free client-side calculator that handles MOQ + Case Pack rounding and outputs exact $ annual savings:
${SITE_URL}/tools/economic-order-quantity-eoq-shopify/

And when those master cartons arrive at your warehouse, StockGuard's $0 Sandbox lets you test case-pack / shared-component bundle sync and multi-location move restock before touching live stock.`,
  },
};

// ============================================================================
// TOOL 23: Dead-Stock Carrying Cost & Cash Recovery Calculator
// ============================================================================

const DEAD_STOCK_SAMPLE_CSV = `SKU,Units On Hand,Unit Cost,Selling Price,Days In Stock,Monthly Units Sold
HOLIDAY-SWEATER-RED,320,18.50,64.00,265,0
GLITTER-CASE-IP14,480,4.20,24.00,310,4
SUEDE-BOOT-TAN-07,110,42.00,145.00,175,10
BAMBOO-TRAY-SET,190,11.00,38.00,135,38
MUG-WARMER-SLATE,140,12.00,36.00,105,40
EVERYDAY-TEE-BLK,240,8.00,32.00,40,180`;

const deadStockCalculatorTool: ToolDefinition = {
  slug: 'dead-stock-carrying-cost-calculator',
  category: 'financial-forecasting',
  shortName: 'Dead-Stock Cash Recovery',
  title: 'Shopify Dead-Stock Carrying Cost & Cash Recovery Calculator',
  seoTitle: 'Shopify Dead-Stock Carrying Cost & Liquidation Calculator | Free CSV Tool',
  metaDescription:
    'Quantify tied-up capital, accrued carrying burn, next-90-day storage drain, months of supply, break-even liquidation price, and clearance discount tiers (20/35/50%).',
  h1: 'Dead-Stock Carrying Cost & Cash Recovery Calculator',
  subtitle:
    'Expose how much working capital is trapped in slow-moving Shopify variants, calculate future 90-day carrying burn, and set exact break-even liquidation prices.',
  badge: 'Cash Recovery · Tool 23',
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV',
  inputs: [
    {
      id: 'agingCsv',
      label: 'Aging Inventory CSV',
      type: 'csv',
      rows: 7,
      placeholder: 'SKU, Units On Hand, Unit Cost, Selling Price, Days In Stock, Monthly Units Sold',
      helperText:
        'Columns: SKU, Units On Hand, Unit Cost, Selling Price, Days In Stock, Monthly Units Sold.',
    },
    {
      id: 'annualCarryingRatePct',
      label: 'Annual Inventory Carrying Rate (%)',
      type: 'number',
      defaultValue: 28,
      helperText: 'Combined 3PL storage, capital cost, insurance, and shrinkage (standard DTC rate: 25–32%).',
    },
  ],
  sampleData: {
    agingCsv: DEAD_STOCK_SAMPLE_CSV,
    annualCarryingRatePct: 28,
  },
  run(values) {
    const csvText = readStringParam(values, 'agingCsv');
    const annualCarryingRatePct = readNumParam(values, 'annualCarryingRatePct', 28, { min: 0, max: 200 });
    const annualRate = annualCarryingRatePct / 100;

    const stockGuardHook: ToolRunResult['stockGuardHook'] = {
      riskBadge: 'Bundle Clearance & Safe Sync',
      headline: 'Clear Aging Inventory Faster via Shared-Component Bundles—Without Overselling',
      body: 'Turning dead stock into slow-mover bundles is one of the highest-margin ways to recover cash without slashing flagship prices. StockGuard keeps your clearance bundles synced to actual component stock in real time—test it risk-free on the $0 Sandbox Plan Forever.',
      featureHighlight: 'Shared-Component Bundle Sync · 1-Click Rollback · $0 Sandbox Plan Forever',
    };

    const parsed = parseCsv(csvText);
    if (parsed.rows.length === 0) {
      return buildEmptyInputResult({
        slug: 'dead-stock-carrying-cost-calculator',
        headline: 'Paste your aging inventory CSV to calculate carrying burn & liquidation pricing',
        expectedColumns: [
          'SKU',
          'Units On Hand',
          'Unit Cost',
          'Selling Price',
          'Days In Stock',
          'Monthly Units Sold',
        ],
        exportFilename: 'dead-stock-cash-recovery.csv',
        exportButtonLabel: 'Download Dead-Stock Cash Recovery CSV',
        metricLabels: [
          'Tied-Up Dead/Slow Capital',
          'Accrued Carrying Burn',
          'Projected 90d Burn',
          'Est. Cash Recoverable',
        ],
        stockGuardHook,
      });
    }

    const hasUnits = Boolean(findColumn(parsed.headers, ['Units On Hand', 'On Hand', 'Available', 'Qty']));
    const hasCost = Boolean(findColumn(parsed.headers, ['Unit Cost', 'Cost Per Item', 'COGS', 'Cost']));
    if (!hasUnits && !hasCost) {
      return buildMissingColumnsResult({
        expectedColumns: [
          'SKU',
          'Units On Hand',
          'Unit Cost',
          'Selling Price',
          'Days In Stock',
          'Monthly Units Sold',
        ],
        detectedHeaders: parsed.headers,
        missingColumns: ['Units On Hand', 'Unit Cost'],
        exportFilename: 'dead-stock-cash-recovery.csv',
        exportButtonLabel: 'Download Dead-Stock Cash Recovery CSV',
        metricLabels: [
          'Tied-Up Dead/Slow Capital',
          'Accrued Carrying Burn',
          'Projected 90d Burn',
          'Est. Cash Recoverable',
        ],
        stockGuardHook,
      });
    }

    const issues: DiagnosticIssue[] = [];
    interface RowOut {
      sku: string;
      unitsOnHand: number;
      unitCost: number;
      sellingPrice: number;
      daysInStock: number;
      monthlySold: number;
      tiedUpCapital: number;
      accruedCarryingCost: number;
      projected90dBurn: number;
      monthsOfSupply: number | null;
      breakEvenPrice: number;
      discountPct: 0 | 20 | 35 | 50;
      clearancePrice: number;
      recoverableCash: number;
    }

    const results: RowOut[] = [];
    let totalCapital = 0;
    let deadSlowCapital = 0;
    let totalAccruedCost = 0;
    let totalProjected90dBurn = 0;
    let totalRecoverableCash = 0;
    let agingSkuCount = 0;

    parsed.rows.forEach((row, idx) => {
      const sku = getCell(row, parsed.headers, ['SKU', 'Variant SKU', 'Product SKU', 'Item']) || `ROW-${idx + 1}`;
      const unitsOnHand = parseCellNumber(
        row,
        parsed.headers,
        ['Units On Hand', 'On Hand', 'Available', 'Variant Inventory Qty', 'Units'],
        sku,
        'Units On Hand',
        issues,
      );
      const unitCost = parseCellNumber(
        row,
        parsed.headers,
        ['Unit Cost', 'COGS', 'Cost'],
        sku,
        'Unit Cost',
        issues,
      );
      const sellingPrice = parseCellNumber(
        row,
        parsed.headers,
        ['Selling Price', 'Retail Price', 'Price'],
        sku,
        'Selling Price',
        issues,
      );
      const daysInStock = parseCellNumber(
        row,
        parsed.headers,
        ['Days In Stock', 'Age Days', 'Days Held'],
        sku,
        'Days In Stock',
        issues,
      );
      const monthlySold = parseCellNumber(
        row,
        parsed.headers,
        ['Monthly Units Sold', 'Monthly Sales', 'Units Sold 30d'],
        sku,
        'Monthly Units Sold',
        issues,
      );

      const tiedUpCapital = unitsOnHand * unitCost;
      const accruedCarryingCost = tiedUpCapital * annualRate * (daysInStock / 365);
      const projected90dBurn = tiedUpCapital * annualRate * (90 / 365);
      const monthsOfSupply =
        monthlySold > 0 ? unitsOnHand / monthlySold : unitsOnHand > 0 ? null : 0;
      const future90dUnitCarrying = unitCost * annualRate * (90 / 365);
      const breakEvenPrice = Math.max(0, unitCost - future90dUnitCarrying);

      let discountPct: 0 | 20 | 35 | 50 = 0;
      if (unitsOnHand > 0) {
        if (monthsOfSupply === null || monthsOfSupply >= 12 || (daysInStock >= 180 && monthsOfSupply >= 6)) {
          discountPct = 50;
        } else if (monthsOfSupply >= 6 || (daysInStock >= 120 && monthsOfSupply >= 4)) {
          discountPct = 35;
        } else if (monthsOfSupply >= 3 || (daysInStock >= 90 && monthsOfSupply >= 2.5)) {
          discountPct = 20;
        }
      }

      const clearancePrice = sellingPrice * (1 - discountPct / 100);
      const recoverableCash = discountPct > 0 ? unitsOnHand * clearancePrice : 0;

      totalCapital += tiedUpCapital;
      totalAccruedCost += accruedCarryingCost;
      totalProjected90dBurn += projected90dBurn;
      if (discountPct > 0) {
        agingSkuCount++;
        deadSlowCapital += tiedUpCapital;
        totalRecoverableCash += recoverableCash;

        const supplyText =
          monthsOfSupply === null ? '0 monthly sales (Dead Stock)' : `${roundTo(monthsOfSupply, 1)} mo supply`;
        issues.push({
          severity: discountPct === 50 ? 'critical' : 'warning',
          itemKey: sku,
          scope: `${formatNumber(daysInStock, 0)}d Age · ${supplyText}`,
          issue: `${formatCurrency(tiedUpCapital)} trapped in ${formatNumber(unitsOnHand, 0)} stagnant units (${formatCurrency(projected90dBurn)} next-90d holding burn)`,
          impact: `Accrued ${formatCurrency(accruedCarryingCost)} in holding costs to date. Break-even liquidation floor is ${formatCurrency(breakEvenPrice)}/unit.`,
          fixApplied: `Run ${discountPct}% ${discountPct === 50 ? 'liquidation / bundle' : 'clearance'} campaign at ${formatCurrency(clearancePrice)}/unit to recover ${formatCurrency(recoverableCash)}.`,
        });
      }

      results.push({
        sku,
        unitsOnHand,
        unitCost,
        sellingPrice,
        daysInStock,
        monthlySold,
        tiedUpCapital,
        accruedCarryingCost,
        projected90dBurn,
        monthsOfSupply,
        breakEvenPrice,
        discountPct,
        clearancePrice,
        recoverableCash,
      });
    });

    const riskLevel: ToolRunResult['riskLevel'] =
      issues.some((i) => i.severity === 'critical') || deadSlowCapital >= 5000
        ? 'critical'
        : agingSkuCount > 0 || issues.length > 0
          ? 'warning'
          : 'healthy';

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'Tied-Up Dead/Slow Capital',
        value: formatCurrency(deadSlowCapital),
        subtext: `${formatCurrency(totalCapital)} total inventory at cost`,
        tone: deadSlowCapital >= 5000 ? 'danger' : deadSlowCapital > 0 ? 'warning' : 'success',
      },
      {
        label: 'Accrued Carrying Burn',
        value: formatCurrency(totalAccruedCost),
        subtext: `Accumulated at ${annualCarryingRatePct}%/yr holding cost`,
        tone: totalAccruedCost > 500 ? 'warning' : 'neutral',
      },
      {
        label: 'Projected 90d Burn',
        value: formatCurrency(totalProjected90dBurn),
        subtext: 'Storage & capital cost over the next 90 days',
        tone: deadSlowCapital > 0 ? 'danger' : 'success',
      },
      {
        label: 'Est. Cash Recoverable',
        value: formatCurrency(totalRecoverableCash),
        subtext: `${agingSkuCount} SKUs flagged for 20–50% clearance`,
        tone: agingSkuCount > 0 ? 'warning' : 'success',
      },
    ];

    const tablePreview: TablePreview = {
      title: 'Dead-Stock Carrying Burn & Clearance Pricing Plan',
      headers: [
        'SKU',
        'Tied-Up Capital',
        'Accrued Cost',
        '90d Holding Burn',
        'Months Supply',
        'Break-Even Price',
        'Clearance Tier',
      ],
      rows: results.map((r) => [
        r.sku,
        formatCurrency(r.tiedUpCapital),
        formatCurrency(r.accruedCarryingCost),
        formatCurrency(r.projected90dBurn),
        r.monthsOfSupply === null ? 'No Sales (Dead)' : `${roundTo(r.monthsOfSupply, 1)} mo`,
        formatCurrency(r.breakEvenPrice),
        r.discountPct > 0 ? `${r.discountPct}% Off (${formatCurrency(r.clearancePrice)})` : '0% (Keep Full Price)',
      ]),
    };

    const csvHeaders = [
      'SKU',
      'Units On Hand',
      'Unit Cost',
      'Selling Price',
      'Days In Stock',
      'Monthly Units Sold',
      'Tied-Up Capital',
      'Accrued Carrying Cost',
      'Projected 90-Day Burn',
      'Months Supply Remaining',
      'Break-Even Liquidation Price',
      'Recommended Discount Pct',
      'Target Clearance Price',
      'Recoverable Gross Cash',
    ];
    const csvRows = results.map((r) => ({
      SKU: r.sku,
      'Units On Hand': roundTo(r.unitsOnHand, 0),
      'Unit Cost': roundTo(r.unitCost, 2).toFixed(2),
      'Selling Price': roundTo(r.sellingPrice, 2).toFixed(2),
      'Days In Stock': roundTo(r.daysInStock, 0),
      'Monthly Units Sold': roundTo(r.monthlySold, 2),
      'Tied-Up Capital': roundTo(r.tiedUpCapital, 2).toFixed(2),
      'Accrued Carrying Cost': roundTo(r.accruedCarryingCost, 2).toFixed(2),
      'Projected 90-Day Burn': roundTo(r.projected90dBurn, 2).toFixed(2),
      'Months Supply Remaining': r.monthsOfSupply === null ? 'INF' : roundTo(r.monthsOfSupply, 1),
      'Break-Even Liquidation Price': roundTo(r.breakEvenPrice, 2).toFixed(2),
      'Recommended Discount Pct': `${r.discountPct}%`,
      'Target Clearance Price': roundTo(r.clearancePrice, 2).toFixed(2),
      'Recoverable Gross Cash': roundTo(r.recoverableCash, 2).toFixed(2),
    }));

    return {
      riskLevel,
      headline:
        agingSkuCount > 0
          ? `${formatCurrency(deadSlowCapital)} trapped in ${agingSkuCount} slow/dead SKU(s) — recover up to ${formatCurrency(totalRecoverableCash)}`
          : 'Healthy inventory velocity — zero dead-stock clearance required',
      summary:
        agingSkuCount > 0
          ? `Aging SKUs have already accumulated ${formatCurrency(totalAccruedCost)} in carrying costs across the catalog and will burn another ${formatCurrency(totalProjected90dBurn)} over the next 90 days. Tiered 20%–50% clearance or bundling can unlock ${formatCurrency(totalRecoverableCash)} in working capital.`
          : `All ${results.length} analyzed SKUs turn over quickly under 3 months of supply with healthy days-in-stock velocity.`,
      summaryMetrics,
      issues,
      tablePreview,
      downloadableCsv: {
        filename: 'dead-stock-cash-recovery.csv',
        buttonLabel: 'Download Dead-Stock Cash Recovery CSV',
        content: stringifyCsv(csvHeaders, csvRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook,
    };
  },
  seo: {
    painPointHeadline: 'Why "Waiting to Sell at Full Price" Slowly Bankrupts Your Cash Flow',
    painPointParagraphs: [
      'When seasonal colors, outdated phone cases, or slow size runs sit on warehouse shelves for 6 to 12 months, merchants instinctively resist discounting because they want to protect unit margin. What gets ignored is the silent compound tax of inventory carrying costs—3PL bin fees, capital cost, insurance, and damage typically burn 25% to 32% of inventory value every single year.',
      'Holding $15,000 of stagnant stock for another quarter doesn’t stay neutral—it actively drains over $1,000 in cash while starving your profitable Grade A heroes of purchase-order budget. Once you compute your Break-Even Liquidation Price (Unit Cost minus the carrying cost you avoid over the next 90 days), discounting or bundling dead stock immediately becomes net cash-positive.',
      'Upload or paste your aging SKU metrics to segment dead stock into 20%, 35%, and 50% clearance or bundle tiers and export a clean cash-recovery action sheet.',
    ],
    howToSteps: [
      {
        title: 'Export On-Hand Units & Aging Days',
        description:
          'Pull Units On Hand, Unit Cost, Selling Price, Days In Stock, and Monthly Units Sold from Shopify Inventory reports or your 3PL.',
      },
      {
        title: 'Set Your Annual Carrying Rate (%)',
        description:
          'Adjust your store’s carrying percentage (default 28% covering 3PL storage, capital cost, insurance, and shrinkage).',
      },
      {
        title: 'Review 90-Day Burn & Break-Even Price',
        description:
          'Identify SKUs with 12+ months of supply or zero velocity where waiting another 90 days destroys net cash.',
      },
      {
        title: 'Launch Bundle or Clearance Tiers',
        description:
          'Export the Cash Recovery CSV and bundle 35%–50% clearance items with fast movers using safe component-synced Shopify bundles.',
      },
    ],
    technicalNotes: [
      'Accrued Carrying Cost = (Units On Hand × Unit Cost) × (Annual Rate / 100) × (Days In Stock / 365).',
      'Projected 90-Day Burn = (Units On Hand × Unit Cost) × (Annual Rate / 100) × (90 / 365).',
      'Break-Even Liquidation Price = max(0, Unit Cost − Future 90-Day Unit Carrying Cost).',
      'Clearance Tiers: 50% for dead stock (0 sales or >=12 mo supply or >=180d & >=6 mo), 35% for slow stock (>=6 mo or >=120d & >=4 mo), 20% for mild drag (>=3 mo or >=90d & >=2.5 mo).',
    ],
    faqs: [
      {
        question: 'Why is Break-Even Liquidation Price lower than my Unit Cost?',
        answer:
          'Because keeping an unsold item in storage for another 90 days costs cash in 3PL storage, insurance, and capital. Selling today at Unit Cost minus those avoided 90-day carrying charges leaves you financially even while freeing cash to buy winning SKUs.',
      },
      {
        question: 'Should I liquidate dead stock via flash discounts or bundles?',
        answer:
          'Bundling slow movers with best-sellers often recovers higher gross margin without training shoppers to wait for 50%-off storewide sales. Just ensure your bundle SKUs sync component inventory in real time.',
      },
      {
        question: 'What makes up the default 28% Annual Carrying Rate?',
        answer:
          'Standard ecommerce benchmarks combine cost of working capital (~10–14%), warehouse/3PL storage & handling (~8–10%), plus insurance, shrinkage, and seasonal obsolescence (~6–8%).',
      },
      {
        question: 'How does StockGuard help clear dead stock safely?',
        answer:
          'StockGuard’s Shared-Component Bundle Sync keeps liquidation bundles tied to live warehouse counts so you never oversell the fast-moving anchor item—testable anytime in the $0 Sandbox Plan Forever.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: ['r/shopify', 'r/ecommerce', 'Shopify Community Forums', '3PL & Inventory Groups'],
    searchTriggers: [
      'how to calculate dead stock carrying cost',
      'when to liquidate slow moving shopify inventory',
      'break even clearance price formula',
      'too much cash tied up in slow inventory',
    ],
    threadArchetype:
      'Merchant asking how deeply to discount aging inventory that has sat in a 3PL for 6+ months without taking a bath.',
    replyTemplate: `A helpful rule of thumb is computing your Break-Even Liquidation Price as Unit Cost minus the next 90 days of carrying cost (typically ~28%/yr across 3PL storage + cost of capital + shrinkage). Holding dead stock isn't free—waiting another quarter drains real cash you could reinvest into Grade A winners.

If you want to slice your aging SKU sheet into 20% / 35% / 50% clearance or bundle tiers automatically, I built a free client-side calculator here:
${SITE_URL}/tools/dead-stock-carrying-cost-calculator/

Tip: pairing 35–50% dead stock into "value bundles" with a fast-mover preserves brand perception—and StockGuard's $0 Sandbox lets you test shared-component bundle sync before pushing anything live.`,
  },
};

// ============================================================================
// TOOL 24: ABC Pareto Inventory Classification Analyzer (80 / 15 / 5)
// ============================================================================

const ABC_SAMPLE_CSV = `SKU,Title,Units Sold 90d,Unit Price,Unit Cost,Units On Hand
HERO-SERUM-50ML,Glow Peptide Serum 50ml,900,68.00,15.00,45
CLOUD-CLEANSER,Cloud Barrier Cleanser,540,38.00,8.50,180
BARRIER-BALM,Ceramide Recovery Balm,360,46.00,11.00,24
HYDRA-MIST,Rosewater Hydra Mist,210,32.00,7.00,140
EYE-PATCH-30PK,Hydrogel Eye Patches,120,29.00,6.80,85
LIP-OIL-BERRY,Tinted Berry Lip Oil,90,22.00,4.50,70
TRAVEL-POUCH-PNK,Vegan Travel Pouch,25,18.00,5.20,160
COMB-WOOD-SM,Pocket Cedar Comb,12,14.00,3.80,95`;

const abcAnalyzerTool: ToolDefinition = {
  slug: 'abc-inventory-classification-analyzer',
  category: 'financial-forecasting',
  shortName: 'ABC Pareto Analyzer',
  title: 'Shopify ABC Inventory Classification Analyzer (80 / 15 / 5 Pareto)',
  seoTitle: 'Shopify ABC Inventory Analysis Calculator (80/15/5 Pareto) | Free CSV Tool',
  metaDescription:
    'Automatically classify Shopify SKUs into Grade A (top 80% revenue), Grade B (next 15%), and Grade C (bottom 5%), flagging urgent <14d stockout threats and >120d capital traps.',
  h1: 'ABC Inventory Classification Analyzer (Pareto 80 / 15 / 5)',
  subtitle:
    'Rank your entire catalog by 90-day revenue contribution—instantly spotting Grade A cash cows under 14 days cover and Grade C slow movers hoarding warehouse capital.',
  badge: 'Pareto Intelligence · Tool 24',
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV',
  inputs: [
    {
      id: 'salesCsv',
      label: '90-Day SKU Sales & On-Hand Stock CSV',
      type: 'csv',
      rows: 8,
      placeholder: 'SKU, Title, Units Sold 90d, Unit Price, Unit Cost, Units On Hand',
      helperText:
        'Columns: SKU, Title, Units Sold 90d, Unit Price, Unit Cost, Units On Hand.',
    },
  ],
  sampleData: {
    salesCsv: ABC_SAMPLE_CSV,
  },
  run(values) {
    const csvText = readStringParam(values, 'salesCsv');

    const stockGuardHook: ToolRunResult['stockGuardHook'] = {
      riskBadge: 'Protect Grade A Heroes',
      headline: 'Never Let a Bad CSV Sync Zero Out Your Top 80% Revenue SKUs',
      body: 'A single wipeout on a Grade A hero SKU hurts 16x more than a Grade C SKU. StockGuard shields your catalog with a 20% Zero-Out Circuit Breaker, Pre-Sync Snapshots, and 1-Click Rollback—start on our $0 Sandbox Plan Forever.',
      featureHighlight: '20% Zero-Out Circuit Breaker · 1-Click Rollback · $0 Sandbox Plan Forever',
    };

    const parsed = parseCsv(csvText);
    if (parsed.rows.length === 0) {
      return buildEmptyInputResult({
        slug: 'abc-inventory-classification-analyzer',
        headline: 'Paste your 90-day SKU sales CSV to run Pareto 80/15/5 ABC classification',
        expectedColumns: ['SKU', 'Title', 'Units Sold 90d', 'Unit Price', 'Unit Cost', 'Units On Hand'],
        exportFilename: 'shopify-abc-classification.csv',
        exportButtonLabel: 'Download ABC Tiered CSV',
        metricLabels: [
          'Grade A Revenue Share',
          'Grade A Threats (<14d)',
          'Grade C Hoarded (>120d)',
          'Total 90-Day Revenue',
        ],
        stockGuardHook,
      });
    }

    const hasUnitsSold = Boolean(findColumn(parsed.headers, ['Units Sold 90d', 'Units Sold', 'Qty Sold']));
    const hasPrice = Boolean(findColumn(parsed.headers, ['Unit Price', 'Selling Price', 'Price']));
    if (!hasUnitsSold && !hasPrice) {
      return buildMissingColumnsResult({
        expectedColumns: ['SKU', 'Title', 'Units Sold 90d', 'Unit Price', 'Unit Cost', 'Units On Hand'],
        detectedHeaders: parsed.headers,
        missingColumns: ['Units Sold 90d', 'Unit Price'],
        exportFilename: 'shopify-abc-classification.csv',
        exportButtonLabel: 'Download ABC Tiered CSV',
        metricLabels: [
          'Grade A Revenue Share',
          'Grade A Threats (<14d)',
          'Grade C Hoarded (>120d)',
          'Total 90-Day Revenue',
        ],
        stockGuardHook,
      });
    }

    const issues: DiagnosticIssue[] = [];
    type AbcGrade = 'A' | 'B' | 'C';

    interface ItemWork {
      rowIndex: number;
      sku: string;
      title: string;
      unitsSold90d: number;
      unitPrice: number;
      unitCost: number;
      unitsOnHand: number;
      revenue90d: number;
      profit90d: number;
      inventoryValue: number;
      daysOfCover: number | null;
      revenueSharePct: number;
      cumulativeSharePct: number;
      grade: AbcGrade;
      flag: string;
    }

    const items: ItemWork[] = [];
    let totalRevenue90d = 0;
    let totalInventoryValue = 0;

    parsed.rows.forEach((row, idx) => {
      const sku = getCell(row, parsed.headers, ['SKU', 'Variant SKU', 'Product SKU', 'Item']) || `ROW-${idx + 1}`;
      const title = getCell(row, parsed.headers, ['Title', 'Product Title', 'Name']) || sku;
      const unitsSold90d = parseCellNumber(
        row,
        parsed.headers,
        ['Units Sold 90d', 'Units Sold', 'Qty Sold', 'Sales 90d'],
        sku,
        'Units Sold 90d',
        issues,
      );
      const unitPrice = parseCellNumber(
        row,
        parsed.headers,
        ['Unit Price', 'Selling Price', 'Price'],
        sku,
        'Unit Price',
        issues,
      );
      const unitCost = parseCellNumber(
        row,
        parsed.headers,
        ['Unit Cost', 'COGS', 'Cost'],
        sku,
        'Unit Cost',
        issues,
      );
      const unitsOnHand = parseCellNumber(
        row,
        parsed.headers,
        ['Units On Hand', 'On Hand', 'Available', 'Qty'],
        sku,
        'Units On Hand',
        issues,
      );

      const revenue90d = unitsSold90d * unitPrice;
      const profit90d = unitsSold90d * (unitPrice - unitCost);
      const inventoryValue = unitsOnHand * unitCost;
      const dailyVelocity = unitsSold90d / 90;
      const daysOfCover =
        dailyVelocity > 0 ? unitsOnHand / dailyVelocity : unitsOnHand > 0 ? null : 0;

      totalRevenue90d += revenue90d;
      totalInventoryValue += inventoryValue;

      items.push({
        rowIndex: idx,
        sku,
        title,
        unitsSold90d,
        unitPrice,
        unitCost,
        unitsOnHand,
        revenue90d,
        profit90d,
        inventoryValue,
        daysOfCover,
        revenueSharePct: 0,
        cumulativeSharePct: 0,
        grade: 'C',
        flag: 'BALANCED',
      });
    });

    items.sort((a, b) => b.revenue90d - a.revenue90d || a.rowIndex - b.rowIndex);

    const EPS = 1e-9;
    let runningRevenue = 0;
    let gradeACount = 0;
    let gradeARevenue = 0;
    let gradeAUrgentCount = 0;
    let gradeAUrgentRevAtRisk = 0;
    let gradeCHoardedCount = 0;
    let gradeCHoardedCapital = 0;

    items.forEach((item, idx) => {
      runningRevenue += item.revenue90d;
      item.revenueSharePct = totalRevenue90d > 0 ? (item.revenue90d / totalRevenue90d) * 100 : 0;
      item.cumulativeSharePct = totalRevenue90d > 0 ? (runningRevenue / totalRevenue90d) * 100 : 100;

      if (totalRevenue90d <= 0) {
        item.grade = 'C';
      } else if (idx === 0 || item.cumulativeSharePct <= 80 + EPS) {
        item.grade = 'A';
      } else if (item.cumulativeSharePct <= 95 + EPS) {
        item.grade = 'B';
      } else {
        item.grade = 'C';
      }

      if (item.grade === 'A') {
        gradeACount++;
        gradeARevenue += item.revenue90d;
        if (item.daysOfCover !== null && item.daysOfCover < 14) {
          item.flag = 'URGENT STOCKOUT THREAT (<14d)';
          gradeAUrgentCount++;
          gradeAUrgentRevAtRisk += item.revenue90d;
          issues.push({
            severity: 'critical',
            itemKey: item.sku,
            scope: `Grade A (${roundTo(item.revenueSharePct, 1)}% rev) · ${roundTo(item.daysOfCover, 1)}d Cover`,
            issue: `Top revenue driver "${item.title}" has only ${roundTo(item.daysOfCover, 1)} days of cover (${item.unitsOnHand} units on hand)`,
            impact: `Threatens ${formatCurrency(item.revenue90d)} in 90-day core revenue if supplier replenishment lags.`,
            fixApplied: 'Expedite PO immediately and lock SKU under StockGuard 20% Zero-Out Circuit Breaker.',
          });
        }
      } else if (item.grade === 'C') {
        const isHoarding =
          (item.daysOfCover === null && item.unitsOnHand > 0) ||
          (item.daysOfCover !== null && item.daysOfCover > 120);
        if (isHoarding && item.inventoryValue > 0) {
          item.flag = 'HOARDING CAPITAL (>120d)';
          gradeCHoardedCount++;
          gradeCHoardedCapital += item.inventoryValue;
          const coverLabel =
            item.daysOfCover === null ? 'No 90d sales' : `${roundTo(item.daysOfCover, 0)}d cover`;
          issues.push({
            severity: 'warning',
            itemKey: item.sku,
            scope: `Grade C (${roundTo(item.revenueSharePct, 1)}% rev) · ${coverLabel}`,
            issue: `Long-tail SKU "${item.title}" is hoarding ${formatCurrency(item.inventoryValue)} in stock (${coverLabel})`,
            impact: 'Working capital locked in bottom 5% revenue tail instead of funding Grade A heroes.',
            fixApplied: 'Halt reorders and bundle/discount to convert trapped inventory back into cash.',
          });
        }
      }
    });

    const gradeASharePct = totalRevenue90d > 0 ? (gradeARevenue / totalRevenue90d) * 100 : 0;
    const riskLevel: ToolRunResult['riskLevel'] =
      gradeAUrgentCount > 0 || issues.some((i) => i.severity === 'critical')
        ? 'critical'
        : gradeCHoardedCount > 0 || issues.length > 0
          ? 'warning'
          : 'healthy';

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'Grade A Revenue Share',
        value: `${roundTo(gradeASharePct, 1)}%`,
        subtext: `${gradeACount} of ${items.length} SKUs drive ${formatCurrency(gradeARevenue)}`,
        tone: 'neutral',
      },
      {
        label: 'Grade A Threats (<14d)',
        value: `${gradeAUrgentCount}`,
        subtext:
          gradeAUrgentCount > 0
            ? `${formatCurrency(gradeAUrgentRevAtRisk)} 90d rev under 14d cover`
            : 'All Grade A SKUs >= 14 days cover',
        tone: gradeAUrgentCount > 0 ? 'danger' : 'success',
      },
      {
        label: 'Grade C Hoarded (>120d)',
        value: formatCurrency(gradeCHoardedCapital),
        subtext: `${gradeCHoardedCount} Grade C SKUs holding >120d stock`,
        tone: gradeCHoardedCount > 0 ? 'warning' : 'success',
      },
      {
        label: 'Total 90-Day Revenue',
        value: formatCurrency(totalRevenue90d),
        subtext: `${formatCurrency(totalInventoryValue)} total stock value on hand`,
        tone: 'neutral',
      },
    ];

    const tablePreview: TablePreview = {
      title: 'ABC Pareto Classification & Stock Cover Risk',
      headers: [
        'SKU',
        'Grade',
        '90d Revenue',
        'Cum. Share',
        'Days Cover',
        'Stock Value',
        'Diagnostic Flag',
      ],
      rows: items.map((item) => [
        item.sku,
        `Grade ${item.grade}`,
        formatCurrency(item.revenue90d),
        `${roundTo(item.cumulativeSharePct, 1)}%`,
        item.daysOfCover === null ? 'No 90d Sales' : `${roundTo(item.daysOfCover, 1)}d`,
        formatCurrency(item.inventoryValue),
        item.flag,
      ]),
    };

    const csvHeaders = [
      'SKU',
      'Title',
      'ABC Grade',
      'Units Sold 90d',
      'Unit Price',
      'Unit Cost',
      '90d Revenue',
      '90d Gross Profit',
      'Revenue Share Pct',
      'Cumulative Share Pct',
      'Units On Hand',
      'Stock Value At Cost',
      'Days Cover',
      'Diagnostic Flag',
    ];
    const csvRows = items.map((item) => ({
      SKU: item.sku,
      Title: item.title,
      'ABC Grade': item.grade,
      'Units Sold 90d': roundTo(item.unitsSold90d, 0),
      'Unit Price': roundTo(item.unitPrice, 2).toFixed(2),
      'Unit Cost': roundTo(item.unitCost, 2).toFixed(2),
      '90d Revenue': roundTo(item.revenue90d, 2).toFixed(2),
      '90d Gross Profit': roundTo(item.profit90d, 2).toFixed(2),
      'Revenue Share Pct': roundTo(item.revenueSharePct, 2),
      'Cumulative Share Pct': roundTo(item.cumulativeSharePct, 2),
      'Units On Hand': roundTo(item.unitsOnHand, 0),
      'Stock Value At Cost': roundTo(item.inventoryValue, 2).toFixed(2),
      'Days Cover': item.daysOfCover === null ? 'INF' : roundTo(item.daysOfCover, 1),
      'Diagnostic Flag': item.flag,
    }));

    return {
      riskLevel,
      headline:
        gradeAUrgentCount > 0
          ? `${gradeAUrgentCount} Grade A hero SKU(s) under 14 days cover — ${formatCurrency(gradeCHoardedCapital)} trapped in Grade C`
          : gradeCHoardedCount > 0
            ? `${gradeCHoardedCount} Grade C SKU(s) hoarding ${formatCurrency(gradeCHoardedCapital)} above 120 days cover`
            : `Balanced ABC catalog: ${gradeACount} Grade A SKU(s) driving ${roundTo(gradeASharePct, 1)}% of revenue`,
      summary:
        gradeAUrgentCount > 0 || gradeCHoardedCount > 0
          ? `Sorted ${items.length} SKUs by 90-day revenue (${formatCurrency(totalRevenue90d)} total). ${gradeACount} Grade A SKUs drive ${roundTo(gradeASharePct, 1)}% of sales, yet ${gradeAUrgentCount} face <14-day stockouts while ${gradeCHoardedCount} Grade C SKUs lock up ${formatCurrency(gradeCHoardedCapital)}.`
          : `Sorted ${items.length} SKUs into Pareto tiers: all Grade A winners carry >= 14 days of stock cover and no Grade C SKU hoards > 120 days of capital.`,
      summaryMetrics,
      issues,
      tablePreview,
      downloadableCsv: {
        filename: 'shopify-abc-classification.csv',
        buttonLabel: 'Download ABC Tiered CSV',
        content: stringifyCsv(csvHeaders, csvRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook,
    };
  },
  seo: {
    painPointHeadline: 'Why Treating Every Shopify SKU Equally Starves Your Top 20% Winners',
    painPointParagraphs: [
      'In almost every Shopify catalog, roughly 20% of SKUs (Grade A) generate up to 80% of gross revenue, while the bottom half of variants (Grade C) fight over the last 5%. Yet most purchasing teams count inventory, reorder uniformly, and allocate warehouse budgets as if every SKU mattered equally.',
      'That blind spot creates a painful capital mismatch: buyers over-invest in slow Grade C long-tail colors that sit on shelves for 180+ days, leaving barely enough cash to keep Grade A hero SKUs safely above 14 days of cover. One unexpected promotional surge or supplier delay on a Grade A item wipes out a disproportionate share of monthly cash flow.',
      'Paste your 90-day Shopify sales and on-hand inventory CSV to rank SKUs by cumulative revenue share (Grade A <= 80%, Grade B 80–95%, Grade C > 95%) and surface urgent rebalancing actions immediately.',
    ],
    howToSteps: [
      {
        title: 'Export 90-Day Unit Sales & Current Stock',
        description:
          'Pull SKU, Title, Units Sold over the last 90 days, Unit Price, Unit Cost, and Units On Hand from Shopify Analytics.',
      },
      {
        title: 'Rank Descending & Assign Pareto Tiers',
        description:
          'The analyzer sorts SKUs from highest to lowest 90d revenue, assigning Grade A (<=80%), Grade B (80–95%), and Grade C (>95%).',
      },
      {
        title: 'Resolve <14d Threats & >120d Capital Traps',
        description:
          'Expedite replenishment for Grade A SKUs below 14 days cover and freeze reorders on Grade C items hoarding >120 days stock.',
      },
      {
        title: 'Download the ABC Tiered CSV',
        description:
          'Export the complete Pareto sheet to align cycle-counting frequency, safety-stock buffers, and clearance campaigns.',
      },
    ],
    technicalNotes: [
      'SKUs are sorted descending by 90d Revenue = Units Sold 90d × Unit Price; cumulative revenue % determines Grade A (<=80%, top item always A), Grade B (80%–95%), and Grade C (>95%).',
      'Days Cover = Units On Hand / (Units Sold 90d / 90). Grade A items with <14 days cover trigger Critical warnings.',
      'Grade C items with >120 days cover (or zero 90d sales while holding stock) trigger Working Capital warnings.',
      'Zero data leaves your browser—all sorting and classification run client-side.',
    ],
    faqs: [
      {
        question: 'What if my #1 single SKU accounts for more than 80% of total revenue?',
        answer:
          'The analyzer guarantees that your highest-revenue SKU is always classified as Grade A even if it exceeds 80% cumulative revenue by itself, ensuring your flagship winner is never mislabeled as Grade B.',
      },
      {
        question: 'How often should a Shopify brand run ABC inventory analysis?',
        answer:
          'Monthly or quarterly is ideal, plus right before major seasonal peaks (BFCM or Q2/Q3 drops) so shifting consumer favorites graduate into Grade A safety-stock protection promptly.',
      },
      {
        question: 'Should I delete Grade C SKUs completely?',
        answer:
          'Not always—some Grade C items act as bundle accessories or high-margin add-ons. Just stop buying 6-month batches of them and bundle or liquidate excess units above 120 days cover.',
      },
      {
        question: 'How does StockGuard protect Grade A SKUs differently?',
        answer:
          'While you prioritize Grade A safety stock, StockGuard guards your entire live Shopify catalog with a 20% Zero-Out Circuit Breaker and 1-Click Rollback—and you can validate every CSV sync inside the $0 Sandbox Plan Forever.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: ['r/shopify', 'r/ecommerce', 'Shopify Community Forums', 'Ecommerce Finance Groups'],
    searchTriggers: [
      'abc inventory analysis shopify template',
      'pareto 80 20 inventory classification',
      'how to prioritize inventory budget shopify',
      'grade a b c sku calculator',
    ],
    threadArchetype:
      'Merchant struggling with cash flow while constantly running out of best-sellers and sitting on piles of slow-moving variants.',
    replyTemplate: `Whenever cash feels tight while best-sellers keep stocking out, an ABC Pareto audit usually reveals Grade C tail SKUs sitting at 150+ days of cover while Grade A winners sit under 14 days.

I built a free browser-based ABC analyzer that sorts a 90-day SKU CSV into Grade A (<=80% rev), B (15%), and C (5%) and flags both <14d Grade A stockout risks and >120d Grade C capital traps:
${SITE_URL}/tools/abc-inventory-classification-analyzer/

Also, once you know your Grade A heroes, StockGuard offers a $0 Sandbox Plan forever with a 20% zero-out circuit breaker so a messy vendor spreadsheet can't wipe out your top sellers.`,
  },
};

// ============================================================================
// TOOL 25: GMROI (Gross Margin Return on Inventory Investment) Analyzer
// ============================================================================

const GMROI_SAMPLE_CSV = `SKU,Category,Annual Revenue,Annual COGS,Avg Inventory At Cost
SCALP-BRUSH-SIL,Tools & Brushes,84000,19600,14000
NIGHT-REPAIR-OIL,Skincare,125000,37500,26000
SILK-BONNET-BLK,Sleepwear,52000,20800,15000
TRAVEL-CASE-DELUXE,Accessories,31000,16500,13000
BATH-ROBE-WAFFLE,Apparel,44000,26400,19500`;

const gmroiAnalyzerTool: ToolDefinition = {
  slug: 'gmroi-gross-margin-inventory-return',
  category: 'financial-forecasting',
  shortName: 'GMROI Scorecard',
  title: 'Shopify GMROI (Gross Margin Return on Inventory Investment) Analyzer',
  seoTitle: 'Shopify GMROI Calculator & Inventory Return Scorecard | Free CSV Tool',
  metaDescription:
    'Measure Gross Margin Return on Inventory Investment (GMROI), Gross Margin %, and Inventory Turnover per SKU—classifying Stars (>=3.00), Solid (1.50–2.99), and Cash Traps (<1.50).',
  h1: 'GMROI (Gross Margin Return on Inventory Investment) Analyzer',
  subtitle:
    'Discover how many gross profit dollars each $1 invested in Shopify inventory earns per year—and immediately isolate low-return Cash Trap SKUs.',
  badge: 'Capital Efficiency · Tool 25',
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV',
  inputs: [
    {
      id: 'gmroiCsv',
      label: 'Annual SKU Revenue, COGS & Average Inventory CSV',
      type: 'csv',
      rows: 7,
      placeholder: 'SKU, Category, Annual Revenue, Annual COGS, Avg Inventory At Cost',
      helperText:
        'Columns: SKU, Category, Annual Revenue, Annual COGS, Avg Inventory At Cost.',
    },
  ],
  sampleData: {
    gmroiCsv: GMROI_SAMPLE_CSV,
  },
  run(values) {
    const csvText = readStringParam(values, 'gmroiCsv');

    const stockGuardHook: ToolRunResult['stockGuardHook'] = {
      riskBadge: 'Protect Your High-GMROI Stars',
      headline: 'Keep High-Turn GMROI Star SKUs Continuously In Stock Across Locations',
      body: 'High-GMROI Star SKUs turn fast—so multi-warehouse imbalances or CSV zero-outs crush your return on capital overnight. StockGuard automates Multi-Location Move Restock and 20% Zero-Out protection, starting on a $0 Sandbox Plan Forever.',
      featureHighlight: 'Multi-Location Move Restock · Starter $19 / Growth $39 / Pro $79/mo',
    };

    const parsed = parseCsv(csvText);
    if (parsed.rows.length === 0) {
      return buildEmptyInputResult({
        slug: 'gmroi-gross-margin-inventory-return',
        headline: 'Paste your SKU revenue, COGS & inventory cost CSV to score GMROI',
        expectedColumns: ['SKU', 'Category', 'Annual Revenue', 'Annual COGS', 'Avg Inventory At Cost'],
        exportFilename: 'shopify-gmroi-scorecard.csv',
        exportButtonLabel: 'Download GMROI Scorecard CSV',
        metricLabels: [
          'Portfolio Blended GMROI',
          'Cash Trap SKUs (<$1.50)',
          'Star SKUs (>=$3.00)',
          'Margin % & Turnover',
        ],
        stockGuardHook,
      });
    }

    const hasRevenue = Boolean(findColumn(parsed.headers, ['Annual Revenue', 'Revenue', 'Sales']));
    const hasAvgInv = Boolean(findColumn(parsed.headers, ['Avg Inventory At Cost', 'Avg Inventory', 'Inventory Cost']));
    if (!hasRevenue && !hasAvgInv) {
      return buildMissingColumnsResult({
        expectedColumns: ['SKU', 'Category', 'Annual Revenue', 'Annual COGS', 'Avg Inventory At Cost'],
        detectedHeaders: parsed.headers,
        missingColumns: ['Annual Revenue', 'Avg Inventory At Cost'],
        exportFilename: 'shopify-gmroi-scorecard.csv',
        exportButtonLabel: 'Download GMROI Scorecard CSV',
        metricLabels: [
          'Portfolio Blended GMROI',
          'Cash Trap SKUs (<$1.50)',
          'Star SKUs (>=$3.00)',
          'Margin % & Turnover',
        ],
        stockGuardHook,
      });
    }

    const issues: DiagnosticIssue[] = [];
    type GmroiTier = 'STAR' | 'SOLID' | 'CASH TRAP';

    interface RowOut {
      sku: string;
      category: string;
      annualRevenue: number;
      annualCogs: number;
      avgInventory: number;
      grossMarginDollars: number;
      grossMarginPct: number;
      turnover: number;
      gmroi: number;
      tier: GmroiTier;
    }

    const results: RowOut[] = [];
    let totalRevenue = 0;
    let totalCogs = 0;
    let totalAvgInv = 0;
    let totalGmDollars = 0;
    let starCount = 0;
    let solidCount = 0;
    let cashTrapCount = 0;
    let cashTrapInventory = 0;

    parsed.rows.forEach((row, idx) => {
      const sku = getCell(row, parsed.headers, ['SKU', 'Variant SKU', 'Product SKU', 'Item']) || `ROW-${idx + 1}`;
      const category = getCell(row, parsed.headers, ['Category', 'Collection', 'Product Type']) || 'General';
      const annualRevenue = parseCellNumber(
        row,
        parsed.headers,
        ['Annual Revenue', 'Revenue', 'Annual Sales', 'Sales'],
        sku,
        'Annual Revenue',
        issues,
      );
      const annualCogs = parseCellNumber(
        row,
        parsed.headers,
        ['Annual COGS', 'COGS', 'Cost Of Goods'],
        sku,
        'Annual COGS',
        issues,
      );
      const avgInventory = parseCellNumber(
        row,
        parsed.headers,
        ['Avg Inventory At Cost', 'Avg Inventory Cost', 'Avg Inventory', 'Inventory At Cost'],
        sku,
        'Avg Inventory At Cost',
        issues,
      );

      const grossMarginDollars = annualRevenue - annualCogs;
      const grossMarginPct = annualRevenue > 0 ? (grossMarginDollars / annualRevenue) * 100 : 0;
      const turnover = avgInventory > 0 ? annualCogs / avgInventory : 0;
      const gmroi = avgInventory > 0 ? grossMarginDollars / avgInventory : 0;

      if (avgInventory === 0 && (annualRevenue > 0 || annualCogs > 0)) {
        issues.push({
          severity: 'warning',
          itemKey: sku,
          scope: 'Inventory Valuation',
          issue: 'Avg Inventory At Cost is $0 while annual sales/COGS are positive',
          impact: 'GMROI cannot be computed without average inventory cost denominator.',
          fixApplied: 'Set GMROI & Turnover to 0.00; populate average inventory cost.',
        });
      }

      let tier: GmroiTier;
      if (gmroi >= 3.0) {
        tier = 'STAR';
        starCount++;
      } else if (gmroi >= 1.5) {
        tier = 'SOLID';
        solidCount++;
      } else {
        tier = 'CASH TRAP';
        cashTrapCount++;
        cashTrapInventory += avgInventory;
        issues.push({
          severity: gmroi < 1.0 || grossMarginDollars < 0 ? 'critical' : 'warning',
          itemKey: sku,
          scope: `${category} · GMROI $${gmroi.toFixed(2)}`,
          issue:
            grossMarginDollars < 0
              ? `Negative gross margin (${formatCurrency(grossMarginDollars)}) losing money on every unit`
              : `Cash Trap SKU returning only $${gmroi.toFixed(2)} gross profit per $1 invested (${roundTo(grossMarginPct, 1)}% GM × ${roundTo(turnover, 2)}x turn)`,
          impact: `${formatCurrency(avgInventory)} average inventory locked in underperforming capital.`,
          fixApplied: 'Raise price, negotiate lower unit COGS, or shrink order batch sizes to boost turnover.',
        });
      }

      totalRevenue += annualRevenue;
      totalCogs += annualCogs;
      totalAvgInv += avgInventory;
      totalGmDollars += grossMarginDollars;

      results.push({
        sku,
        category,
        annualRevenue,
        annualCogs,
        avgInventory,
        grossMarginDollars,
        grossMarginPct,
        turnover,
        gmroi,
        tier,
      });
    });

    const blendedGmroi = totalAvgInv > 0 ? totalGmDollars / totalAvgInv : 0;
    const blendedTurnover = totalAvgInv > 0 ? totalCogs / totalAvgInv : 0;
    const blendedGmPct = totalRevenue > 0 ? (totalGmDollars / totalRevenue) * 100 : 0;

    const riskLevel: ToolRunResult['riskLevel'] =
      issues.some((i) => i.severity === 'critical') || (totalAvgInv > 0 && blendedGmroi < 1.5)
        ? 'critical'
        : cashTrapCount > 0 || issues.length > 0
          ? 'warning'
          : 'healthy';

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'Portfolio Blended GMROI',
        value: `$${blendedGmroi.toFixed(2)}`,
        subtext: `$${blendedGmroi.toFixed(2)} gross profit per $1 stock invested`,
        tone: blendedGmroi >= 3.0 ? 'success' : blendedGmroi >= 1.5 ? 'neutral' : 'danger',
      },
      {
        label: 'Cash Trap SKUs (<$1.50)',
        value: `${cashTrapCount} / ${results.length}`,
        subtext: `${formatCurrency(cashTrapInventory)} average stock tied up`,
        tone: cashTrapCount > 0 ? 'danger' : 'success',
      },
      {
        label: 'Star SKUs (>=$3.00)',
        value: `${starCount} / ${results.length}`,
        subtext: `${solidCount} Solid ($1.50–$2.99) performers`,
        tone: starCount > 0 ? 'success' : 'neutral',
      },
      {
        label: 'Margin % & Turnover',
        value: `${roundTo(blendedGmPct, 1)}% · ${roundTo(blendedTurnover, 2)}x`,
        subtext: `${formatCurrency(totalGmDollars)} total annual gross margin`,
        tone: 'neutral',
      },
    ];

    const tablePreview: TablePreview = {
      title: 'GMROI Capital Efficiency Scorecard',
      headers: [
        'SKU',
        'Category',
        'Gross Margin $',
        'Gross Margin %',
        'Inv Turnover',
        'GMROI',
        'Tier',
      ],
      rows: results.map((r) => [
        r.sku,
        r.category,
        formatCurrency(r.grossMarginDollars),
        `${roundTo(r.grossMarginPct, 1)}%`,
        `${roundTo(r.turnover, 2)}x`,
        `$${r.gmroi.toFixed(2)}`,
        r.tier,
      ]),
    };

    const csvHeaders = [
      'SKU',
      'Category',
      'Annual Revenue',
      'Annual COGS',
      'Avg Inventory At Cost',
      'Gross Margin Dollars',
      'Gross Margin Pct',
      'Inventory Turnover',
      'GMROI',
      'Classification',
    ];
    const csvRows = results.map((r) => ({
      SKU: r.sku,
      Category: r.category,
      'Annual Revenue': roundTo(r.annualRevenue, 2).toFixed(2),
      'Annual COGS': roundTo(r.annualCogs, 2).toFixed(2),
      'Avg Inventory At Cost': roundTo(r.avgInventory, 2).toFixed(2),
      'Gross Margin Dollars': roundTo(r.grossMarginDollars, 2).toFixed(2),
      'Gross Margin Pct': roundTo(r.grossMarginPct, 2),
      'Inventory Turnover': roundTo(r.turnover, 2),
      GMROI: roundTo(r.gmroi, 2).toFixed(2),
      Classification: r.tier,
    }));

    return {
      riskLevel,
      headline:
        cashTrapCount > 0
          ? `Blended GMROI $${blendedGmroi.toFixed(2)} — ${cashTrapCount} Cash Trap SKU(s) tying up ${formatCurrency(cashTrapInventory)}`
          : `Strong capital efficiency: $${blendedGmroi.toFixed(2)} blended GMROI across ${results.length} SKUs`,
      summary:
        cashTrapCount > 0
          ? `Your catalog earns $${blendedGmroi.toFixed(2)} gross profit per $1 of average stock (${roundTo(blendedGmPct, 1)}% margin turning ${roundTo(blendedTurnover, 2)}x/yr), while ${cashTrapCount} Cash Trap SKU(s) score under $1.50 and drain working capital.`
          : `All ${results.length} analyzed SKUs achieve Solid ($1.50–$2.99) or Star (>=$3.00) GMROI performance, returning $${blendedGmroi.toFixed(2)} per $1 of average inventory.`,
      summaryMetrics,
      issues,
      tablePreview,
      downloadableCsv: {
        filename: 'shopify-gmroi-scorecard.csv',
        buttonLabel: 'Download GMROI Scorecard CSV',
        content: stringifyCsv(csvHeaders, csvRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook,
    };
  },
  seo: {
    painPointHeadline: 'Why High Gross Margin Alone Can Still Leave Your Bank Account Empty',
    painPointParagraphs: [
      'A 65% gross margin product looks phenomenal on a Shopify P&L—until you realize you had to buy $25,000 worth of inventory upfront and it only turns 1.2 times per year. Meanwhile, a 45% margin accessory turning 8 times a year compounds cash nearly three times faster.',
      'GMROI (Gross Margin Return on Inventory Investment) unites both sides of retail math into one ruthless ratio: how many dollars of annual gross profit you earn for every $1 sitting on your warehouse shelf. Benchmarks above $3.00 are true Stars worth scaling; anything below $1.50 rarely covers ad spend, 3PL storage, and returns—making it a Cash Trap.',
      'Paste your trailing 12-month SKU revenue, COGS, and average inventory cost to score every product into STAR, SOLID, or CASH TRAP and export your capital allocation scorecard.',
    ],
    howToSteps: [
      {
        title: 'Export Annual Revenue, COGS & Avg Inventory',
        description:
          'Collect trailing 12-month Revenue, COGS, and Average Inventory Valuation at Cost per SKU (or start with our sample CSV).',
      },
      {
        title: 'Inspect Gross Margin % vs Inventory Turnover',
        description:
          'See whether a low GMROI comes from weak product markup or sluggish turns caused by oversized supplier MOQs.',
      },
      {
        title: 'Reallocate Budget From Cash Traps to Stars',
        description:
          'Trim order quantities or raise prices on <$1.50 Cash Trap SKUs and shift capital toward >=$3.00 Star winners.',
      },
      {
        title: 'Download the GMROI Scorecard CSV',
        description:
          'Export the full SKU-level return report for seasonal open-to-buy planning and supplier negotiations.',
      },
    ],
    technicalNotes: [
      'Gross Margin $ = Annual Revenue − Annual COGS; Gross Margin % = (Gross Margin $ / Annual Revenue) × 100.',
      'Inventory Turnover = Annual COGS / Avg Inventory At Cost.',
      'GMROI = Gross Margin $ / Avg Inventory At Cost (equivalently Gross Margin Ratio × Inventory Turnover × (Price / Cost)).',
      'Classification: STAR (>= 3.00), SOLID (1.50–2.99), CASH TRAP (< 1.50).',
    ],
    faqs: [
      {
        question: 'What is a good GMROI target for Shopify DTC brands?',
        answer:
          'Healthy DTC brands typically target a blended GMROI of $2.50 to $3.50+. Anything below $1.50 usually struggles to stay profitable once paid acquisition, shipping subsidies, and 3PL fees are deducted.',
      },
      {
        question: 'How do I calculate Average Inventory At Cost for a SKU?',
        answer:
          'Add your beginning and ending inventory cost across the year (or average your 12 month-end inventory values at cost) and divide by the number of periods.',
      },
      {
        question: 'How can I fix a Cash Trap SKU without discontinuing it?',
        answer:
          'You have two levers: raise Gross Margin (price increases, cheaper supplier terms, shipping thresholds) or raise Turnover (smaller EOQ batches, faster bundle clearance, cutting excess buffer stock).',
      },
      {
        question: 'Does StockGuard integrate with GMROI workflows?',
        answer:
          'Yes—once your GMROI scorecard shows which Stars deserve priority, StockGuard protects their live stock across warehouses with Multi-Location Move Restock and a 20% Zero-Out Circuit Breaker ($0 Sandbox Plan Forever).',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: ['r/shopify', 'r/ecommerce', 'DTC Finance & CFO Slack', 'Shopify Community Forums'],
    searchTriggers: [
      'gmroi formula ecommerce inventory',
      'how to measure inventory efficiency shopify',
      'high margin product still losing cash flow',
      'gross margin return on inventory calculator',
    ],
    threadArchetype:
      'Merchant trying to figure out which product lines deserve limited Q4 PO capital when margins and turn rates differ wildly.',
    replyTemplate: `When PO capital is limited, GMROI (Annual Gross Margin $ / Avg Inventory At Cost) beats looking at Gross Margin % alone—because it captures both markup AND how fast inventory turns into cash. Typically >= $3.00 is a Star and < $1.50 is a Cash Trap.

I put together a free client-side GMROI scorecard CSV tool that computes Gross Margin %, Inventory Turnover, and Star/Solid/Cash Trap tiers per SKU:
${SITE_URL}/tools/gmroi-gross-margin-inventory-return/

And once you allocate capital to your Star SKUs, StockGuard's $0 Sandbox lets you test zero-out CSV protection and multi-location restock rules safely.`,
  },
};

// ============================================================================
// TOOL 26: Days Sales of Inventory (DSI) & Stockout Countdown Tool
// ============================================================================

const DSI_SAMPLE_CSV = `SKU,Units On Hand,Unit Cost,Last 30d COGS,Last 30d Units Sold,Lead Time Days
COLLAGEN-TUB-300G,120,14.00,5040.00,360,21
ELECTROLYTE-30PK,190,9.50,2850.00,300,14
PROTEIN-BAR-CHOC,450,1.80,540.00,300,14
GREENS-POWDER-CAN,680,16.00,800.00,50,15
OMEGA3-SOFTGELS,220,11.00,110.00,10,14
REUSABLE-SHAKER,350,3.20,0.00,0,10`;

const dsiCalculatorTool: ToolDefinition = {
  slug: 'days-sales-of-inventory-dsi-calculator',
  category: 'financial-forecasting',
  shortName: 'DSI & Countdown Tool',
  title: 'Shopify Days Sales of Inventory (DSI) & Stockout Countdown Calculator',
  seoTitle: 'Shopify Days Sales of Inventory (DSI) & Lead-Time Buffer Calculator',
  metaDescription:
    'Compute financial DSI, Unit Days of Supply, and Lead-Time Stockout Buffer Margin per Shopify SKU—classifying STOCKOUT RISK, OPTIMAL, and OVERSTOCK.',
  h1: 'Days Sales of Inventory (DSI) & Stockout Countdown Calculator',
  subtitle:
    'Bridge accounting DSI with warehouse unit countdowns—instantly spotting SKUs about to breach supplier lead time alongside bloated 90+ day overstock.',
  badge: 'Runway & Liquidity · Tool 26',
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV',
  inputs: [
    {
      id: 'dsiCsv',
      label: '30-Day COGS, Unit Sales & Lead Time CSV',
      type: 'csv',
      rows: 7,
      placeholder:
        'SKU, Units On Hand, Unit Cost, Last 30d COGS, Last 30d Units Sold, Lead Time Days',
      helperText:
        'Columns: SKU, Units On Hand, Unit Cost, Last 30d COGS, Last 30d Units Sold, Lead Time Days.',
    },
  ],
  sampleData: {
    dsiCsv: DSI_SAMPLE_CSV,
  },
  run(values) {
    const csvText = readStringParam(values, 'dsiCsv');

    const stockGuardHook: ToolRunResult['stockGuardHook'] = {
      riskBadge: 'Multi-Location Runway Sync',
      headline: 'Keep Real-Time Stock Runways Accurate Across Every Shopify Location',
      body: 'Your DSI countdown collapses the moment one warehouse runs dry or a supplier CSV overwrites live counts. StockGuard enforces a 20% Zero-Out Circuit Breaker, Multi-Location Move Restock, and 1-Click Rollback—start free in the $0 Sandbox Plan Forever.',
      featureHighlight: '20% Zero-Out Circuit Breaker · Multi-Location Move Restock · $0 Sandbox Plan Forever',
    };

    const parsed = parseCsv(csvText);
    if (parsed.rows.length === 0) {
      return buildEmptyInputResult({
        slug: 'days-sales-of-inventory-dsi-calculator',
        headline: 'Paste your 30-day COGS & unit velocity CSV to compute DSI and stockout countdowns',
        expectedColumns: [
          'SKU',
          'Units On Hand',
          'Unit Cost',
          'Last 30d COGS',
          'Last 30d Units Sold',
          'Lead Time Days',
        ],
        exportFilename: 'shopify-dsi-countdown.csv',
        exportButtonLabel: 'Download DSI Countdown CSV',
        metricLabels: [
          'Portfolio Financial DSI',
          'Stockout Risk SKUs',
          'Overstock SKUs (>90d)',
          'Optimal Balance SKUs',
        ],
        stockGuardHook,
      });
    }

    const hasOnHand = Boolean(
      findColumn(parsed.headers, ['Units On Hand', 'On Hand', 'Available', 'Variant Inventory Qty']),
    );
    const has30dCogs = Boolean(findColumn(parsed.headers, ['Last 30d COGS', '30d COGS', 'COGS']));
    const has30dUnits = Boolean(findColumn(parsed.headers, ['Last 30d Units Sold', '30d Units Sold', 'Units Sold']));
    if (!hasOnHand && !has30dCogs && !has30dUnits) {
      return buildMissingColumnsResult({
        expectedColumns: [
          'SKU',
          'Units On Hand',
          'Unit Cost',
          'Last 30d COGS',
          'Last 30d Units Sold',
          'Lead Time Days',
        ],
        detectedHeaders: parsed.headers,
        missingColumns: ['Units On Hand', 'Last 30d COGS', 'Last 30d Units Sold'],
        exportFilename: 'shopify-dsi-countdown.csv',
        exportButtonLabel: 'Download DSI Countdown CSV',
        metricLabels: [
          'Portfolio Financial DSI',
          'Stockout Risk SKUs',
          'Overstock SKUs (>90d)',
          'Optimal Balance SKUs',
        ],
        stockGuardHook,
      });
    }

    const issues: DiagnosticIssue[] = [];
    type DsiFlag = 'STOCKOUT RISK' | 'OPTIMAL' | 'OVERSTOCK';

    interface RowOut {
      sku: string;
      unitsOnHand: number;
      unitCost: number;
      last30dCogs: number;
      last30dUnits: number;
      leadTimeDays: number;
      inventoryValue: number;
      dsi: number | null;
      unitDaysSupply: number | null;
      bufferMargin: number | null;
      flag: DsiFlag;
    }

    const results: RowOut[] = [];
    let totalInventoryValue = 0;
    let total30dCogs = 0;
    let stockoutRiskCount = 0;
    let negativeBufferCount = 0;
    let overstockCount = 0;
    let overstockValue = 0;
    let optimalCount = 0;

    parsed.rows.forEach((row, idx) => {
      const sku = getCell(row, parsed.headers, ['SKU', 'Variant SKU', 'Product SKU', 'Item']) || `ROW-${idx + 1}`;
      const unitsOnHand = parseCellNumber(
        row,
        parsed.headers,
        ['Units On Hand', 'On Hand', 'Available', 'Variant Inventory Qty', 'Units'],
        sku,
        'Units On Hand',
        issues,
      );
      const unitCost = parseCellNumber(
        row,
        parsed.headers,
        ['Unit Cost', 'Cost Per Item', 'Cost Per Unit', 'Cost'],
        sku,
        'Unit Cost',
        issues,
      );
      const last30dCogs = parseCellNumber(
        row,
        parsed.headers,
        ['Last 30d COGS', '30d COGS', 'COGS 30d'],
        sku,
        'Last 30d COGS',
        issues,
      );
      const last30dUnits = parseCellNumber(
        row,
        parsed.headers,
        ['Last 30d Units Sold', '30d Units Sold', 'Units Sold 30d'],
        sku,
        'Last 30d Units Sold',
        issues,
      );
      const leadTimeDays = parseCellNumber(
        row,
        parsed.headers,
        ['Lead Time Days', 'Supplier Lead Time', 'Lead Time'],
        sku,
        'Lead Time Days',
        issues,
      );

      const inventoryValue = unitsOnHand * unitCost;
      const dsi =
        last30dCogs > 0 ? (inventoryValue / last30dCogs) * 30 : inventoryValue > 0 ? null : 0;
      const dailyUnits = last30dUnits / 30;
      const unitDaysSupply =
        dailyUnits > 0 ? unitsOnHand / dailyUnits : unitsOnHand > 0 ? null : 0;
      const bufferMargin = unitDaysSupply !== null ? unitDaysSupply - leadTimeDays : null;

      let flag: DsiFlag = 'OPTIMAL';
      if (unitDaysSupply !== null && bufferMargin !== null && bufferMargin <= 7) {
        flag = 'STOCKOUT RISK';
        stockoutRiskCount++;
        if (bufferMargin <= 0) negativeBufferCount++;
        issues.push({
          severity: bufferMargin <= 0 ? 'critical' : 'warning',
          itemKey: sku,
          scope: `${roundTo(unitDaysSupply, 1)}d Supply vs ${leadTimeDays}d Lead Time`,
          issue:
            bufferMargin <= 0
              ? `Negative buffer (${roundTo(bufferMargin, 1)}d): unit supply (${roundTo(unitDaysSupply, 1)}d) is already shorter than ${leadTimeDays}d supplier lead time`
              : `Tight stockout buffer of only ${roundTo(bufferMargin, 1)}d above ${leadTimeDays}d supplier lead time`,
          impact: 'Ordering today leaves zero or insufficient margin before shelves empty.',
          fixApplied: 'Expedite PO immediately or split air-freight bridge batch.',
        });
      } else if (
        unitDaysSupply === null ||
        ((unitDaysSupply > 90 || (dsi !== null && dsi > 90)) &&
          (bufferMargin === null || bufferMargin > 30))
      ) {
        flag = 'OVERSTOCK';
        overstockCount++;
        overstockValue += inventoryValue;
        const supplyDisplay =
          unitDaysSupply === null ? 'No 30d sales' : `${roundTo(unitDaysSupply, 1)}d supply`;
        issues.push({
          severity: unitDaysSupply === null ? 'critical' : 'warning',
          itemKey: sku,
          scope: `${supplyDisplay} · ${formatCurrency(inventoryValue)}`,
          issue:
            unitDaysSupply === null
              ? `Zero 30-day unit velocity while holding ${formatNumber(unitsOnHand, 0)} units (${formatCurrency(inventoryValue)})`
              : `Excess stock runway (${roundTo(unitDaysSupply, 1)}d unit supply / ${dsi === null ? 'N/A' : roundTo(dsi, 1)}d DSI) exceeds 90-day benchmark`,
          impact: `${formatCurrency(inventoryValue)} tied up far past ${leadTimeDays}d lead time.`,
          fixApplied: 'Freeze future POs and run promotions or bundles to normalize DSI under 60 days.',
        });
      } else {
        optimalCount++;
      }

      totalInventoryValue += inventoryValue;
      total30dCogs += last30dCogs;

      results.push({
        sku,
        unitsOnHand,
        unitCost,
        last30dCogs,
        last30dUnits,
        leadTimeDays,
        inventoryValue,
        dsi,
        unitDaysSupply,
        bufferMargin,
        flag,
      });
    });

    const portfolioDsi = total30dCogs > 0 ? (totalInventoryValue / total30dCogs) * 30 : 0;
    const riskLevel: ToolRunResult['riskLevel'] =
      negativeBufferCount > 0 || issues.some((i) => i.severity === 'critical')
        ? 'critical'
        : stockoutRiskCount > 0 || overstockCount > 0 || issues.length > 0
          ? 'warning'
          : 'healthy';

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'Portfolio Financial DSI',
        value: total30dCogs > 0 ? `${roundTo(portfolioDsi, 1)}d` : 'N/A',
        subtext: `${formatCurrency(totalInventoryValue)} stock vs ${formatCurrency(total30dCogs)} 30d COGS`,
        tone:
          total30dCogs === 0
            ? 'warning'
            : portfolioDsi > 90
              ? 'warning'
              : portfolioDsi < 15
                ? 'danger'
                : 'success',
      },
      {
        label: 'Stockout Risk SKUs',
        value: `${stockoutRiskCount} / ${results.length}`,
        subtext:
          negativeBufferCount > 0
            ? `${negativeBufferCount} already inside supplier lead time`
            : 'Buffer margin <= 7 days',
        tone: stockoutRiskCount > 0 ? 'danger' : 'success',
      },
      {
        label: 'Overstock SKUs (>90d)',
        value: `${overstockCount} / ${results.length}`,
        subtext: `${formatCurrency(overstockValue)} held in slow excess stock`,
        tone: overstockCount > 0 ? 'warning' : 'success',
      },
      {
        label: 'Optimal Balance SKUs',
        value: `${optimalCount} / ${results.length}`,
        subtext: 'Clean lead-time buffer without excess cash bloat',
        tone: optimalCount === results.length ? 'success' : 'neutral',
      },
    ];

    const tablePreview: TablePreview = {
      title: 'DSI & Lead-Time Stockout Countdown',
      headers: [
        'SKU',
        'Stock Value',
        'Financial DSI',
        'Unit Days Supply',
        'Lead Time',
        'Buffer Margin',
        'Flag',
      ],
      rows: results.map((r) => [
        r.sku,
        formatCurrency(r.inventoryValue),
        r.dsi === null ? 'No 30d COGS' : `${roundTo(r.dsi, 1)}d`,
        r.unitDaysSupply === null ? 'No 30d Sales' : `${roundTo(r.unitDaysSupply, 1)}d`,
        `${roundTo(r.leadTimeDays, 0)}d`,
        r.bufferMargin === null ? 'No Sales' : `${roundTo(r.bufferMargin, 1)}d`,
        r.flag,
      ]),
    };

    const csvHeaders = [
      'SKU',
      'Units On Hand',
      'Unit Cost',
      'Inventory Value',
      'Last 30d COGS',
      'Last 30d Units Sold',
      'Lead Time Days',
      'Financial DSI Days',
      'Unit Days of Supply',
      'Stockout Buffer Margin Days',
      'Flag',
    ];
    const csvRows = results.map((r) => ({
      SKU: r.sku,
      'Units On Hand': roundTo(r.unitsOnHand, 0),
      'Unit Cost': roundTo(r.unitCost, 2).toFixed(2),
      'Inventory Value': roundTo(r.inventoryValue, 2).toFixed(2),
      'Last 30d COGS': roundTo(r.last30dCogs, 2).toFixed(2),
      'Last 30d Units Sold': roundTo(r.last30dUnits, 0),
      'Lead Time Days': roundTo(r.leadTimeDays, 1),
      'Financial DSI Days': r.dsi === null ? 'INF' : roundTo(r.dsi, 1),
      'Unit Days of Supply': r.unitDaysSupply === null ? 'INF' : roundTo(r.unitDaysSupply, 1),
      'Stockout Buffer Margin Days': r.bufferMargin === null ? 'INF' : roundTo(r.bufferMargin, 1),
      Flag: r.flag,
    }));

    return {
      riskLevel,
      headline:
        stockoutRiskCount > 0 || overstockCount > 0
          ? `Portfolio DSI ${roundTo(portfolioDsi, 1)}d — ${stockoutRiskCount} Stockout Risk & ${overstockCount} Overstock SKU(s)`
          : `Healthy ${roundTo(portfolioDsi, 1)}-day DSI across all ${results.length} analyzed SKUs`,
      summary:
        stockoutRiskCount > 0 || overstockCount > 0
          ? `Portfolio Financial DSI averages ${roundTo(portfolioDsi, 1)} days (${formatCurrency(totalInventoryValue)} stock on hand). ${stockoutRiskCount} SKU(s) carry <=7 days of lead-time buffer (${negativeBufferCount} already inside lead time), while ${overstockCount} hold ${formatCurrency(overstockValue)} in >90-day overstock.`
          : `All ${results.length} SKUs maintain healthy runway buffers well above supplier lead times without bloating past 90 days of supply.`,
      summaryMetrics,
      issues,
      tablePreview,
      downloadableCsv: {
        filename: 'shopify-dsi-countdown.csv',
        buttonLabel: 'Download DSI Countdown CSV',
        content: stringifyCsv(csvHeaders, csvRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook,
    };
  },
  seo: {
    painPointHeadline: 'Why Portfolio-Wide DSI Hides Simultaneous Stockouts and Overstock',
    painPointParagraphs: [
      'Accountants love looking at storewide Days Sales of Inventory (DSI)—for example, "we hold 45 days of inventory, so we look balanced." Unfortunately, storewide averages lie: a 45-day blended DSI often means half your fast movers have 9 days left before going out of stock while your slow movers sit on 160 days of dead weight.',
      'Even single-SKU DSI needs a reality check against supplier lead times. Thirty days of supply sounds safe until you remember your factory requires 35 days for production and ocean transit—putting your Stockout Buffer Margin at -5 days and guaranteeing an out-of-stock gap.',
      'This calculator computes both Financial DSI and Unit Days of Supply per SKU, subtracts supplier Lead Time Days to reveal your true Buffer Margin, and flags every variant as STOCKOUT RISK, OPTIMAL, or OVERSTOCK.',
    ],
    howToSteps: [
      {
        title: 'Gather 30-Day COGS, Units Sold & On-Hand Counts',
        description:
          'Paste SKU on-hand quantities, unit cost, trailing 30-day COGS, trailing 30-day units sold, and supplier lead time days.',
      },
      {
        title: 'Compare Financial DSI vs Unit Runway',
        description:
          'Verify whether valuation-weighted DSI matches physical unit days of supply across cost changes.',
      },
      {
        title: 'Check Stockout Buffer Margin',
        description:
          'Inspect Unit Days of Supply minus Lead Time Days—any SKU <= 7 days (especially <= 0) requires urgent replenishment.',
      },
      {
        title: 'Export the DSI Countdown CSV',
        description:
          'Download the full SKU countdown sheet to coordinate buyers, 3PL replenishment, and cash-flow planning.',
      },
    ],
    technicalNotes: [
      'Financial DSI = ((Units On Hand × Unit Cost) / Last 30d COGS) × 30.',
      'Unit Days of Supply = Units On Hand / (Last 30d Units Sold / 30).',
      'Stockout Buffer Margin = Unit Days of Supply − Lead Time Days.',
      'Classification: STOCKOUT RISK when Buffer Margin <= 7 days; OVERSTOCK when Unit Supply or DSI > 90 days (and Buffer Margin > 30 days) or zero 30d sales with stock on hand; otherwise OPTIMAL.',
    ],
    faqs: [
      {
        question: 'Why compute both Financial DSI and Unit Days of Supply?',
        answer:
          'If your supplier unit cost recently increased or decreased, Last 30d COGS may reflect older landed costs than current stock. Checking both catches valuation distortions while giving warehouse teams exact physical unit days left.',
      },
      {
        question: 'What does a negative Stockout Buffer Margin mean?',
        answer:
          'A negative buffer (e.g. -5 days) means your current inventory will sell out 5 days BEFORE a purchase order placed today could possibly arrive. You either need air-freight expediting or must prepare for a short out-of-stock window.',
      },
      {
        question: 'What is a healthy DSI target for Shopify brands?',
        answer:
          'Most fast-moving DTC brands aim for 30 to 60 days of inventory depending on supplier lead times, balancing working-capital liquidity against stockout buffers.',
      },
      {
        question: 'How does StockGuard keep DSI & stock countdowns reliable?',
        answer:
          'StockGuard prevents sudden CSV zero-outs with its 20% Zero-Out Circuit Breaker and keeps multi-warehouse counts accurate with Multi-Location Move Restock—start free on the $0 Sandbox Plan Forever.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: ['r/shopify', 'r/ecommerce', 'Shopify Community Forums', 'Inventory & Accounting Groups'],
    searchTriggers: [
      'days sales of inventory calculator shopify',
      'dsi vs days of supply formula',
      'how many days of inventory buffer lead time',
      'shopify stockout countdown spreadsheet',
    ],
    threadArchetype:
      'Merchant checking storewide DSI for cash flow planning but unsure which individual SKUs are about to run out inside lead time.',
    replyTemplate: `Blended storewide DSI can look super healthy (~45 days) while masking both -5 day lead-time stockout risks on fast movers and 150+ day overstock on slow SKUs. The cleanest check is computing SKU-level Financial DSI alongside (Unit Days Supply - Supplier Lead Time Days).

I made a free browser-only calculator that scores every SKU into STOCKOUT RISK, OPTIMAL, or OVERSTOCK from a 30-day CSV:
${SITE_URL}/tools/days-sales-of-inventory-dsi-calculator/

And if you manage multiple fulfillment locations, StockGuard's $0 Sandbox Plan forever lets you test Multi-Location Move Restock and CSV zero-out protection before syncing live stock.`,
  },
};

export const financialForecastingTools: ToolDefinition[] = [
  stockoutLostRevenueTool,
  oversellingCostTool,
  ropCalculatorTool,
  eoqCalculatorTool,
  deadStockCalculatorTool,
  abcAnalyzerTool,
  gmroiAnalyzerTool,
  dsiCalculatorTool,
];
