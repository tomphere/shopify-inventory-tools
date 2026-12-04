import {
  findColumn,
  formatCurrency,
  formatNumber,
  parseCsv,
  parseNumberSafe,
  stringifyCsv,
} from '@/lib/csv';
import { SITE_URL } from '@/lib/constants';
import type {
  DiagnosticIssue,
  DownloadableFile,
  SummaryMetric,
  ToolDefinition,
  ToolRunResult,
} from '@/lib/types';

// ---------------------------------------------------------------------------
// Shared Deterministic Helpers
// ---------------------------------------------------------------------------

function numInput(
  val: string | number | undefined,
  fallback: number,
  min = -Infinity,
  max = Infinity,
): number {
  if (val === undefined || val === null || val === '') return fallback;
  const parsed = typeof val === 'number' ? val : Number(String(val).trim());
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function strInput(val: string | number | undefined, fallback = ''): string {
  if (val === undefined || val === null) return fallback;
  return String(val);
}

function resolveRiskLevel(issues: DiagnosticIssue[]): 'critical' | 'warning' | 'healthy' {
  if (issues.some((i) => i.severity === 'critical')) return 'critical';
  if (issues.some((i) => i.severity === 'warning')) return 'warning';
  return 'healthy';
}

function makeCsvFile(
  filename: string,
  buttonLabel: string,
  headers: string[],
  rows: Record<string, string | number | undefined | null>[],
): DownloadableFile {
  return {
    filename,
    buttonLabel,
    content: stringifyCsv(headers, rows),
    mimeType: 'text/csv;charset=utf-8',
  };
}

function emptyCsvResult(params: {
  headline: string;
  summary: string;
  metricLabels: [string, string, string, string];
  itemKey: string;
  issueMessage: string;
  fixApplied: string;
  filename: string;
  buttonLabel: string;
  templateHeaders: string[];
  stockGuardHook: ToolRunResult['stockGuardHook'];
}): ToolRunResult {
  const metrics: SummaryMetric[] = params.metricLabels.map((label, idx) => ({
    label,
    value: idx === 0 ? '0' : '—',
    subtext: idx === 0 ? 'No data rows parsed' : 'Paste CSV or load sample data',
    tone: 'neutral',
  }));
  return {
    riskLevel: 'warning',
    headline: params.headline,
    summary: params.summary,
    summaryMetrics: metrics,
    issues: [
      {
        severity: 'warning',
        itemKey: params.itemKey,
        issue: params.issueMessage,
        impact: 'Unable to calculate SKU-level inventory adjustments without valid input rows.',
        fixApplied: params.fixApplied,
      },
    ],
    tablePreview: {
      title: 'Expected CSV Columns',
      headers: params.templateHeaders,
      rows: [],
    },
    downloadableCsv: makeCsvFile(params.filename, params.buttonLabel, params.templateHeaders, []),
    stockGuardHook: params.stockGuardHook,
  };
}

/**
 * Largest-remainder (Hamilton) integer apportionment.
 * Guarantees sum(result) === totalUnits exactly whenever n > 0 and totalUnits >= 0.
 */
function allocateLargestRemainder(totalUnits: number, weights: number[]): number[] {
  const n = weights.length;
  const safeTotal = Math.max(0, Math.round(totalUnits));
  if (n === 0 || safeTotal === 0) return new Array(n).fill(0);

  const nonNeg = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const weightSum = nonNeg.reduce((acc, w) => acc + w, 0);
  const effective = weightSum > 0 ? nonNeg : new Array(n).fill(1);
  const effectiveSum = effective.reduce((acc, w) => acc + w, 0);

  const exact = effective.map((w) => (safeTotal * w) / effectiveSum);
  const floors = exact.map((v) => Math.floor(v));
  const remainder = safeTotal - floors.reduce((acc, v) => acc + v, 0);

  const ranked = exact.map((v, idx) => ({
    idx,
    frac: v - floors[idx],
    weight: effective[idx],
  }));
  ranked.sort((a, b) => b.frac - a.frac || b.weight - a.weight || a.idx - b.idx);

  for (let i = 0; i < remainder; i++) {
    floors[ranked[i % n].idx] += 1;
  }
  return floors;
}

/**
 * Poisson upper-tail probability P(X > k) for X ~ Poisson(lambda).
 * Uses exact summation for moderate k and normal approximation with continuity correction for large k.
 */
function poissonExceedanceProb(lambda: number, kFloor: number): number {
  if (lambda <= 0) return 0;
  const k = Math.floor(kFloor);
  if (k < 0) return 1;

  if (k > 120 || lambda > 120) {
    const z = (k + 0.5 - lambda) / Math.sqrt(lambda);
    // Abramowitz & Stegun erfc approximation for standard normal tail
    const absZ = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * absZ);
    const poly =
      t *
      (0.254829592 +
        t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    const erfcVal = poly * Math.exp(-absZ * absZ);
    const cdf = z >= 0 ? 1 - 0.5 * erfcVal : 0.5 * erfcVal;
    return Math.min(1, Math.max(0, 1 - cdf));
  }

  let term = Math.exp(-lambda);
  let cdf = term;
  for (let i = 1; i <= k; i++) {
    term = (term * lambda) / i;
    cdf += term;
  }
  return Math.min(1, Math.max(0, 1 - cdf));
}

function parseUtcIsoDate(raw: string): Date | null {
  const match = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return d;
}

function formatUtcIsoDate(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const MONTH_ABBR = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

function formatCustomerDate(d: Date): string {
  return `${MONTH_ABBR[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

// ---------------------------------------------------------------------------
// Tool 11: Shopify Bundle Bottleneck Calculator
// ---------------------------------------------------------------------------

const bundleBottleneckTool: ToolDefinition = {
  slug: 'shopify-bundle-bottleneck-calculator',
  category: 'bundles-multilocation',
  shortName: 'Bundle Bottleneck Calculator',
  title: 'Shopify Bundle Bottleneck & True Max Inventory Calculator',
  seoTitle: 'Shopify Bundle Bottleneck & True Sellable Inventory Calculator | StockGuard',
  metaDescription:
    'Calculate exact max sellable Shopify bundle quantities from component BOM recipes, apply safety buffers, spot bottleneck SKUs, and export a clean bundle sync CSV.',
  h1: 'Shopify Bundle Bottleneck & True Max Inventory Calculator',
  subtitle:
    'Find the exact limiting component SKU across every bundle recipe, apply a safety buffer, and catch over-listed bundles before customers buy unfulfillable kits.',
  badge: 'Bundle BOM Audit',
  inputs: [
    {
      id: 'componentStockCsv',
      label: 'Component Stock CSV',
      type: 'csv',
      rows: 7,
      placeholder: 'Component SKU, Available, Component Name\nSERUM-VITC-30ML, 46, Vitamin C Serum',
      helperText: 'Columns: Component SKU, Available (or On Hand), optional Component Name.',
    },
    {
      id: 'bundleRecipeCsv',
      label: 'Bundle Recipe (BOM) CSV',
      type: 'csv',
      rows: 9,
      placeholder:
        'Bundle SKU, Component SKU, Qty Per Bundle, Current Listed Qty\nKIT-MORNING-TRIO, SERUM-VITC-30ML, 1, 35',
      helperText:
        'Columns: Bundle SKU, Component SKU, Qty Per Bundle, Current Listed Qty.',
    },
    {
      id: 'safetyBuffer',
      label: 'Component Safety Buffer (Units)',
      type: 'number',
      defaultValue: 2,
      helperText:
        'Units held back per component before dividing by Qty Per Bundle (prevents last-unit race oversells).',
    },
  ],
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
  sampleData: {
    safetyBuffer: 2,
    componentStockCsv: [
      'Component SKU,Available,Component Name',
      'SERUM-VITC-30ML,46,Vitamin C Glow Serum 30ml',
      'CLEANSER-GENTLE-100ML,14,Gentle Foam Cleanser 100ml',
      'SPF-MINERAL-50ML,85,Mineral Daily SPF 50ml',
      'TRAVEL-POUCH-LINEN,7,Linen Travel Zip Pouch',
      'GIFT-BOX-KRAFT,120,Rigid Magnetic Gift Box',
      'MIST-ROSE-50ML,N/A,Rosewater Hydrating Mist 50ml',
    ].join('\n'),
    bundleRecipeCsv: [
      'Bundle SKU,Component SKU,Qty Per Bundle,Current Listed Qty',
      'KIT-MORNING-TRIO,SERUM-VITC-30ML,1,35',
      'KIT-MORNING-TRIO,CLEANSER-GENTLE-100ML,1,35',
      'KIT-MORNING-TRIO,SPF-MINERAL-50ML,1,35',
      'KIT-TRAVEL-DUO,SERUM-VITC-30ML,2,20',
      'KIT-TRAVEL-DUO,TRAVEL-POUCH-LINEN,1,20',
      'KIT-TRAVEL-DUO,GIFT-BOX-KRAFT,1,20',
      'KIT-HYDRATE-PRO,SERUM-VITC-30ML,1,18',
      'KIT-HYDRATE-PRO,MIST-ROSE-50ML,2,18',
      'KIT-HYDRATE-PRO,GIFT-BOX-KRAFT,1,18',
      'KIT-SPF-DUO,SPF-MINERAL-50ML,2,40',
      'KIT-SPF-DUO,GIFT-BOX-KRAFT,1,40',
    ].join('\n'),
  },
  run(values) {
    const safetyBuffer = numInput(values.safetyBuffer, 2, 0, 100000);
    const stockParsed = parseCsv(strInput(values.componentStockCsv));
    const recipeParsed = parseCsv(strInput(values.bundleRecipeCsv));

    const exportHeaders = [
      'Bundle SKU',
      'Current Listed Qty',
      'True Max Sellable Qty',
      'Sync Delta',
      'Bottleneck Component',
      'Bottleneck Avail',
      'Qty Per Bundle',
      'Safety Buffer',
      'Component Count',
      'Status',
    ];

    if (recipeParsed.rows.length === 0) {
      return emptyCsvResult({
        headline: 'Bundle Recipe CSV is empty — paste BOM rows to calculate max sellable inventory.',
        summary:
          'Provide your Component Stock CSV and Bundle Recipe (BOM) CSV to compute bottleneck components and safe bundle quantities.',
        metricLabels: [
          'Bundles Audited',
          'Over-Listed Bundles',
          'Oversell Units Exposed',
          'Safety Buffer Applied',
        ],
        itemKey: 'bundleRecipeCsv',
        issueMessage: 'No bundle recipe rows found in Bundle Recipe (BOM) CSV.',
        fixApplied: 'Include headers: Bundle SKU, Component SKU, Qty Per Bundle, Current Listed Qty.',
        filename: 'shopify-bundle-inventory-sync.csv',
        buttonLabel: 'Download Bundle Inventory Sync CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'Real-Time Bundle BOM Protection',
          headline: 'Stop Calculating Bundle Bottlenecks Manually in Spreadsheets',
          body: 'StockGuard recalculates true sellable bundle inventory automatically on every component sale, shipment, or CSV import—with a $0 Sandbox Plan Forever to dry-run rules before touching live stock.',
          featureHighlight: 'Shared-Component Bundle Sync · $0 Sandbox Plan Forever',
        },
      });
    }

    const stockSkuCol = findColumn(stockParsed.headers, [
      'Component SKU',
      'Part SKU',
      'Ingredient SKU',
      'SKU',
    ]);
    const stockAvailCol = findColumn(stockParsed.headers, [
      'Available',
      'Available Qty',
      'On Hand',
      'Stock',
      'Qty',
      'Inventory',
    ]);

    const recipeBundleCol = findColumn(recipeParsed.headers, [
      'Bundle SKU',
      'Parent SKU',
      'Kit SKU',
      'Bundle',
    ]);
    const recipeCompCol = findColumn(recipeParsed.headers, [
      'Component SKU',
      'Child SKU',
      'Part SKU',
      'Ingredient SKU',
    ]);
    const recipeQtyCol = findColumn(recipeParsed.headers, [
      'Qty Per Bundle',
      'Quantity Per Bundle',
      'Component Qty',
      'BOM Qty',
      'Units Required',
      'Qty',
    ]);
    const recipeListedCol = findColumn(recipeParsed.headers, [
      'Current Listed Qty',
      'Listed Qty',
      'Shopify Available',
      'Current Qty',
      'Published Qty',
      'Bundle Stock',
    ]);

    const issues: DiagnosticIssue[] = [];
    const componentStockMap = new Map<string, number>();

    for (const row of stockParsed.rows) {
      const sku = (stockSkuCol ? row[stockSkuCol] : '').trim();
      if (!sku) continue;
      const numRes = parseNumberSafe(stockAvailCol ? row[stockAvailCol] : '');
      let avail = 0;
      if (numRes.isNaLike || numRes.value === null) {
        issues.push({
          severity: 'warning',
          itemKey: sku,
          scope: 'Component Stock',
          issue: `Non-numeric or missing component stock ("${numRes.rawTrimmed || 'blank'}").`,
          impact: 'Treated as 0 available units so dependent bundles cannot oversell ghost inventory.',
          fixApplied: 'Sanitized available stock to 0 for bottleneck math.',
        });
      } else if (numRes.isNegative) {
        issues.push({
          severity: 'warning',
          itemKey: sku,
          scope: 'Component Stock',
          issue: `Negative component available balance (${numRes.value}).`,
          impact: 'Component is already oversold; zero sellable capacity remains for bundles.',
          fixApplied: 'Clamped component available balance to 0.',
        });
      } else {
        avail = Math.floor(numRes.value);
      }
      componentStockMap.set(sku, (componentStockMap.get(sku) ?? 0) + avail);
    }

    interface RecipeLine {
      compSku: string;
      qtyPerBundle: number;
      currentListed: number | null;
      malformedQty: boolean;
    }
    const bundlesMap = new Map<string, RecipeLine[]>();

    for (const row of recipeParsed.rows) {
      const bundleSku = (recipeBundleCol ? row[recipeBundleCol] : '').trim();
      const compSku = (recipeCompCol ? row[recipeCompCol] : '').trim();
      if (!bundleSku || !compSku) continue;

      const qtyRes = parseNumberSafe(recipeQtyCol ? row[recipeQtyCol] : '');
      const listedRes = parseNumberSafe(recipeListedCol ? row[recipeListedCol] : '');
      const malformedQty = qtyRes.isNaLike || qtyRes.value === null || qtyRes.value <= 0;
      const qtyPerBundle = malformedQty ? 1 : qtyRes.value!;
      const currentListed =
        listedRes.isNaLike || listedRes.value === null ? null : Math.max(0, Math.floor(listedRes.value));

      if (malformedQty) {
        issues.push({
          severity: 'critical',
          itemKey: `${bundleSku} -> ${compSku}`,
          scope: 'BOM Recipe',
          issue: `Invalid Qty Per Bundle ("${qtyRes.rawTrimmed || 'blank'}").`,
          impact: 'Cannot divide component stock by zero or non-numeric recipe quantity.',
          fixApplied: 'Forced True Max Sellable Qty for this recipe line to 0 until BOM ratio is corrected.',
        });
      }

      const list = bundlesMap.get(bundleSku) ?? [];
      list.push({ compSku, qtyPerBundle, currentListed, malformedQty });
      bundlesMap.set(bundleSku, list);
    }

    if (bundlesMap.size === 0) {
      return emptyCsvResult({
        headline: 'Could not detect valid Bundle SKU / Component SKU columns.',
        summary:
          'Check that your Bundle Recipe CSV includes Bundle SKU, Component SKU, Qty Per Bundle, and Current Listed Qty headers.',
        metricLabels: [
          'Bundles Audited',
          'Over-Listed Bundles',
          'Oversell Units Exposed',
          'Safety Buffer Applied',
        ],
        itemKey: 'Headers',
        issueMessage: 'Required Bundle SKU or Component SKU columns could not be matched.',
        fixApplied: 'Verify CSV headers match standard BOM naming.',
        filename: 'shopify-bundle-inventory-sync.csv',
        buttonLabel: 'Download Bundle Inventory Sync CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'Real-Time Bundle BOM Protection',
          headline: 'Auto-Map Shopify Bundle BOMs Without Brittle CSV Headers',
          body: 'StockGuard natively tracks Shopify product bundles and component SKUs in real time—complete with 1-Click Rollback and a $0 Sandbox Plan Forever.',
          featureHighlight: 'Shared-Component Bundle Sync · $0 Sandbox Plan Forever',
        },
      });
    }

    let overListedCount = 0;
    let totalOversellUnits = 0;
    const exportRows: Record<string, string | number>[] = [];
    const previewRows: (string | number)[][] = [];

    for (const [bundleSku, lines] of bundlesMap.entries()) {
      const listedCandidates = lines
        .map((l) => l.currentListed)
        .filter((v): v is number => v !== null);
      const currentListed = listedCandidates.length > 0 ? Math.max(...listedCandidates) : 0;

      let trueMax = Infinity;
      let bottleneckComp = lines[0].compSku;
      let bottleneckAvail = 0;
      let bottleneckQtyPerBundle = lines[0].qtyPerBundle;
      let bottleneckEffective = Infinity;

      for (const line of lines) {
        const hasStockEntry = componentStockMap.has(line.compSku);
        if (!hasStockEntry) {
          issues.push({
            severity: 'critical',
            itemKey: `${bundleSku} -> ${line.compSku}`,
            scope: 'Missing Component',
            issue: `Component SKU "${line.compSku}" is missing from Component Stock CSV.`,
            impact: `Bundle "${bundleSku}" has unknown component availability and must be capped at 0.`,
            fixApplied: 'Set missing component available balance to 0.',
          });
        }
        const avail = componentStockMap.get(line.compSku) ?? 0;
        const effectiveAvail = Math.max(0, avail - safetyBuffer);
        const possible = line.malformedQty
          ? 0
          : Math.floor(effectiveAvail / line.qtyPerBundle);

        if (
          possible < trueMax ||
          (possible === trueMax && effectiveAvail < bottleneckEffective)
        ) {
          trueMax = possible;
          bottleneckComp = line.compSku;
          bottleneckAvail = avail;
          bottleneckQtyPerBundle = line.qtyPerBundle;
          bottleneckEffective = effectiveAvail;
        }
      }

      if (!Number.isFinite(trueMax)) trueMax = 0;
      const delta = trueMax - currentListed;
      const oversellExposure = Math.max(0, currentListed - trueMax);
      let status = 'OK';

      if (oversellExposure > 0) {
        overListedCount += 1;
        totalOversellUnits += oversellExposure;
        status = `OVER-LISTED (-${oversellExposure})`;
        issues.push({
          severity: 'critical',
          itemKey: bundleSku,
          scope: `Bottleneck: ${bottleneckComp}`,
          issue: `Listed at ${currentListed} bundles in Shopify, but true max sellable is ${trueMax} (${oversellExposure} units over-listed).`,
          impact: `Guaranteed oversell exposure of ${oversellExposure} bundle orders; ${bottleneckComp} only has ${bottleneckAvail} available (${safetyBuffer}-unit buffer, ${bottleneckQtyPerBundle}/bundle).`,
          fixApplied: `Adjust Shopify Bundle Qty from ${currentListed} down to ${trueMax}.`,
        });
      } else if (currentListed === 0 && trueMax > 0) {
        status = `PHANTOM OOS (+${trueMax})`;
        issues.push({
          severity: 'warning',
          itemKey: bundleSku,
          scope: `Bottleneck: ${bottleneckComp}`,
          issue: `Listed at 0 while physical components support ${trueMax} sellable bundles.`,
          impact: `Hides ${trueMax} in-stock bundles from shoppers (phantom out-of-stock revenue loss).`,
          fixApplied: `Safe to restore Shopify Bundle Qty from 0 up to ${trueMax}.`,
        });
      }

      exportRows.push({
        'Bundle SKU': bundleSku,
        'Current Listed Qty': currentListed,
        'True Max Sellable Qty': trueMax,
        'Sync Delta': delta,
        'Bottleneck Component': bottleneckComp,
        'Bottleneck Avail': bottleneckAvail,
        'Qty Per Bundle': bottleneckQtyPerBundle,
        'Safety Buffer': safetyBuffer,
        'Component Count': lines.length,
        Status: status,
      });

      if (previewRows.length < 50) {
        previewRows.push([
          bundleSku,
          currentListed,
          trueMax,
          delta > 0 ? `+${delta}` : String(delta),
          bottleneckComp,
          bottleneckAvail,
          status,
        ]);
      }
    }

    const riskLevel = resolveRiskLevel(issues);
    const totalBundles = bundlesMap.size;

    return {
      riskLevel,
      headline:
        overListedCount > 0
          ? `${overListedCount} of ${totalBundles} bundles are over-listed (${totalOversellUnits} oversell units exposed).`
          : `All ${totalBundles} bundles are safely within true bottleneck limits.`,
      summary:
        overListedCount > 0
          ? `Calculated Math.floor(max(0, Avail - ${safetyBuffer}) / QtyPerBundle) across ${totalBundles} bundles. Exporting the Bundle Inventory Sync CSV clamps over-listed bundles down to true bottleneck capacity.`
          : `All ${totalBundles} bundle SKUs stay at or below their bottleneck component capacity with a ${safetyBuffer}-unit safety buffer.`,
      summaryMetrics: [
        {
          label: 'Bundles Audited',
          value: formatNumber(totalBundles),
          subtext: `${formatNumber(componentStockMap.size)} component SKUs mapped`,
          tone: 'neutral',
        },
        {
          label: 'Over-Listed Bundles',
          value: formatNumber(overListedCount),
          subtext: overListedCount > 0 ? 'Exceed bottleneck max' : 'Zero over-listed kits',
          tone: overListedCount > 0 ? 'danger' : 'success',
        },
        {
          label: 'Oversell Exposure',
          value: `${formatNumber(totalOversellUnits)} units`,
          subtext: 'Unfulfillable bundle commitments',
          tone: totalOversellUnits > 0 ? 'danger' : 'success',
        },
        {
          label: 'Safety Buffer',
          value: `${formatNumber(safetyBuffer)} units`,
          subtext: 'Held back per component',
          tone: 'neutral',
        },
      ],
      issues,
      tablePreview: {
        title: 'Bundle Bottleneck & Sync Audit',
        headers: [
          'Bundle SKU',
          'Current Listed',
          'True Max Qty',
          'Sync Delta',
          'Bottleneck SKU',
          'Comp Avail',
          'Status',
        ],
        rows: previewRows,
      },
      downloadableCsv: makeCsvFile(
        'shopify-bundle-inventory-sync.csv',
        'Download Bundle Inventory Sync CSV',
        exportHeaders,
        exportRows,
      ),
      stockGuardHook: {
        riskBadge:
          overListedCount > 0
            ? `${overListedCount} Bundles Risking Oversell`
            : 'Continuous Bundle BOM Protection',
        headline: 'Lock True Bundle Inventory in Real Time—Never Over-List a Bottleneck Component',
        body: 'Manual CSV bundle math goes stale the minute a single component sells standalone. StockGuard enforces Shared-Component Bundle Sync with a 20% Zero-Out Circuit Breaker, 1-Click Rollback & Zero-Write Uninstall. Test live on your store with our $0 Sandbox Plan Forever (Starter $19 · Growth $39 · Pro $79/mo).',
        featureHighlight: 'Shared-Component Bundle Sync · 1-Click Rollback · $0 Sandbox Forever',
      },
    };
  },
  seo: {
    painPointHeadline: 'Why One Missing Component Turns Every Shopify Bundle Into a Guaranteed Oversell',
    painPointParagraphs: [
      'Shopify merchants who build gift sets, skincare routines, or multi-SKU starter kits often maintain bundle inventory manually or rely on once-a-day spreadsheet updates. Because a bundle cannot ship unless every single item in its Bill of Materials (BOM) is physically on the shelf, your true sellable bundle inventory is always dictated by your single scarcest part—not the average stock across components.',
      'Without subtracting a component safety buffer before dividing by Qty Per Bundle, a single damaged bin, standalone component sale, or partial 3PL pick instantly leaves your bundle listing over-committed. When a customer buys an over-listed kit, fulfillment stalls in Shopify, support tickets pile up, and your warehouse scrambles to split shipments or issue refunds.',
      'This calculator computes Math.floor(Math.max(0, Available - SafetyBuffer) / QtyPerBundle) for every component line in your BOM, isolates the exact bottleneck SKU forcing each limit, and generates a ready-to-import Shopify sync delta file so you can clamp over-listed bundles immediately.',
    ],
    howToSteps: [
      {
        title: 'Export Component Stock Levels',
        description:
          'Paste your current component SKUs and Available inventory counts from Shopify or your 3PL warehouse report into the Component Stock CSV box.',
      },
      {
        title: 'Paste Bundle BOM Recipes',
        description:
          'Provide your Bundle SKU, required Component SKU, Qty Per Bundle multiplier, and Current Listed Qty in Shopify.',
      },
      {
        title: 'Set Component Safety Buffer',
        description:
          'Keep at least 1–3 safety units per component to absorb standalone orders, cycle-count shrinkage, and webhook sync lag.',
      },
      {
        title: 'Review Bottlenecks & Export Sync CSV',
        description:
          'Inspect critical over-listed bundles in the diagnostic audit and download the Bundle Inventory Sync CSV to clamp Shopify quantities safely.',
      },
    ],
    technicalNotes: [
      'True Max Sellable Qty per bundle is computed as min over all components of Math.floor(Math.max(0, Available - SafetyBuffer) / QtyPerBundle).',
      'Missing or non-numeric component inventory ("N/A", blanks, or negative balances) is deterministically clamped to 0 so ghost stock never inflates bundle availability.',
      'If a bundle requires multiple units of the same component (e.g., 2x Serum), integer floor division ensures partial leftover units are never rounded up into an unfulfillable bundle.',
      'For bundles sharing components across high-velocity flash drops, pair this audit with the Shared-Component Oversell Simulator to size burst buffers.',
    ],
    faqs: [
      {
        question: 'Why does the calculator subtract the safety buffer before dividing by Qty Per Bundle?',
        answer:
          'Subtracting the buffer at the component level protects against standalone sales and damaged units before calculating pack multiples. Dividing first and subtracting later can still expose the final fragile component unit.',
      },
      {
        question: 'What happens if a component SKU in my bundle recipe is missing from the stock CSV?',
        answer:
          'The calculator flags a critical Missing Component diagnostic and treats that component as 0 available, clamping the parent bundle to 0 so customers cannot buy an incomplete kit.',
      },
      {
        question: 'Does Shopify native Bundles calculate this automatically when I import CSVs?',
        answer:
          'When you upload manual inventory CSVs or sync from an external ERP, raw CSV overwrites can bypass bundle constraints or overwrite individual component balances. Auditing your BOM first prevents accidental over-listing.',
      },
      {
        question: 'Can StockGuard automate bottleneck bundle recalculation without daily CSV imports?',
        answer:
          'Yes. StockGuard watches component stock changes in real time, updates linked bundles automatically, protects imports with a 20% Zero-Out Circuit Breaker, and offers a $0 Sandbox Plan Forever for safe dry-runs.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums (Inventory & Bundles)',
      'r/ecommerce',
      'EcommerceFuel / Shopify Plus Slack',
    ],
    searchTriggers: [
      'shopify bundle inventory not syncing',
      'oversold bundle missing one component',
      'calculate max bundle stock from csv',
      'shopify gift set component bottleneck',
    ],
    threadArchetype: 'Merchant oversold a bundle because one cheap insert or pouch ran out first',
    replyTemplate:
      `This happens constantly with multi-SKU bundles—one packaging insert or travel pouch quietly runs down while the hero SKUs still show 50+ units, so the bundle stays live and oversells.\n\nA quick sanity check you can run right now is pasting your component stock CSV and BOM recipe into this free browser-only Bottleneck Calculator: ${SITE_URL}/tools/shopify-bundle-bottleneck-calculator/\n\nIt applies a safety buffer per component, computes \`floor(max(0, avail - buffer) / qty_per_bundle)\` across every recipe line, highlights the exact bottleneck SKU, and exports a clean CSV.\n\nIf you want it handled automatically in the background without spreadsheets, StockGuard has Shared-Component Bundle Sync plus a $0 Sandbox Plan Forever so you can dry-run it with zero writes to live stock first.`,
  },
};

// ---------------------------------------------------------------------------
// Tool 12: Shared-Component Oversell Simulator
// ---------------------------------------------------------------------------

const sharedComponentSimulatorTool: ToolDefinition = {
  slug: 'shared-component-oversell-simulator',
  category: 'bundles-multilocation',
  shortName: 'Shared-Component Oversell Sim',
  title: 'Shared-Component Bundle Oversell & Sync Latency Simulator',
  seoTitle: 'Shopify Shared-Component Bundle Oversell Simulator | StockGuard',
  metaDescription:
    'Simulate burst order contention across multiple Shopify bundles sharing the same component during webhook sync latency. Compute oversell probability and safe buffers.',
  h1: 'Shared-Component Bundle Oversell & Sync Latency Simulator',
  subtitle:
    'Quantify how fast competing bundle listings drain a shared component during webhook sync delays and calculate exact burst buffers before a campaign triggers oversells.',
  badge: 'Contention Simulator',
  inputs: [
    {
      id: 'sharedComponentCsv',
      label: 'Shared Component & Bundle Velocity CSV',
      type: 'csv',
      rows: 8,
      placeholder:
        'Component SKU, Component Stock, Bundle SKU, Bundle Hourly Velocity, Qty Per Bundle\nMATCHA-TIN-30G, 18, KIT-MORNING-RITUAL, 140, 1',
      helperText:
        'Columns: Component SKU, Component Stock, Bundle SKU, Bundle Hourly Velocity, Qty Per Bundle.',
    },
    {
      id: 'syncLatencySeconds',
      label: 'App / Webhook Sync Latency (Seconds)',
      type: 'number',
      defaultValue: 45,
      helperText:
        'Time between order placement and bundle inventory update across sibling listings (typically 15–120s).',
    },
    {
      id: 'trafficMultiplier',
      label: 'Campaign / Flash Traffic Multiplier',
      type: 'number',
      defaultValue: 6,
      helperText:
        'Multiplier over baseline hourly velocity during email drops, influencer bursts, or BFCM.',
    },
  ],
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
  sampleData: {
    syncLatencySeconds: 45,
    trafficMultiplier: 6,
    sharedComponentCsv: [
      'Component SKU,Component Stock,Bundle SKU,Bundle Hourly Velocity,Qty Per Bundle',
      'MATCHA-TIN-30G,18,KIT-MORNING-RITUAL,140,1',
      'MATCHA-TIN-30G,18,KIT-BARISTA-PRO,90,2',
      'MATCHA-TIN-30G,18,KIT-GIFT-TASTER,60,1',
      'WHISK-BAMBOO-STD,24,KIT-MORNING-RITUAL,140,1',
      'WHISK-BAMBOO-STD,24,KIT-BARISTA-PRO,90,1',
      'SPOON-MEASURING-SS,250,KIT-GIFT-TASTER,60,1',
      'SPOON-MEASURING-SS,250,KIT-REFILL-DUO,20,1',
    ].join('\n'),
  },
  run(values) {
    const syncLatencySeconds = numInput(values.syncLatencySeconds, 45, 0, 86400);
    const trafficMultiplier = numInput(values.trafficMultiplier, 6, 0, 1000);
    const parsed = parseCsv(strInput(values.sharedComponentCsv));

    const exportHeaders = [
      'Component SKU',
      'Component Stock',
      'Bundle SKU',
      'Bundle Hourly Velocity',
      'Qty Per Bundle',
      'Window Burst Orders',
      'Bundle Burst Demand Units',
      'Total Component Burst Demand',
      'Contention Ratio',
      'Oversell Probability Pct',
      'Expected Burst Deficit',
      'Recommended Component Buffer',
      'Recommended Bundle Buffer',
      'Risk Status',
    ];

    if (parsed.rows.length === 0) {
      return emptyCsvResult({
        headline: 'Shared Component CSV is empty — paste competing bundles to simulate burst contention.',
        summary:
          'Provide Component SKU, Component Stock, Bundle SKU, Bundle Hourly Velocity, and Qty Per Bundle to simulate webhook race windows.',
        metricLabels: [
          'Shared Components',
          'Burst Demand Units',
          'Max Oversell Prob',
          'Expected Unit Deficit',
        ],
        itemKey: 'sharedComponentCsv',
        issueMessage: 'No rows found in Shared Component & Bundle Velocity CSV.',
        fixApplied:
          'Include columns: Component SKU, Component Stock, Bundle SKU, Bundle Hourly Velocity, Qty Per Bundle.',
        filename: 'shared-component-simulation-plan.csv',
        buttonLabel: 'Download Simulation & Buffer Plan CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'Shared-Component Contention Defense',
          headline: 'Prevent Competing Bundles From Race-Condition Overselling',
          body: 'StockGuard runs Shared-Component Bundle Sync with deterministic buffering and 1-Click Rollback—try it risk-free on the $0 Sandbox Plan Forever.',
          featureHighlight: 'Shared-Component Bundle Sync · $0 Sandbox Plan Forever',
        },
      });
    }

    const compCol = findColumn(parsed.headers, ['Component SKU', 'Part SKU', 'Component']);
    const stockCol = findColumn(parsed.headers, [
      'Component Stock',
      'Stock',
      'Available',
      'On Hand',
    ]);
    const bundleCol = findColumn(parsed.headers, ['Bundle SKU', 'Kit SKU', 'Parent SKU', 'Bundle']);
    const velCol = findColumn(parsed.headers, [
      'Bundle Hourly Velocity',
      'Hourly Velocity',
      'Hourly Sales',
      'Velocity',
    ]);
    const qtyCol = findColumn(parsed.headers, [
      'Qty Per Bundle',
      'Quantity Per Bundle',
      'BOM Qty',
      'Qty',
    ]);

    interface BundleCompRow {
      compSku: string;
      stock: number;
      bundleSku: string;
      hourlyVel: number;
      qtyPerBundle: number;
      burstOrders: number;
      burstUnits: number;
    }

    const groups = new Map<string, BundleCompRow[]>();
    const issues: DiagnosticIssue[] = [];

    for (const row of parsed.rows) {
      const compSku = (compCol ? row[compCol] : '').trim();
      const bundleSku = (bundleCol ? row[bundleCol] : '').trim();
      if (!compSku || !bundleSku) continue;

      const stockRes = parseNumberSafe(stockCol ? row[stockCol] : '');
      const velRes = parseNumberSafe(velCol ? row[velCol] : '');
      const qtyRes = parseNumberSafe(qtyCol ? row[qtyCol] : '');

      const stock = stockRes.isNaLike || stockRes.value === null ? 0 : Math.max(0, stockRes.value);
      const hourlyVel = velRes.isNaLike || velRes.value === null ? 0 : Math.max(0, velRes.value);
      const qtyPerBundle =
        qtyRes.isNaLike || qtyRes.value === null || qtyRes.value <= 0 ? 1 : qtyRes.value;

      if (qtyRes.isNaLike || qtyRes.value === null || qtyRes.value <= 0) {
        issues.push({
          severity: 'warning',
          itemKey: `${compSku} / ${bundleSku}`,
          scope: 'BOM Input',
          issue: `Invalid Qty Per Bundle ("${qtyRes.rawTrimmed || 'blank'}").`,
          impact: 'Defaulted to 1 unit per bundle so burst simulation can still evaluate contention.',
          fixApplied: 'Applied fallback Qty Per Bundle = 1.',
        });
      }

      const burstOrders = hourlyVel * trafficMultiplier * (syncLatencySeconds / 3600);
      const burstUnits = burstOrders * qtyPerBundle;

      const list = groups.get(compSku) ?? [];
      list.push({
        compSku,
        stock,
        bundleSku,
        hourlyVel,
        qtyPerBundle,
        burstOrders,
        burstUnits,
      });
      groups.set(compSku, list);
    }

    if (groups.size === 0) {
      return emptyCsvResult({
        headline: 'Could not detect Component SKU and Bundle SKU columns.',
        summary: 'Ensure headers include Component SKU, Component Stock, Bundle SKU, Bundle Hourly Velocity, and Qty Per Bundle.',
        metricLabels: [
          'Shared Components',
          'Burst Demand Units',
          'Max Oversell Prob',
          'Expected Unit Deficit',
        ],
        itemKey: 'Headers',
        issueMessage: 'Required Component SKU or Bundle SKU column missing.',
        fixApplied: 'Align CSV header names with tool template.',
        filename: 'shared-component-simulation-plan.csv',
        buttonLabel: 'Download Simulation & Buffer Plan CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'Shared-Component Contention Defense',
          headline: 'Prevent Competing Bundles From Race-Condition Overselling',
          body: 'StockGuard runs Shared-Component Bundle Sync in real time with a $0 Sandbox Plan Forever.',
          featureHighlight: 'Shared-Component Bundle Sync · $0 Sandbox Plan Forever',
        },
      });
    }

    let totalBurstDemand = 0;
    let totalDeficit = 0;
    let maxOversellProbPct = 0;
    const exportRows: Record<string, string | number>[] = [];
    const previewRows: (string | number)[][] = [];

    for (const [compSku, rows] of groups.entries()) {
      const compStock = Math.min(...rows.map((r) => r.stock));
      const combinedBurstUnits = rows.reduce((sum, r) => sum + r.burstUnits, 0);
      totalBurstDemand += combinedBurstUnits;

      const contentionRatio =
        compStock > 0
          ? combinedBurstUnits / compStock
          : combinedBurstUnits > 0
            ? combinedBurstUnits
            : 0;
      const deficit = Math.max(0, combinedBurstUnits - compStock);
      totalDeficit += deficit;

      const oversellProb = poissonExceedanceProb(combinedBurstUnits, compStock);
      const oversellProbPct = Math.round(oversellProb * 1000) / 10;
      if (oversellProbPct > maxOversellProbPct) maxOversellProbPct = oversellProbPct;

      // 95% Poisson one-sided service buffer: ceil(lambda + 1.645 * sqrt(lambda))
      const recCompBuffer =
        combinedBurstUnits > 0
          ? Math.ceil(combinedBurstUnits + 1.645 * Math.sqrt(combinedBurstUnits))
          : 0;

      let riskStatus = 'Healthy';
      if (combinedBurstUnits > compStock) {
        riskStatus = 'CRITICAL OVERSELL';
        issues.push({
          severity: 'critical',
          itemKey: compSku,
          scope: `${rows.length} Competing Bundles`,
          issue: `Window burst demand (${combinedBurstUnits.toFixed(1)} units in ${syncLatencySeconds}s) exceeds ${compStock} stock (${deficit.toFixed(1)} unit deficit, ${oversellProbPct}% oversell probability).`,
          impact: `${rows.length} bundles are competing simultaneously for ${compStock} units during sync lag—guaranteed oversells under ${trafficMultiplier}x traffic.`,
          fixApplied: `Hold ${recCompBuffer}-unit component buffer or pause low-margin competing bundles until restocked.`,
        });
      } else if (oversellProbPct >= 5 || (rows.length > 1 && recCompBuffer >= compStock * 0.5)) {
        riskStatus = 'Contention Warning';
        issues.push({
          severity: 'warning',
          itemKey: compSku,
          scope: `${rows.length} Competing Bundles`,
          issue: `Contention ratio ${(contentionRatio * 100).toFixed(1)}% across ${rows.length} bundles (${oversellProbPct}% Poisson tail oversell risk during ${syncLatencySeconds}s sync lag).`,
          impact: `Random checkout bursts can wipe out ${compStock} units before bundle inventory finishes propagating.`,
          fixApplied: `Reserve ${recCompBuffer} component units as a shared burst safety buffer.`,
        });
      }

      for (const r of rows) {
        const share = combinedBurstUnits > 0 ? r.burstUnits / combinedBurstUnits : 1 / rows.length;
        const recBundleBuffer =
          r.burstUnits > 0 ? Math.max(1, Math.ceil((recCompBuffer * share) / r.qtyPerBundle)) : 0;

        exportRows.push({
          'Component SKU': compSku,
          'Component Stock': compStock,
          'Bundle SKU': r.bundleSku,
          'Bundle Hourly Velocity': r.hourlyVel,
          'Qty Per Bundle': r.qtyPerBundle,
          'Window Burst Orders': Number(r.burstOrders.toFixed(2)),
          'Bundle Burst Demand Units': Number(r.burstUnits.toFixed(2)),
          'Total Component Burst Demand': Number(combinedBurstUnits.toFixed(2)),
          'Contention Ratio': `${(contentionRatio * 100).toFixed(1)}%`,
          'Oversell Probability Pct': `${oversellProbPct.toFixed(1)}%`,
          'Expected Burst Deficit': Number(deficit.toFixed(2)),
          'Recommended Component Buffer': recCompBuffer,
          'Recommended Bundle Buffer': recBundleBuffer,
          'Risk Status': riskStatus,
        });

        if (previewRows.length < 50) {
          previewRows.push([
            compSku,
            r.bundleSku,
            compStock,
            Number(r.burstUnits.toFixed(2)),
            Number(combinedBurstUnits.toFixed(2)),
            `${(contentionRatio * 100).toFixed(1)}%`,
            `${oversellProbPct.toFixed(1)}%`,
            recBundleBuffer,
            riskStatus,
          ]);
        }
      }
    }

    const riskLevel = resolveRiskLevel(issues);

    return {
      riskLevel,
      headline:
        totalDeficit > 0
          ? `Shared-component burst demand exceeds stock by ${totalDeficit.toFixed(1)} units (${maxOversellProbPct}% peak oversell risk).`
          : riskLevel === 'warning'
            ? `Elevated bundle contention detected (${maxOversellProbPct}% tail oversell risk during ${syncLatencySeconds}s sync lag).`
            : `All ${groups.size} shared components have ample stock for a ${trafficMultiplier}x spike.`,
      summary: `Simulated ${syncLatencySeconds}s sync latency at ${trafficMultiplier}x velocity across ${groups.size} shared components. Total race-window demand is ${totalBurstDemand.toFixed(1)} component units.`,
      summaryMetrics: [
        {
          label: 'Shared Components',
          value: formatNumber(groups.size),
          subtext: `${exportRows.length} competing bundle lines`,
          tone: 'neutral',
        },
        {
          label: 'Window Burst Demand',
          value: `${totalBurstDemand.toFixed(1)} units`,
          subtext: `In ${syncLatencySeconds}s @ ${trafficMultiplier}x traffic`,
          tone: totalDeficit > 0 ? 'danger' : 'neutral',
        },
        {
          label: 'Peak Oversell Risk',
          value: `${maxOversellProbPct.toFixed(1)}%`,
          subtext: 'Poisson burst tail probability',
          tone:
            maxOversellProbPct >= 50
              ? 'danger'
              : maxOversellProbPct >= 5
                ? 'warning'
                : 'success',
        },
        {
          label: 'Expected Burst Deficit',
          value: `${totalDeficit.toFixed(1)} units`,
          subtext: totalDeficit > 0 ? 'Guaranteed race oversells' : 'Zero mean deficit',
          tone: totalDeficit > 0 ? 'danger' : 'success',
        },
      ],
      issues,
      tablePreview: {
        title: 'Shared-Component Contention Simulation',
        headers: [
          'Component SKU',
          'Bundle SKU',
          'Stock',
          'Bundle Burst',
          'Total Burst',
          'Contention',
          'Oversell Prob',
          'Rec Bundle Buffer',
          'Status',
        ],
        rows: previewRows,
      },
      downloadableCsv: makeCsvFile(
        'shared-component-simulation-plan.csv',
        'Download Simulation & Buffer Plan CSV',
        exportHeaders,
        exportRows,
      ),
      stockGuardHook: {
        riskBadge:
          totalDeficit > 0
            ? `${totalDeficit.toFixed(1)} Units At Immediate Oversell Risk`
            : 'Real-Time Shared Pool Protection',
        headline: 'Eliminate the 45-Second Bundle Race Window With Shared-Component Sync',
        body: 'When three bundles share one hero component, independent bundle listings expose 3x virtual stock. StockGuard enforces Shared-Component Bundle Sync, guards imports with a 20% Zero-Out Circuit Breaker, and includes 1-Click Rollback—start free on our $0 Sandbox Plan Forever (Starter $19 · Growth $39 · Pro $79/mo).',
        featureHighlight: 'Shared-Component Bundle Sync · 20% Zero-Out Circuit Breaker · $0 Sandbox',
      },
    };
  },
  seo: {
    painPointHeadline: 'The Hidden Race Condition When Three Shopify Bundles Share One Hero Component',
    painPointParagraphs: [
      'Most Shopify bundle apps work by updating sibling bundle quantities asynchronously after an order webhook fires. In steady-state traffic, a 30- to 60-second sync delay feels invisible. But the moment an email blast or creator post drives 6x traffic, four bundles sharing the same tin of matcha or moisturizer each broadcast the full remaining inventory simultaneously—creating 3x to 4x phantom virtual availability.',
      'During that 45-second propagation gap, checkout sessions racing in parallel can easily claim more component units than exist on the warehouse shelf. Even if your BOM recipe math was technically accurate five minutes ago, competing bundles turn a low-stock hero SKU into dozens of backordered cancellations.',
      'This simulator models burst demand across every bundle sharing a component using your exact sync latency and campaign multiplier, computes Poisson burst oversell probability and expected unit deficit, and sizes both component-level and per-bundle safety buffers.',
    ],
    howToSteps: [
      {
        title: 'List Competing Bundles by Component',
        description:
          'Group every bundle SKU that pulls from the same physical Component SKU along with its current stock, hourly sales velocity, and Qty Per Bundle.',
      },
      {
        title: 'Enter Sync Latency Seconds',
        description:
          'Set your bundle app, ERP, or webhook round-trip delay in seconds (30–90 seconds is typical for webhook-driven sync pipelines).',
      },
      {
        title: 'Set Campaign Traffic Multiplier',
        description:
          'Model a normal day (1x), VIP email launch (4–8x), or BFCM flash drop (10–25x) to stress-test low-stock shared components.',
      },
      {
        title: 'Apply Recommended Component & Bundle Buffers',
        description:
          'Review critical oversell probabilities and download the Buffer Plan CSV to reserve safety units before launching traffic.',
      },
    ],
    technicalNotes: [
      'Per-bundle burst demand during the sync window equals HourlyVelocity * TrafficMultiplier * (SyncLatencySeconds / 3600) * QtyPerBundle.',
      'Total component burst demand sums across all sibling bundles sharing the same Component SKU; contention ratio divides total burst demand by available Component Stock.',
      'Oversell probability uses the Poisson exceedance tail P(X > ComponentStock) at rate lambda = TotalComponentBurstDemand, capturing variance spikes even when mean demand is slightly below stock.',
      'Recommended Component Buffer sizes a 95% service-level cushion (ceil(lambda + 1.645 * sqrt(lambda))) and distributes per-bundle buffer shares proportionally.',
    ],
    faqs: [
      {
        question: 'How can a component oversell if total burst demand is slightly under Component Stock?',
        answer:
          'Customer checkouts arrive randomly rather than evenly spaced. Under Poisson arrival bursts, a component with 18 units and 15 units of mean window demand still carries substantial tail probability of 19+ units hitting checkout before sync completes.',
      },
      {
        question: 'What is a typical webhook sync latency on Shopify?',
        answer:
          'Webhook delivery plus third-party bundle recalculation and GraphQL inventory mutation typically takes 15 to 60 seconds during normal traffic, stretching to 90+ seconds under BFCM API throttling.',
      },
      {
        question: 'Should I buffer at the component level or per bundle?',
        answer:
          'Buffer at the shared component pool first so all bundles draw against one protected reserve, then use the per-bundle buffer column if your bundle tool only supports static per-listing caps.',
      },
      {
        question: 'How does StockGuard handle shared components differently from spreadsheet math?',
        answer:
          'StockGuard performs Shared-Component Bundle Sync deterministically and includes a 20% Zero-Out Circuit Breaker plus 1-Click Rollback—try it risk-free on the $0 Sandbox Plan Forever.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums (Apps & Bundles)',
      'r/ecommerce',
      'Twitter / X #ShopifyDev',
    ],
    searchTriggers: [
      'shopify bundle overselling during flash sale',
      'shared component inventory race condition',
      'bundle app sync delay oversold',
      'multiple kits same SKU oversell',
    ],
    threadArchetype: 'Store ran an email drop and 3 bundles sharing 1 SKU all oversold at once',
    replyTemplate:
      `When multiple bundles share the same component, each listing essentially exposes the full component stock during the 30–60s webhook sync window—so a 6x traffic spike creates massive multi-bundle contention.\n\nYou can plug those competing bundles into this free Shared-Component Oversell Simulator: ${SITE_URL}/tools/shared-component-oversell-simulator/\n\nIt calculates \`hourly_velocity * multiplier * (latency_sec / 3600) * qty_per_bundle\`, shows your exact Poisson oversell probability, and outputs recommended component/bundle buffers.\n\nLonger term, StockGuard handles Shared-Component Bundle Sync automatically (and has a $0 Sandbox Plan Forever if you want to dry-run it without touching live inventory).`,
  },
};

// ---------------------------------------------------------------------------
// Tool 13: Multi-Location Safety Stock Allocator
// ---------------------------------------------------------------------------

const multiLocationAllocatorTool: ToolDefinition = {
  slug: 'multi-location-safety-stock-allocator',
  category: 'bundles-multilocation',
  shortName: 'Multi-Location Stock Allocator',
  title: 'Shopify Multi-Location Safety Stock & Transfer Allocator',
  seoTitle: 'Shopify Multi-Location Safety Stock Allocator (Largest Remainder) | StockGuard',
  metaDescription:
    'Allocate scarce and incoming inventory across Shopify fulfillment locations using two-phase safety-floor and largest-remainder integer rounding. Export exact transfers.',
  h1: 'Shopify Multi-Location Safety Stock & Transfer Allocator',
  subtitle:
    'Stop starving high-velocity warehouses while slow nodes hoard stock. Allocate safety floors first, distribute remaining units by demand share, and preserve exact integer pool totals.',
  badge: 'Multi-Location Rebalance',
  inputs: [
    {
      id: 'locationCsv',
      label: 'Multi-Location Inventory & Sales CSV',
      type: 'csv',
      rows: 9,
      placeholder:
        'SKU, Location, Daily Sales, Lead Time Days, Current Stock, Incoming Pool\nTEE-BLK-M, East Coast (NJ), 18, 14, 22, 100',
      helperText:
        'Columns: SKU, Location, Daily Sales, Lead Time Days, Current Stock, Incoming Pool.',
    },
    {
      id: 'safetyDays',
      label: 'Minimum Safety Coverage (Days)',
      type: 'number',
      defaultValue: 5,
      helperText:
        'Phase 1 allocates ceil(Daily Sales * Safety Days) to each warehouse before splitting remaining pool.',
    },
  ],
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
  sampleData: {
    safetyDays: 5,
    locationCsv: [
      'SKU,Location,Daily Sales,Lead Time Days,Current Stock,Incoming Pool',
      'TEE-BLK-M,East Coast (NJ),18,14,22,100',
      'TEE-BLK-M,West Coast (LA),12,10,145,100',
      'TEE-BLK-M,Central (TX),6,12,15,100',
      'HOODIE-GRY-L,East Coast (NJ),15,21,10,40',
      'HOODIE-GRY-L,West Coast (LA),10,21,25,40',
      'CAP-NAVY-OS,East Coast (NJ),4,7,25,0',
      'CAP-NAVY-OS,West Coast (LA),3,7,20,0',
    ].join('\n'),
  },
  run(values) {
    const safetyDays = numInput(values.safetyDays, 5, 0, 365);
    const parsed = parseCsv(strInput(values.locationCsv));

    const exportHeaders = [
      'SKU',
      'Location',
      'Daily Sales',
      'Lead Time Days',
      'Current Stock',
      'Incoming Pool',
      'Total SKU Pool',
      'Safety Target Units',
      'Phase 1 Safety Alloc',
      'Phase 2 Demand Alloc',
      'Final Allocated Qty',
      'Net Change vs Current',
      'Days of Cover After',
      'Allocation Mode',
    ];

    if (parsed.rows.length === 0) {
      return emptyCsvResult({
        headline: 'Location CSV is empty — paste warehouse stock and velocity rows to allocate.',
        summary:
          'Provide SKU, Location, Daily Sales, Lead Time Days, Current Stock, and Incoming Pool to compute two-phase multi-location allocation.',
        metricLabels: [
          'SKUs Rebalanced',
          'Total Pool Allocated',
          'Safety Deficit Units',
          'Scarce SKUs',
        ],
        itemKey: 'locationCsv',
        issueMessage: 'No warehouse rows found in Multi-Location Inventory CSV.',
        fixApplied:
          'Include columns: SKU, Location, Daily Sales, Lead Time Days, Current Stock, Incoming Pool.',
        filename: 'multi-location-allocation.csv',
        buttonLabel: 'Download Multi-Location Allocation CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'Multi-Location Inventory Integrity',
          headline: 'Keep Multi-Warehouse Shopify Allocations Clean Across Transfers & Moves',
          body: 'StockGuard protects multi-location Shopify stores with Multi-Location Move Restock, a 20% Zero-Out Circuit Breaker, and a $0 Sandbox Plan Forever.',
          featureHighlight: 'Multi-Location Move Restock · 1-Click Rollback · $0 Sandbox',
        },
      });
    }

    const skuCol = findColumn(parsed.headers, ['SKU', 'Variant SKU', 'Product SKU']);
    const locCol = findColumn(parsed.headers, [
      'Location',
      'Warehouse',
      'Fulfillment Location',
      'Location Name',
    ]);
    const salesCol = findColumn(parsed.headers, [
      'Daily Sales',
      'Daily Velocity',
      'Sales Per Day',
      'Avg Daily Sales',
    ]);
    const leadCol = findColumn(parsed.headers, ['Lead Time Days', 'Lead Time', 'Lead Days']);
    const stockCol = findColumn(parsed.headers, [
      'Current Stock',
      'Available',
      'On Hand',
      'Stock',
      'Qty',
    ]);
    const poolCol = findColumn(parsed.headers, [
      'Incoming Pool',
      'Incoming',
      'PO Qty',
      'Inbound Pool',
      'Transfer Pool',
    ]);

    interface LocRow {
      sku: string;
      location: string;
      dailySales: number;
      leadTimeDays: number;
      currentStock: number;
      incomingPool: number;
    }

    const skuGroups = new Map<string, LocRow[]>();
    const issues: DiagnosticIssue[] = [];

    for (const row of parsed.rows) {
      const sku = (skuCol ? row[skuCol] : '').trim();
      const location = (locCol ? row[locCol] : '').trim() || 'Default Location';
      if (!sku) continue;

      const salesRes = parseNumberSafe(salesCol ? row[salesCol] : '');
      const leadRes = parseNumberSafe(leadCol ? row[leadCol] : '');
      const stockRes = parseNumberSafe(stockCol ? row[stockCol] : '');
      const poolRes = parseNumberSafe(poolCol ? row[poolCol] : '');

      const dailySales =
        salesRes.isNaLike || salesRes.value === null ? 0 : Math.max(0, salesRes.value);
      const leadTimeDays =
        leadRes.isNaLike || leadRes.value === null ? 0 : Math.max(0, leadRes.value);
      const currentStock =
        stockRes.isNaLike || stockRes.value === null
          ? 0
          : Math.max(0, Math.round(stockRes.value));
      const incomingPool =
        poolRes.isNaLike || poolRes.value === null ? 0 : Math.max(0, Math.round(poolRes.value));

      const list = skuGroups.get(sku) ?? [];
      list.push({ sku, location, dailySales, leadTimeDays, currentStock, incomingPool });
      skuGroups.set(sku, list);
    }

    if (skuGroups.size === 0) {
      return emptyCsvResult({
        headline: 'Could not detect valid SKU and Location rows.',
        summary: 'Verify CSV headers include SKU, Location, Daily Sales, Current Stock, and Incoming Pool.',
        metricLabels: [
          'SKUs Rebalanced',
          'Total Pool Allocated',
          'Safety Deficit Units',
          'Scarce SKUs',
        ],
        itemKey: 'Headers',
        issueMessage: 'Missing required SKU column.',
        fixApplied: 'Add SKU and Location columns to input CSV.',
        filename: 'multi-location-allocation.csv',
        buttonLabel: 'Download Multi-Location Allocation CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'Multi-Location Inventory Integrity',
          headline: 'Automate Multi-Warehouse Sync Without Drift',
          body: 'StockGuard includes Multi-Location Move Restock and a $0 Sandbox Plan Forever.',
          featureHighlight: 'Multi-Location Move Restock · $0 Sandbox Plan Forever',
        },
      });
    }

    let totalPoolAllocated = 0;
    let totalSafetyDeficit = 0;
    let scarceSkuCount = 0;
    const exportRows: Record<string, string | number>[] = [];
    const previewRows: (string | number)[][] = [];

    for (const [sku, rows] of skuGroups.entries()) {
      const sumCurrent = rows.reduce((s, r) => s + r.currentStock, 0);
      const maxIncoming = Math.max(...rows.map((r) => r.incomingPool));
      const totalPool = sumCurrent + maxIncoming;
      totalPoolAllocated += totalPool;

      const safetyTargets = rows.map((r) => Math.ceil(r.dailySales * safetyDays));
      const totalSafetyTarget = safetyTargets.reduce((s, t) => s + t, 0);

      let phase1: number[];
      let phase2: number[];
      let allocationMode = 'Full Safety + Demand Share';

      if (totalPool <= totalSafetyTarget) {
        phase1 = allocateLargestRemainder(totalPool, safetyTargets);
        phase2 = new Array(rows.length).fill(0);
        const deficit = totalSafetyTarget - totalPool;
        if (deficit > 0) {
          scarceSkuCount += 1;
          totalSafetyDeficit += deficit;
          allocationMode = 'Scarce Pool (Proportional Safety)';
          issues.push({
            severity: totalPool < totalSafetyTarget * 0.75 ? 'critical' : 'warning',
            itemKey: sku,
            scope: `${rows.length} Locations`,
            issue: `Total pool (${totalPool} units) falls ${deficit} units short of ${safetyDays}-day safety target (${totalSafetyTarget} units).`,
            impact: 'Cannot fill minimum safety floors across all warehouses; Phase 2 demand pool is 0.',
            fixApplied: `Proportionally apportioned ${totalPool} units across locations via largest-remainder rounding (exact sum = ${totalPool}).`,
          });
        }
      } else {
        phase1 = [...safetyTargets];
        const remaining = totalPool - totalSafetyTarget;
        phase2 = allocateLargestRemainder(
          remaining,
          rows.map((r) => r.dailySales),
        );
      }

      const finals = phase1.map((p1, idx) => p1 + phase2[idx]);

      rows.forEach((r, idx) => {
        const finalAlloc = finals[idx];
        const safetyTarget = safetyTargets[idx];
        const netChange = finalAlloc - r.currentStock;
        const coverAfter =
          r.dailySales > 0 ? Number((finalAlloc / r.dailySales).toFixed(1)) : 999;

        if (r.currentStock < safetyTarget && totalPool >= totalSafetyTarget) {
          issues.push({
            severity: r.currentStock < safetyTarget * 0.5 ? 'critical' : 'warning',
            itemKey: `${sku} @ ${r.location}`,
            scope: 'Warehouse Imbalance',
            issue: `Current stock (${r.currentStock}) is below ${safetyDays}-day safety floor (${safetyTarget} units) while SKU pool holds ${totalPool}.`,
            impact: `${r.location} risks localized stockouts and cross-zone shipping splits.`,
            fixApplied: `Allocate +${netChange} units to ${r.location} (target ${finalAlloc} units, ${coverAfter}d cover).`,
          });
        }

        exportRows.push({
          SKU: sku,
          Location: r.location,
          'Daily Sales': r.dailySales,
          'Lead Time Days': r.leadTimeDays,
          'Current Stock': r.currentStock,
          'Incoming Pool': maxIncoming,
          'Total SKU Pool': totalPool,
          'Safety Target Units': safetyTarget,
          'Phase 1 Safety Alloc': phase1[idx],
          'Phase 2 Demand Alloc': phase2[idx],
          'Final Allocated Qty': finalAlloc,
          'Net Change vs Current': netChange,
          'Days of Cover After': r.dailySales > 0 ? coverAfter : 'N/A',
          'Allocation Mode': allocationMode,
        });

        if (previewRows.length < 50) {
          previewRows.push([
            sku,
            r.location,
            r.currentStock,
            safetyTarget,
            phase1[idx],
            phase2[idx],
            finalAlloc,
            netChange > 0 ? `+${netChange}` : String(netChange),
          ]);
        }
      });
    }

    const riskLevel = resolveRiskLevel(issues);

    return {
      riskLevel,
      headline:
        scarceSkuCount > 0 || issues.length > 0
          ? `${skuGroups.size} SKUs allocated (${scarceSkuCount} scarce pools, ${totalSafetyDeficit} safety-unit deficit).`
          : `All ${skuGroups.size} SKUs are balanced across ${exportRows.length} location nodes.`,
      summary: `Executed two-phase allocation (${safetyDays}-day safety floor + sales-weighted largest-remainder split) across ${exportRows.length} location rows, preserving exact integer SKU pools totaling ${formatNumber(totalPoolAllocated)} units.`,
      summaryMetrics: [
        {
          label: 'SKUs Allocated',
          value: formatNumber(skuGroups.size),
          subtext: `${exportRows.length} warehouse lines`,
          tone: 'neutral',
        },
        {
          label: 'Exact Units Allocated',
          value: formatNumber(totalPoolAllocated),
          subtext: 'Zero rounding drift',
          tone: 'success',
        },
        {
          label: 'Safety Floor Deficit',
          value: `${formatNumber(totalSafetyDeficit)} units`,
          subtext: `${scarceSkuCount} scarce SKUs`,
          tone: totalSafetyDeficit > 0 ? 'danger' : 'success',
        },
        {
          label: 'Rebalance Alerts',
          value: formatNumber(issues.length),
          subtext: `${safetyDays}-day safety threshold`,
          tone: issues.length > 0 ? 'warning' : 'success',
        },
      ],
      issues,
      tablePreview: {
        title: 'Two-Phase Multi-Location Allocation Plan',
        headers: [
          'SKU',
          'Location',
          'Current',
          'Safety Floor',
          'Phase 1',
          'Phase 2',
          'Final Alloc',
          'Net Transfer',
        ],
        rows: previewRows,
      },
      downloadableCsv: makeCsvFile(
        'multi-location-allocation.csv',
        'Download Multi-Location Allocation CSV',
        exportHeaders,
        exportRows,
      ),
      stockGuardHook: {
        riskBadge:
          issues.length > 0
            ? `${issues.length} Warehouse Allocation Imbalances`
            : 'Multi-Location Inventory Integrity',
        headline: 'Protect Multi-Location Inventory Splits From Webhook Drift & Wipeouts',
        body: 'Routing stock across NJ, LA, and TX warehouses amplifies CSV upload mistakes. StockGuard delivers Multi-Location Move Restock, a 20% Zero-Out Circuit Breaker, and 1-Click Rollback—preview safely with our $0 Sandbox Plan Forever (Starter $19 · Growth $39 · Pro $79/mo).',
        featureHighlight: 'Multi-Location Move Restock · 20% Circuit Breaker · $0 Sandbox Forever',
      },
    };
  },
  seo: {
    painPointHeadline: 'Why Equal Warehouse Splits Starve Your Fastest Fulfillment Node',
    painPointParagraphs: [
      'When an inbound purchase order arrives at port, splitting units evenly across East, Central, and West Shopify locations looks tidy on paper—until your East Coast fulfillment hub sells out in four days while the West Coast sits on six weeks of stagnant stock. Even worse, naive percentage rounding in Excel routinely creates fractional units that leave your total allocated quantity short by 1 or 2 units per SKU.',
      'Localized stockouts force Shopify order routing to fall back to distant warehouses, eating $4 to $9 per shipment in cross-zone parcel surcharges and delaying delivery promises. Meanwhile, tying safety stock uniformly across regions fails to respect different daily sell-through speeds.',
      'This allocator uses a two-phase math model: Phase 1 protects every location with ceil(Daily Sales * Safety Days) using proportional apportionment if stock is scarce, and Phase 2 distributes remaining units by daily demand share via largest-remainder rounding so the sum of every warehouse strictly equals your exact physical pool.',
    ],
    howToSteps: [
      {
        title: 'Export Multi-Location Inventory & Sales',
        description:
          'Combine Shopify location inventory balances with trailing daily unit sales and any incoming PO pool into one CSV.',
      },
      {
        title: 'Set Minimum Safety Coverage Days',
        description:
          'Choose how many days of safety coverage (typically 3–7 days) each active fulfillment location must protect before splitting surplus stock.',
      },
      {
        title: 'Review Imbalances & Scarce Pools',
        description:
          'Spot warehouses currently below their safety floor and inspect SKUs where total available + incoming supply cannot cover network safety targets.',
      },
      {
        title: 'Download Integer-Exact Transfer CSV',
        description:
          'Export the Multi-Location Allocation CSV with Phase 1, Phase 2, and Net Transfer quantities guaranteed to sum exactly to each SKU pool.',
      },
    ],
    technicalNotes: [
      'Total SKU pool sums Current Stock across all listed locations plus max(Incoming Pool) per SKU so repeated incoming PO cells are never double-counted.',
      'Phase 1 safety target per warehouse is Math.ceil(Daily Sales * Safety Days); scarce pools apportion proportionally via Hamilton largest-remainder integer rounding.',
      'Phase 2 excess units (Total Pool - Total Safety Target) are allocated strictly in proportion to Daily Sales share using largest-remainder rounding.',
      'Sum preservation invariant: for every SKU, sum(Final Allocated Qty) === sum(Current Stock) + max(Incoming Pool) with zero fractional drift.',
    ],
    faqs: [
      {
        question: 'Why does the allocator take max(Incoming Pool) instead of summing Incoming Pool?',
        answer:
          'Merchants typically paste the same inbound shipment quantity across every location row of a SKU. Taking max(Incoming Pool) prevents accidentally multiplying a single incoming PO by the number of warehouses.',
      },
      {
        question: 'What is largest-remainder (Hamilton) integer rounding?',
        answer:
          'Instead of rounding each warehouse share independently—which can add or lose units—largest-remainder assigns integer floors first and awards leftover units one by one to the largest fractional remainders so the total strictly matches your pool.',
      },
      {
        question: 'What happens when a SKU has scarce stock below its Phase 1 safety target?',
        answer:
          'Phase 2 gets 0 units, a shortage diagnostic is raised, and the scarce pool is apportioned proportionally to each warehouse’s safety target using largest-remainder rounding.',
      },
      {
        question: 'Can StockGuard help protect multi-location Shopify stock updates?',
        answer:
          'Yes. StockGuard monitors multi-location inventory changes with Multi-Location Move Restock, a 20% Zero-Out Circuit Breaker, and 1-Click Rollback—starting on a $0 Sandbox Plan Forever.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Plus Community',
      'r/FulfillmentByAmazon & 3PL Groups',
      'r/ecommerce',
    ],
    searchTriggers: [
      'shopify split inventory across warehouses',
      'multi location safety stock formula shopify',
      'rebalance stock between 3pl locations',
      'east west warehouse inventory allocation calculator',
    ],
    threadArchetype: 'Merchant expanded to a 2nd/3rd 3PL location and keeps running out in one zone',
    replyTemplate:
      `Splitting incoming POs 50/50 across warehouses almost always starves your higher-velocity coast while leaving dead stock in the slower node.\n\nI'd run your SKU velocity and current location balances through this free Multi-Location Safety Stock Allocator: ${SITE_URL}/tools/multi-location-safety-stock-allocator/\n\nIt allocates a \`ceil(daily_sales * safety_days)\` safety floor per warehouse first, then splits the surplus by daily sales share using largest-remainder integer rounding so every unit adds up cleanly.\n\nIf you're also dealing with Shopify location moves and sync glitches across those warehouses, StockGuard includes Multi-Location Move Restock on a $0 Sandbox Plan Forever so you can dry-run it safely.`,
  },
};

// ---------------------------------------------------------------------------
// Tool 14: Fulfillment Location Move Impact Calculator
// ---------------------------------------------------------------------------

const fulfillmentMoveTool: ToolDefinition = {
  slug: 'fulfillment-location-move-impact-calculator',
  category: 'bundles-multilocation',
  shortName: 'Fulfillment Move Impact',
  title: 'Shopify Fulfillment Location Move Impact & Drift Calculator',
  seoTitle: 'Shopify fulfillment_orders/moved Inventory Drift Calculator | StockGuard',
  metaDescription:
    'Audit Shopify fulfillment_orders/moved webhook events for un-restocked origin warehouses, double deductions, and target oversells. Export reconciliation CSVs.',
  h1: 'Shopify Fulfillment Location Move Impact & Drift Calculator',
  subtitle:
    'Trace expected Orig and Target warehouse balances across Shopify fulfillment_orders/moved events to catch ghost deductions, un-restocked origin nodes, and target oversells.',
  badge: 'Webhook Ledger Audit',
  inputs: [
    {
      id: 'moveEventsCsv',
      label: 'Fulfillment Move Events CSV',
      type: 'csv',
      rows: 8,
      placeholder:
        'Order, SKU, Qty, Original Location, Target Location, Orig Available Before, Target Available Before, Actual Orig Available After, Actual Target Available After',
      helperText:
        'Include Order, SKU, Qty, Original/Target Locations, Before Available, and Actual After Available.',
    },
    {
      id: 'assumeOrigWasCommitted',
      label: 'Origin Commitment Assumption Before Move',
      type: 'select',
      defaultValue: 'restock_orig',
      options: [
        {
          label: 'Yes: Orig inventory was already committed/deducted (Restock +Qty)',
          value: 'restock_orig',
        },
        {
          label: 'No: Move uncommitted available stock (-Qty Orig, +0 Target net)',
          value: 'transfer_uncommitted',
        },
      ],
      helperText:
        'Shopify fulfillment orders normally commit at Origin before moving, requiring +Qty restock at Origin and -Qty deduction at Target.',
    },
  ],
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
  sampleData: {
    assumeOrigWasCommitted: 'restock_orig',
    moveEventsCsv: [
      'Order,SKU,Qty,Original Location,Target Location,Orig Available Before,Target Available Before,Actual Orig Available After,Actual Target Available After',
      'ORD-10421,JACKET-OLV-M,2,NJ-Warehouse,TX-Hub,10,8,10,6',
      'ORD-10422,PANTS-CHR-32,3,NJ-Warehouse,LA-West,15,12,18,12',
      'ORD-10423,BOOTS-TAN-10,1,TX-Hub,LA-West,5,0,4,-1',
      'ORD-10424,BELT-BRN-M,4,NJ-Warehouse,TX-Hub,20,30,24,26',
    ].join('\n'),
  },
  run(values) {
    const mode =
      strInput(values.assumeOrigWasCommitted, 'restock_orig') === 'transfer_uncommitted'
        ? 'transfer_uncommitted'
        : 'restock_orig';
    const parsed = parseCsv(strInput(values.moveEventsCsv));

    const exportHeaders = [
      'Order',
      'SKU',
      'Qty',
      'Original Location',
      'Target Location',
      'Orig Available Before',
      'Expected Orig After',
      'Actual Orig Available After',
      'Orig Reconciliation Adj',
      'Target Available Before',
      'Expected Target After',
      'Actual Target Available After',
      'Target Reconciliation Adj',
      'Net Network Drift',
      'Diagnostic Status',
    ];

    if (parsed.rows.length === 0) {
      return emptyCsvResult({
        headline: 'Fulfillment Move Events CSV is empty — paste move events to audit ledger drift.',
        summary:
          'Provide Shopify fulfillment_orders/moved event rows to verify origin restock and target deduction accuracy.',
        metricLabels: [
          'Move Events Audited',
          'Drifted Events',
          'Orig Drift Units',
          'Target Drift Units',
        ],
        itemKey: 'moveEventsCsv',
        issueMessage: 'No move event rows found in Fulfillment Move Events CSV.',
        fixApplied:
          'Include columns: Order, SKU, Qty, Original Location, Target Location, Orig Available Before, Target Available Before, Actual Orig Available After, Actual Target Available After.',
        filename: 'location-reconciliation-adjustments.csv',
        buttonLabel: 'Download Location Reconciliation Adjustment CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'Webhook Fulfillment Move Accuracy',
          headline: 'Auto-Restock Origin Warehouses on Every fulfillment_orders/moved Event',
          body: 'Custom ERP scripts silently forget to restock Origin warehouses when Shopify reroutes orders. StockGuard provides Multi-Location Move Restock plus 1-Click Rollback on a $0 Sandbox Plan Forever.',
          featureHighlight: 'Multi-Location Move Restock · 1-Click Rollback · $0 Sandbox',
        },
      });
    }

    const orderCol = findColumn(parsed.headers, ['Order', 'Order ID', 'Order Name']);
    const skuCol = findColumn(parsed.headers, ['SKU', 'Variant SKU']);
    const qtyCol = findColumn(parsed.headers, ['Qty', 'Quantity', 'Move Qty']);
    const origLocCol = findColumn(parsed.headers, ['Original Location', 'Orig Location', 'From Location']);
    const targetLocCol = findColumn(parsed.headers, ['Target Location', 'New Location', 'To Location']);
    const origBeforeCol = findColumn(parsed.headers, [
      'Orig Available Before',
      'Original Available Before',
      'Orig Before',
    ]);
    const targetBeforeCol = findColumn(parsed.headers, [
      'Target Available Before',
      'Target Before',
    ]);
    const origAfterCol = findColumn(parsed.headers, [
      'Actual Orig Available After',
      'Actual Original Available After',
      'Orig Available After',
      'Actual Orig After',
    ]);
    const targetAfterCol = findColumn(parsed.headers, [
      'Actual Target Available After',
      'Target Available After',
      'Actual Target After',
    ]);

    const issues: DiagnosticIssue[] = [];
    const exportRows: Record<string, string | number>[] = [];
    const previewRows: (string | number)[][] = [];

    let driftedEvents = 0;
    let absOrigDriftUnits = 0;
    let absTargetDriftUnits = 0;
    let auditedCount = 0;

    for (const row of parsed.rows) {
      const order = (orderCol ? row[orderCol] : '').trim() || `ROW-${auditedCount + 1}`;
      const sku = (skuCol ? row[skuCol] : '').trim();
      if (!sku) continue;

      auditedCount += 1;
      const qtyRes = parseNumberSafe(qtyCol ? row[qtyCol] : '');
      const origBeforeRes = parseNumberSafe(origBeforeCol ? row[origBeforeCol] : '');
      const targetBeforeRes = parseNumberSafe(targetBeforeCol ? row[targetBeforeCol] : '');
      const origAfterRes = parseNumberSafe(origAfterCol ? row[origAfterCol] : '');
      const targetAfterRes = parseNumberSafe(targetAfterCol ? row[targetAfterCol] : '');

      const origLoc = (origLocCol ? row[origLocCol] : '').trim() || 'Original';
      const targetLoc = (targetLocCol ? row[targetLocCol] : '').trim() || 'Target';

      if (origAfterRes.isNaLike || targetAfterRes.isNaLike) {
        issues.push({
          severity: 'warning',
          itemKey: `${order} (${sku})`,
          scope: 'Malformed After Balance',
          issue: `Missing or non-numeric Actual After balance (Orig: "${origAfterRes.rawTrimmed || 'blank'}", Target: "${targetAfterRes.rawTrimmed || 'blank'}").`,
          impact: 'Defaulted missing actual balance to Before value for drift inspection.',
          fixApplied: 'Provide numeric Actual Orig/Target Available After values for exact verification.',
        });
      }

      const qty = qtyRes.isNaLike || qtyRes.value === null ? 0 : Math.max(0, qtyRes.value);
      const origBefore = origBeforeRes.isNaLike || origBeforeRes.value === null ? 0 : origBeforeRes.value;
      const targetBefore =
        targetBeforeRes.isNaLike || targetBeforeRes.value === null ? 0 : targetBeforeRes.value;
      const actualOrigAfter =
        origAfterRes.isNaLike || origAfterRes.value === null ? origBefore : origAfterRes.value;
      const actualTargetAfter =
        targetAfterRes.isNaLike || targetAfterRes.value === null
          ? targetBefore
          : targetAfterRes.value;

      const expectedOrigAfter = mode === 'restock_orig' ? origBefore + qty : origBefore;
      const expectedTargetAfter = targetBefore - qty;

      const origReconcileAdj = expectedOrigAfter - actualOrigAfter;
      const targetReconcileAdj = expectedTargetAfter - actualTargetAfter;
      const netNetworkDrift = -origReconcileAdj - targetReconcileAdj;

      const hasOrigDrift = origReconcileAdj !== 0;
      const hasTargetDrift = targetReconcileAdj !== 0;
      const targetOversold = expectedTargetAfter < 0 || actualTargetAfter < 0;

      const statusParts: string[] = [];

      if (hasOrigDrift) {
        absOrigDriftUnits += Math.abs(origReconcileAdj);
        const origLabel =
          origReconcileAdj > 0
            ? `Missing Orig Restock (+${origReconcileAdj} needed)`
            : `Orig Over-Restocked (${origReconcileAdj} adj)`;
        statusParts.push(origLabel);

        issues.push({
          severity: 'critical',
          itemKey: `${order} (${sku})`,
          scope: `Orig: ${origLoc}`,
          issue:
            origReconcileAdj > 0
              ? `Ghost deduction at ${origLoc}: Actual After (${actualOrigAfter}) missed expected ${expectedOrigAfter} (${origReconcileAdj} un-restocked).`
              : `Over-restock drift at ${origLoc}: Actual After (${actualOrigAfter}) vs expected ${expectedOrigAfter}.`,
          impact: `Leaves ${Math.abs(origReconcileAdj)} phantom units out of sync at ${origLoc}.`,
          fixApplied: `Apply ${origReconcileAdj > 0 ? `+${origReconcileAdj}` : origReconcileAdj} adjustment at ${origLoc}.`,
        });
      }

      if (hasTargetDrift) {
        absTargetDriftUnits += Math.abs(targetReconcileAdj);
        const targetLabel =
          targetReconcileAdj < 0
            ? `Un-deducted Target (${targetReconcileAdj} adj)`
            : `Target Double-Deducted (+${targetReconcileAdj} adj)`;
        statusParts.push(targetLabel);

        issues.push({
          severity: 'critical',
          itemKey: `${order} (${sku})`,
          scope: `Target: ${targetLoc}`,
          issue:
            targetReconcileAdj < 0
              ? `Missing deduction at ${targetLoc}: Actual After (${actualTargetAfter}) remained above expected ${expectedTargetAfter} (+${Math.abs(targetReconcileAdj)} oversell exposure).`
              : `Over-deduction at ${targetLoc}: Actual After (${actualTargetAfter}) dropped below expected ${expectedTargetAfter}.`,
          impact: `Target location ${targetLoc} will oversell or under-report by ${Math.abs(targetReconcileAdj)} units.`,
          fixApplied: `Apply ${targetReconcileAdj > 0 ? `+${targetReconcileAdj}` : targetReconcileAdj} adjustment at ${targetLoc}.`,
        });
      }

      if (targetOversold) {
        statusParts.push('Target Negative Balance');
        issues.push({
          severity: 'warning',
          itemKey: `${order} (${sku})`,
          scope: `Target: ${targetLoc}`,
          issue: `Routing ${qty} units to ${targetLoc} pushed balance negative (${actualTargetAfter}).`,
          impact: 'Target warehouse lacked sufficient available stock to absorb the moved order.',
          fixApplied: 'Verify physical bin count or route order to an alternate fulfillment node.',
        });
      }

      if (hasOrigDrift || hasTargetDrift || targetOversold) {
        driftedEvents += 1;
      }

      const diagnosticStatus = statusParts.length > 0 ? statusParts.join(' | ') : 'Reconciled (Exact)';

      exportRows.push({
        Order: order,
        SKU: sku,
        Qty: qty,
        'Original Location': origLoc,
        'Target Location': targetLoc,
        'Orig Available Before': origBefore,
        'Expected Orig After': expectedOrigAfter,
        'Actual Orig Available After': actualOrigAfter,
        'Orig Reconciliation Adj': origReconcileAdj,
        'Target Available Before': targetBefore,
        'Expected Target After': expectedTargetAfter,
        'Actual Target Available After': actualTargetAfter,
        'Target Reconciliation Adj': targetReconcileAdj,
        'Net Network Drift': netNetworkDrift,
        'Diagnostic Status': diagnosticStatus,
      });

      if (previewRows.length < 50) {
        previewRows.push([
          order,
          sku,
          qty,
          `${expectedOrigAfter} vs ${actualOrigAfter}`,
          origReconcileAdj > 0 ? `+${origReconcileAdj}` : String(origReconcileAdj),
          `${expectedTargetAfter} vs ${actualTargetAfter}`,
          targetReconcileAdj > 0 ? `+${targetReconcileAdj}` : String(targetReconcileAdj),
          diagnosticStatus,
        ]);
      }
    }

    if (auditedCount === 0) {
      return emptyCsvResult({
        headline: 'No valid move event rows found.',
        summary: 'Check that your CSV has SKU and Qty columns.',
        metricLabels: [
          'Move Events Audited',
          'Drifted Events',
          'Orig Drift Units',
          'Target Drift Units',
        ],
        itemKey: 'Headers',
        issueMessage: 'Could not find SKU rows in Move Events CSV.',
        fixApplied: 'Include valid SKU rows and rerun.',
        filename: 'location-reconciliation-adjustments.csv',
        buttonLabel: 'Download Location Reconciliation Adjustment CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'Webhook Fulfillment Move Accuracy',
          headline: 'Auto-Restock Origin Warehouses on Every fulfillment_orders/moved Event',
          body: 'StockGuard enforces Multi-Location Move Restock with 1-Click Rollback on a $0 Sandbox Plan Forever.',
          featureHighlight: 'Multi-Location Move Restock · $0 Sandbox Plan Forever',
        },
      });
    }

    const riskLevel = resolveRiskLevel(issues);

    return {
      riskLevel,
      headline:
        driftedEvents > 0
          ? `${driftedEvents} of ${auditedCount} fulfillment move events show inventory ledger drift.`
          : `All ${auditedCount} fulfillment move events match expected Shopify ledger math.`,
      summary: `Audited ${auditedCount} fulfillment_orders/moved events under "${mode === 'restock_orig' ? 'Restock Committed Origin (+Qty)' : 'Uncommitted Origin (0 Orig, -Qty Target)'}" mode. Detected ${absOrigDriftUnits} units of Origin drift and ${absTargetDriftUnits} units of Target drift.`,
      summaryMetrics: [
        {
          label: 'Moves Audited',
          value: formatNumber(auditedCount),
          subtext: mode === 'restock_orig' ? 'Origin restock (+Qty)' : 'Uncommitted Origin (+0)',
          tone: 'neutral',
        },
        {
          label: 'Drifted Events',
          value: formatNumber(driftedEvents),
          subtext: driftedEvents > 0 ? 'Ledger mismatches found' : 'Zero drift events',
          tone: driftedEvents > 0 ? 'danger' : 'success',
        },
        {
          label: 'Origin Drift Units',
          value: `${formatNumber(absOrigDriftUnits)} units`,
          subtext: 'Un-restocked / double-deducted',
          tone: absOrigDriftUnits > 0 ? 'danger' : 'success',
        },
        {
          label: 'Target Drift Units',
          value: `${formatNumber(absTargetDriftUnits)} units`,
          subtext: 'Missed / double target cuts',
          tone: absTargetDriftUnits > 0 ? 'danger' : 'success',
        },
      ],
      issues,
      tablePreview: {
        title: 'Fulfillment Move Ledger Reconciliation',
        headers: [
          'Order',
          'SKU',
          'Qty',
          'Orig Exp vs Act',
          'Orig Adj',
          'Target Exp vs Act',
          'Target Adj',
          'Status',
        ],
        rows: previewRows,
      },
      downloadableCsv: makeCsvFile(
        'location-reconciliation-adjustments.csv',
        'Download Location Reconciliation Adjustment CSV',
        exportHeaders,
        exportRows,
      ),
      stockGuardHook: {
        riskBadge:
          driftedEvents > 0
            ? `${absOrigDriftUnits + absTargetDriftUnits} Phantom Drift Units Found`
            : 'Webhook Move Protection Active',
        headline: 'Stop fulfillment_orders/moved Webhooks From Leaving Ghost Warehouse Deductions',
        body: 'When Shopify reroutes orders between 3PL nodes, missed restocks create silent ghost shrinkage. StockGuard handles Multi-Location Move Restock deterministically with 1-Click Rollback & Zero-Write Uninstall—try it on our $0 Sandbox Plan Forever (Starter $19 · Growth $39 · Pro $79/mo).',
        featureHighlight: 'Multi-Location Move Restock · 1-Click Rollback · $0 Sandbox',
      },
    };
  },
  seo: {
    painPointHeadline: 'Why Shopify fulfillment_orders/moved Webhooks Cause Ghost Inventory Shrinkage',
    painPointParagraphs: [
      'When Shopify order routing or a support agent reassigns a fulfillment order from Warehouse A to Warehouse B, Shopify emits a fulfillment_orders/moved webhook. In healthy setups, the committed reservation at Warehouse A is released (+Qty back into Available) while Warehouse B deducts (-Qty) from its Available stock.',
      'In multi-3PL and custom ERP integrations, half-implemented webhook handlers frequently apply the deduction on the Target warehouse while failing to restock the Original warehouse—or worse, deduct the Original warehouse a second time. Over a few dozen rerouted orders, phantom negative drift hides real sellable inventory at your primary hub while leaving the new target hub over-committed.',
      'This calculator models exact before-and-after warehouse expectations across every move event, isolates Origin vs. Target ledger drift unit-by-unit, flags negative target stockouts, and generates a Location Reconciliation Adjustment CSV ready for cycle-count repair.',
    ],
    howToSteps: [
      {
        title: 'Export Recent Fulfillment Move Logs',
        description:
          'Pull moved order IDs, SKUs, moved Qty, Origin/Target warehouse names, and before/after Available counts from Shopify or your middleware logs.',
      },
      {
        title: 'Select Origin Commitment State',
        description:
          'Choose whether Origin had already committed/deducted the order prior to the move (standard Shopify behavior requiring +Qty restock at Origin).',
      },
      {
        title: 'Inspect Ghost Deductions & Oversells',
        description:
          'Review critical diagnostics calling out un-restocked Origin warehouses, double deductions, and un-deducted Target oversells.',
      },
      {
        title: 'Download Reconciliation CSV',
        description:
          'Export exact +/- per-location inventory adjustments to bring every Shopify location back into mathematical parity.',
      },
    ],
    technicalNotes: [
      'When Origin inventory was already committed prior to move (restock_orig), expected Orig After = Orig Available Before + Qty and expected Target After = Target Available Before - Qty (zero net network change).',
      'When moving uncommitted inventory (transfer_uncommitted), expected Orig After = Orig Available Before and expected Target After = Target Available Before - Qty.',
      'Reconciliation Adjustment equals (Expected After - Actual After), giving the exact signed delta required in Shopify Inventory Adjustments to cure drift.',
      'Any Target After balance below 0 triggers an immediate oversell warning even when move arithmetic itself was applied consistently.',
    ],
    faqs: [
      {
        question: 'Why did my Original warehouse lose stock after an order moved to another 3PL?',
        answer:
          'Your ERP or 3PL connector likely consumed the order creation deduction at Origin but ignored or misprocessed the release/restock step during fulfillment_orders/moved.',
      },
      {
        question: 'What is Net Network Drift in the exported CSV?',
        answer:
          'Net Network Drift measures whether total inventory across Origin and Target drifted away from expected ledger conservation, signaling missing restocks or double deductions.',
      },
      {
        question: 'Should Target Available After ever go negative after a move?',
        answer:
          'It can in Shopify if Continue Selling or a forced move pushes an order to a warehouse with insufficient stock, which is why the calculator flags negative Target balances separately.',
      },
      {
        question: 'How does StockGuard eliminate fulfillment move drift automatically?',
        answer:
          'StockGuard includes Multi-Location Move Restock and immutable pre-sync snapshots with 1-Click Rollback—available to test immediately on the $0 Sandbox Plan Forever.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums (APIs & Webhooks)',
      'r/ShopifyDev',
      'r/ecommerce',
    ],
    searchTriggers: [
      'fulfillment_orders/moved inventory not restocked',
      'shopify change fulfillment location inventory bug',
      'ghost inventory deduction moved order shopify',
      'reconcile multi location move shopify',
    ],
    threadArchetype: 'Developer or ops lead notices inventory disappears whenever orders switch 3PL locations',
    replyTemplate:
      `That's a classic \`fulfillment_orders/moved\` ledger mismatch—either the middleware skips releasing the original location's commitment (+Qty) or applies a duplicate deduction on the target node.\n\nIf you want to pinpoint which orders drifted and generate exact per-warehouse reconciliation counts, drop your before/after event logs into this free calculator: ${SITE_URL}/tools/fulfillment-location-move-impact-calculator/\n\nIt diffs expected vs. actual balances on both Original and Target warehouses and exports a clean reconciliation CSV.\n\nFor ongoing protection, StockGuard has built-in Multi-Location Move Restock plus 1-Click Rollback, and you can test it on their $0 Sandbox Plan Forever without risking live stock.`,
  },
};

// ---------------------------------------------------------------------------
// Tool 15: Flash Sale Inventory Buffer Calculator
// ---------------------------------------------------------------------------

const flashSaleBufferTool: ToolDefinition = {
  slug: 'flash-sale-inventory-buffer-calculator',
  category: 'bundles-multilocation',
  shortName: 'Flash Sale Buffer Calc',
  title: 'Shopify Flash Sale & BFCM Checkout Race Buffer Calculator',
  seoTitle: 'Shopify Flash Sale Inventory Buffer & Checkout Race Calculator | StockGuard',
  metaDescription:
    'Calculate peak units/min, webhook + cart checkout race exposure, and safe published Shopify Available quantities for BFCM and limited drops.',
  h1: 'Shopify Flash Sale & BFCM Checkout Race Buffer Calculator',
  subtitle:
    'Reserve an exact race-window safety buffer before your drop goes live so concurrent Apple Pay, Shop Pay, and webhook delays never oversell limited inventory.',
  badge: 'BFCM Drop Protection',
  inputs: [
    {
      id: 'flashCsv',
      label: 'Flash Drop SKU & Velocity CSV',
      type: 'csv',
      rows: 7,
      placeholder:
        'SKU, On Hand, Normal Hourly Sales, Flash Multiplier, Price\nDROP-HOODIE-LIMITED, 35, 18, 20, 118.00',
      helperText:
        'Columns: SKU, On Hand, Normal Hourly Sales, Flash Multiplier, Price.',
    },
    {
      id: 'webhookDelaySec',
      label: 'Inventory Sync / Webhook Delay (Seconds)',
      type: 'number',
      defaultValue: 30,
      helperText:
        'Propagation delay across your ERP, bundle app, or multi-channel sync during peak traffic.',
    },
    {
      id: 'cartHoldMinutes',
      label: 'Concurrent Checkout Race Window (Minutes)',
      type: 'number',
      defaultValue: 5,
      helperText:
        'Minutes of simultaneous in-flight checkout / express wallet contention before orders finalize.',
    },
  ],
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
  sampleData: {
    webhookDelaySec: 30,
    cartHoldMinutes: 5,
    flashCsv: [
      'SKU,On Hand,Normal Hourly Sales,Flash Multiplier,Price',
      'DROP-HOODIE-LIMITED,35,18,20,118.00',
      'DROP-TEE-ARCHIVE,65,10,15,48.00',
      'DROP-TOTE-COLLAB,22,25,16,32.00',
      'DROP-SOCKS-CORE,800,3,4,18.00',
    ].join('\n'),
  },
  run(values) {
    const webhookDelaySec = numInput(values.webhookDelaySec, 30, 0, 3600);
    const cartHoldMinutes = numInput(values.cartHoldMinutes, 5, 0, 120);
    const parsed = parseCsv(strInput(values.flashCsv));

    const exportHeaders = [
      'SKU',
      'On Hand',
      'Normal Hourly Sales',
      'Flash Multiplier',
      'Price',
      'Peak Units Per Min',
      'Race Window Minutes',
      'Burst Exposure Units',
      'Recommended Buffer Units',
      'Safe Published Available Qty',
      'Buffer Share Pct',
      'At-Risk Drop Revenue',
      'Risk Status',
    ];

    if (parsed.rows.length === 0) {
      return emptyCsvResult({
        headline: 'Flash Sale CSV is empty — paste drop SKUs to compute checkout race buffers.',
        summary:
          'Provide SKU, On Hand, Normal Hourly Sales, Flash Multiplier, and Price to size safe BFCM launch buffers.',
        metricLabels: [
          'SKUs Evaluated',
          'Buffer Units Reserved',
          'Peak Velocity',
          'At-Risk Drop Revenue',
        ],
        itemKey: 'flashCsv',
        issueMessage: 'No SKU rows found in Flash Drop CSV.',
        fixApplied:
          'Include columns: SKU, On Hand, Normal Hourly Sales, Flash Multiplier, Price.',
        filename: 'flash-sale-buffer-plan.csv',
        buttonLabel: 'Download Flash Sale Buffer CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'BFCM Oversell & Wipeout Guard',
          headline: 'Protect High-Velocity Drops With Automated Rollback & Circuit Breakers',
          body: 'Don’t let an emergency BFCM CSV adjustment zero out your hero drop. StockGuard offers a 20% Zero-Out Circuit Breaker, 1-Click Rollback, and a $0 Sandbox Plan Forever.',
          featureHighlight: '20% Zero-Out Circuit Breaker · 1-Click Rollback · $0 Sandbox',
        },
      });
    }

    const skuCol = findColumn(parsed.headers, ['SKU', 'Variant SKU', 'Product SKU']);
    const onHandCol = findColumn(parsed.headers, [
      'On Hand',
      'Available',
      'Stock',
      'Qty',
      'Inventory',
    ]);
    const hourlyCol = findColumn(parsed.headers, [
      'Normal Hourly Sales',
      'Hourly Sales',
      'Normal Velocity',
      'Base Hourly Units',
    ]);
    const multCol = findColumn(parsed.headers, [
      'Flash Multiplier',
      'Multiplier',
      'Spike Multiplier',
      'Traffic Multiplier',
    ]);
    const priceCol = findColumn(parsed.headers, ['Price', 'Unit Price', 'Retail Price']);

    const raceWindowMinutes = webhookDelaySec / 60 + cartHoldMinutes;
    const issues: DiagnosticIssue[] = [];
    const exportRows: Record<string, string | number>[] = [];
    const previewRows: (string | number)[][] = [];

    let totalOnHand = 0;
    let totalBuffer = 0;
    let totalPeakPerMin = 0;
    let totalAtRiskRevenue = 0;

    for (const row of parsed.rows) {
      const sku = (skuCol ? row[skuCol] : '').trim();
      if (!sku) continue;

      const onHandRes = parseNumberSafe(onHandCol ? row[onHandCol] : '');
      const hourlyRes = parseNumberSafe(hourlyCol ? row[hourlyCol] : '');
      const multRes = parseNumberSafe(multCol ? row[multCol] : '');
      const priceRes = parseNumberSafe(priceCol ? row[priceCol] : '');

      const onHand = onHandRes.isNaLike || onHandRes.value === null ? 0 : Math.max(0, Math.floor(onHandRes.value));
      const normalHourly =
        hourlyRes.isNaLike || hourlyRes.value === null ? 0 : Math.max(0, hourlyRes.value);
      const multiplier =
        multRes.isNaLike || multRes.value === null ? 1 : Math.max(0, multRes.value);
      const price = priceRes.isNaLike || priceRes.value === null ? 0 : Math.max(0, priceRes.value);

      const peakUnitsPerMin = (normalHourly * multiplier) / 60;
      const burstExposure = peakUnitsPerMin * raceWindowMinutes;
      const recommendedBuffer = burstExposure > 0 ? Math.ceil(burstExposure) : 0;
      const safePublishedQty = Math.max(0, onHand - recommendedBuffer);
      const bufferSharePct = onHand > 0 ? Math.min(100, (recommendedBuffer / onHand) * 100) : 100;
      const atRiskUnits = Math.min(onHand, recommendedBuffer);
      const atRiskRev = atRiskUnits * price;

      totalOnHand += onHand;
      totalBuffer += recommendedBuffer;
      totalPeakPerMin += peakUnitsPerMin;
      totalAtRiskRevenue += atRiskRev;

      let status = 'Safe';
      if (onHand === 0 && peakUnitsPerMin > 0) {
        status = 'CRITICAL STOCKOUT';
        issues.push({
          severity: 'critical',
          itemKey: sku,
          scope: `${peakUnitsPerMin.toFixed(1)} units/min peak`,
          issue: `SKU starts flash drop with 0 On Hand while projected demand is ${peakUnitsPerMin.toFixed(1)} units/min.`,
          impact: 'Immediate dead-link / out-of-stock disappointment at launch.',
          fixApplied: 'Keep published qty at 0 or restock before drop.',
        });
      } else if (recommendedBuffer >= onHand && onHand > 0) {
        status = 'CRITICAL FULL EXPOSURE';
        issues.push({
          severity: 'critical',
          itemKey: sku,
          scope: `${raceWindowMinutes.toFixed(1)}m race window`,
          issue: `Burst exposure (${recommendedBuffer} units) meets or exceeds entire On Hand stock (${onHand} units).`,
          impact: `Full ${onHand}-unit allocation can oversell inside a single ${raceWindowMinutes.toFixed(1)}-minute checkout window (${formatCurrency(atRiskRev)} exposed).`,
          fixApplied: `Cap pre-drop published qty at ${safePublishedQty} or stage inventory in phased drops.`,
        });
      } else if (bufferSharePct >= 20) {
        status = 'High Exposure';
        issues.push({
          severity: bufferSharePct >= 50 ? 'critical' : 'warning',
          itemKey: sku,
          scope: `${bufferSharePct.toFixed(1)}% of On Hand`,
          issue: `Recommended ${recommendedBuffer}-unit buffer represents ${bufferSharePct.toFixed(1)}% of ${onHand} On Hand stock.`,
          impact: `Publishing full ${onHand} units exposes ${recommendedBuffer} checkout-race units (${formatCurrency(atRiskRev)} potential refunds/chargebacks).`,
          fixApplied: `Publish Safe Available Qty = ${safePublishedQty} (${onHand} - ${recommendedBuffer} buffer).`,
        });
      }

      exportRows.push({
        SKU: sku,
        'On Hand': onHand,
        'Normal Hourly Sales': normalHourly,
        'Flash Multiplier': multiplier,
        Price: price.toFixed(2),
        'Peak Units Per Min': Number(peakUnitsPerMin.toFixed(2)),
        'Race Window Minutes': Number(raceWindowMinutes.toFixed(2)),
        'Burst Exposure Units': Number(burstExposure.toFixed(2)),
        'Recommended Buffer Units': recommendedBuffer,
        'Safe Published Available Qty': safePublishedQty,
        'Buffer Share Pct': `${bufferSharePct.toFixed(1)}%`,
        'At-Risk Drop Revenue': atRiskRev.toFixed(2),
        'Risk Status': status,
      });

      if (previewRows.length < 50) {
        previewRows.push([
          sku,
          onHand,
          peakUnitsPerMin.toFixed(2),
          burstExposure.toFixed(1),
          recommendedBuffer,
          safePublishedQty,
          formatCurrency(atRiskRev),
          status,
        ]);
      }
    }

    if (exportRows.length === 0) {
      return emptyCsvResult({
        headline: 'No valid SKU rows found in Flash Sale CSV.',
        summary: 'Ensure your CSV contains SKU, On Hand, Normal Hourly Sales, Flash Multiplier, and Price columns.',
        metricLabels: [
          'SKUs Evaluated',
          'Buffer Units Reserved',
          'Peak Velocity',
          'At-Risk Drop Revenue',
        ],
        itemKey: 'Headers',
        issueMessage: 'Missing SKU rows.',
        fixApplied: 'Add valid SKU rows and rerun.',
        filename: 'flash-sale-buffer-plan.csv',
        buttonLabel: 'Download Flash Sale Buffer CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'BFCM Oversell & Wipeout Guard',
          headline: 'Protect High-Velocity Drops With Automated Rollback & Circuit Breakers',
          body: 'StockGuard offers a 20% Zero-Out Circuit Breaker, 1-Click Rollback, and a $0 Sandbox Plan Forever.',
          featureHighlight: '20% Zero-Out Circuit Breaker · $0 Sandbox Plan Forever',
        },
      });
    }

    const riskLevel = resolveRiskLevel(issues);

    return {
      riskLevel,
      headline:
        issues.length > 0
          ? `${issues.length} SKUs face checkout-race oversell risk (${formatCurrency(totalAtRiskRevenue)} exposed).`
          : `All ${exportRows.length} SKUs have low flash-sale race exposure (${formatNumber(totalBuffer)} total buffer units).`,
      summary: `Across ${exportRows.length} SKUs (${formatNumber(totalOnHand)} On Hand), a ${raceWindowMinutes.toFixed(1)}-minute sync + checkout race window requires reserving ${formatNumber(totalBuffer)} safety buffer units at ${totalPeakPerMin.toFixed(1)} peak units/min.`,
      summaryMetrics: [
        {
          label: 'SKUs Audited',
          value: formatNumber(exportRows.length),
          subtext: `${formatNumber(totalOnHand)} total On Hand`,
          tone: 'neutral',
        },
        {
          label: 'Safety Buffer Reserved',
          value: `${formatNumber(totalBuffer)} units`,
          subtext: `${raceWindowMinutes.toFixed(1)}m combined race window`,
          tone: issues.some((i) => i.severity === 'critical') ? 'danger' : 'warning',
        },
        {
          label: 'Combined Peak Rate',
          value: `${totalPeakPerMin.toFixed(1)} /min`,
          subtext: 'Units ordered per minute',
          tone: 'neutral',
        },
        {
          label: 'At-Risk Revenue',
          value: formatCurrency(totalAtRiskRevenue),
          subtext: 'Exposed during race window',
          tone: totalAtRiskRevenue > 0 && issues.length > 0 ? 'warning' : 'success',
        },
      ],
      issues,
      tablePreview: {
        title: 'Flash Sale Buffer & Safe Publish Quantities',
        headers: [
          'SKU',
          'On Hand',
          'Peak / Min',
          'Burst Exp',
          'Rec Buffer',
          'Safe Publish',
          'At-Risk Rev',
          'Status',
        ],
        rows: previewRows,
      },
      downloadableCsv: makeCsvFile(
        'flash-sale-buffer-plan.csv',
        'Download Flash Sale Buffer CSV',
        exportHeaders,
        exportRows,
      ),
      stockGuardHook: {
        riskBadge:
          issues.length > 0
            ? `${formatCurrency(totalAtRiskRevenue)} Flash Drop Exposure`
            : 'Pre-Drop Safeguards Ready',
        headline: 'Guard Emergency BFCM CSV Updates With 1-Click Rollback & Zero-Out Breakers',
        body: 'Manual last-minute BFCM CSV uploads are the #1 cause of live catalog wipeouts. StockGuard validates imports with a 20% Zero-Out Circuit Breaker, creates immutable pre-sync snapshots with 1-Click Rollback & Zero-Write Uninstall, and starts at $0 Sandbox Plan Forever (Starter $19 · Growth $39 · Pro $79/mo).',
        featureHighlight: '20% Zero-Out Circuit Breaker · 1-Click Rollback · $0 Sandbox',
      },
    };
  },
  seo: {
    painPointHeadline: 'Why Limited BFCM Drops Oversell Even When Your Shopify Inventory Says In Stock',
    painPointParagraphs: [
      'During an influencer campaign or Black Friday drop, hundreds of shoppers hit Shop Pay and Apple Pay Express within the same three-minute window. Meanwhile, external ERPs, bundle calculators, and third-party channel connectors introduce 15 to 60 seconds of webhook propagation lag—meaning your published Shopify Available balance trails true physical depletion.',
      'When your drop SKU only holds 35 to 65 units and sells at 5+ units per minute, publishing 100% of On Hand stock leaves zero margin for concurrent checkout races. Even a 5-minute window of overlapping checkouts can generate 15 to 30 unfulfillable orders, turning launch hype into expensive customer apologies and payment processor chargebacks.',
      'This calculator converts your baseline hourly run-rate and flash multiplier into Peak Units/Min, multiplies across your combined webhook and checkout race window, and outputs an exact Safe Published Available Qty (On Hand minus Recommended Buffer) ready to stage before launch.',
    ],
    howToSteps: [
      {
        title: 'Upload Drop SKU Velocity & Margin',
        description:
          'Paste each launch SKU with current physical On Hand stock, normal hourly velocity, expected flash multiplier, and unit retail price.',
      },
      {
        title: 'Configure Sync & Checkout Race Windows',
        description:
          'Set your app/ERP webhook delay in seconds plus the concurrent checkout completion window in minutes (default 30s + 5m).',
      },
      {
        title: 'Identify Critical Exposure SKUs',
        description:
          'Spot limited-run SKUs whose burst exposure consumes over 20%—or 100%—of available stock inside a single drop wave.',
      },
      {
        title: 'Publish Buffered Quantities Before Launch',
        description:
          'Download the Flash Sale Buffer CSV and stage Safe Published Available Qty first, releasing held buffer units manually once velocity cools.',
      },
    ],
    technicalNotes: [
      'Peak Units/Min = (Normal Hourly Sales * Flash Multiplier) / 60.',
      'Race Window Minutes = (Webhook Delay Seconds / 60) + Concurrent Checkout Race Window (Minutes).',
      'Recommended Safety Buffer = Math.ceil(Peak Units/Min * Race Window Minutes), and Safe Published Available Qty = Math.max(0, On Hand - Recommended Buffer).',
      'At-Risk Drop Revenue multiplies buffered race-exposure units (capped by On Hand) by Price so teams can prioritize VIP drops first.',
    ],
    faqs: [
      {
        question: 'Do I lose sales if I hold back a safety buffer during a flash sale?',
        answer:
          'No—you release any unpurchased buffer units 15–30 minutes after the initial traffic spike subsides, turning a risky oversell event into a clean second-chance sellout.',
      },
      {
        question: 'Why include both webhook delay and checkout window minutes?',
        answer:
          'Webhook delay captures backend sync latency between Shopify and your ERP or bundle app, while checkout race minutes capture shoppers simultaneously completing Express Checkouts before carts clear.',
      },
      {
        question: 'What if Recommended Buffer exceeds my On Hand quantity?',
        answer:
          'That warns you that demand can wipe out the entire drop in under five minutes. Consider running phased inventory releases or queue/password-gated drops.',
      },
      {
        question: 'How does StockGuard help during high-stakes BFCM inventory uploads?',
        answer:
          'If you upload buffered CSVs or adjust stock mid-sale, StockGuard’s 20% Zero-Out Circuit Breaker stops accidental wipeouts and provides 1-Click Rollback—try it free on the $0 Sandbox Plan Forever.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Plus Community',
      'r/ecommerce',
      'BFCM Merchant Slack Channels',
    ],
    searchTriggers: [
      'shopify oversold limited edition drop',
      'bfcm flash sale inventory buffer formula',
      'apple pay shop pay checkout oversell shopify',
      'how much safety stock before product drop',
    ],
    threadArchetype: 'Brand launched a hype drop or BFCM sale and oversold the last 20 units in 3 minutes',
    replyTemplate:
      `Express checkouts + webhook lag during a 15–20x drop spike almost always catch brands on the final 10–30 units if 100% of On Hand stock is published upfront.\n\nBefore your next drop, run your launch SKUs through this free Flash Sale Buffer Calculator: ${SITE_URL}/tools/flash-sale-inventory-buffer-calculator/\n\nIt calculates \`peak_units_per_min * (webhook_delay + checkout_window)\` and gives you a Safe Published Available Qty CSV so you can hold back a small cushion until the spike settles.\n\nIf you upload buffer CSVs during BFCM, StockGuard also adds a 20% Zero-Out Circuit Breaker and 1-Click Rollback with a $0 Sandbox Plan Forever.`,
  },
};

// ---------------------------------------------------------------------------
// Tool 16: Master/Child SKU Sync Ratio Calculator
// ---------------------------------------------------------------------------

const masterChildRatioTool: ToolDefinition = {
  slug: 'master-child-sku-sync-ratio-calculator',
  category: 'bundles-multilocation',
  shortName: 'Master/Child Pack Sync',
  title: 'Shopify Master/Child Case-Pack SKU Sync Ratio Calculator',
  seoTitle: 'Shopify Master/Child Case-Pack SKU Ratio & Over-Commit Calculator | StockGuard',
  metaDescription:
    'Calculate true available inventory for 1-pack, 3-pack, 6-pack, and 12-case Shopify variants from a single master SKU, and detect shared virtual pool over-commitment.',
  h1: 'Shopify Master/Child Case-Pack SKU Sync Ratio Calculator',
  subtitle:
    'Convert master bulk stock into safe 1-pack, 3-pack, 6-pack, and 12-case child quantities and expose virtual pool over-commitment across sibling pack sizes.',
  badge: 'Case-Pack Ratio Audit',
  inputs: [
    {
      id: 'packCsv',
      label: 'Master & Child Case-Pack CSV',
      type: 'csv',
      rows: 8,
      placeholder:
        'Master SKU, Master On Hand, Child SKU, Pack Size, Current Shopify Qty\nCOLD-BREW-CAN, 40, COLD-BREW-6PK, 6, 8',
      helperText:
        'Columns: Master SKU, Master On Hand, Child SKU, Pack Size, Current Shopify Qty.',
    },
    {
      id: 'masterBuffer',
      label: 'Master Pool Safety Buffer (Master Units)',
      type: 'number',
      defaultValue: 3,
      helperText:
        'Master units reserved before computing floor((MasterOnHand - Buffer) / PackSize).',
    },
  ],
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
  sampleData: {
    masterBuffer: 3,
    packCsv: [
      'Master SKU,Master On Hand,Child SKU,Pack Size,Current Shopify Qty',
      'COLD-BREW-CAN,40,COLD-BREW-1PK,1,40',
      'COLD-BREW-CAN,40,COLD-BREW-3PK,3,15',
      'COLD-BREW-CAN,40,COLD-BREW-6PK,6,8',
      'COLD-BREW-CAN,40,COLD-BREW-12CS,12,4',
      'PROTEIN-BAR-CHOC,25,PBAR-1PK,1,20',
      'PROTEIN-BAR-CHOC,25,PBAR-12CS,12,2',
      'MATCHA-SACHET-MASTER,100,MATCHA-1PK,1,37',
      'MATCHA-SACHET-MASTER,100,MATCHA-6PK,6,10',
    ].join('\n'),
  },
  run(values) {
    const masterBuffer = numInput(values.masterBuffer, 3, 0, 100000);
    const parsed = parseCsv(strInput(values.packCsv));

    const exportHeaders = [
      'Master SKU',
      'Master On Hand',
      'Master Buffer',
      'Usable Master Pool',
      'Child SKU',
      'Pack Size',
      'Current Shopify Qty',
      'True Child Available',
      'Child Sync Delta',
      'Current Master Units Committed',
      'Master Pool Committed Total',
      'Pool Over-Commit Units',
      'Status',
    ];

    if (parsed.rows.length === 0) {
      return emptyCsvResult({
        headline: 'Pack CSV is empty — paste Master/Child SKUs to compute case-pack ratios.',
        summary:
          'Provide Master SKU, Master On Hand, Child SKU, Pack Size, and Current Shopify Qty to audit pack conversions.',
        metricLabels: [
          'Master SKUs Audited',
          'Over-Listed Child SKUs',
          'Over-Committed Master Pools',
          'Excess Virtual Units',
        ],
        itemKey: 'packCsv',
        issueMessage: 'No rows found in Master & Child Case-Pack CSV.',
        fixApplied:
          'Include columns: Master SKU, Master On Hand, Child SKU, Pack Size, Current Shopify Qty.',
        filename: 'synced-child-skus.csv',
        buttonLabel: 'Download Synced Child SKU CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'Case-Pack & Bundle Pool Guard',
          headline: 'Sync Master Bulk Stock Across 1-Pack, 6-Pack & 12-Case SKUs Automatically',
          body: 'StockGuard enforces Shared-Component Bundle Sync with a 20% Zero-Out Circuit Breaker and 1-Click Rollback—try free forever on the $0 Sandbox Plan.',
          featureHighlight: 'Shared-Component Bundle Sync · $0 Sandbox Plan Forever',
        },
      });
    }

    const masterSkuCol = findColumn(parsed.headers, [
      'Master SKU',
      'Parent SKU',
      'Base SKU',
      'Bulk SKU',
    ]);
    const masterStockCol = findColumn(parsed.headers, [
      'Master On Hand',
      'Master Stock',
      'Master Available',
      'On Hand',
      'Pool Qty',
    ]);
    const childSkuCol = findColumn(parsed.headers, [
      'Child SKU',
      'Variant SKU',
      'Pack SKU',
    ]);
    const packCol = findColumn(parsed.headers, [
      'Pack Size',
      'Pack Qty',
      'Multiplier',
      'Ratio',
      'Units Per Pack',
    ]);
    const currentCol = findColumn(parsed.headers, [
      'Current Shopify Qty',
      'Current Qty',
      'Listed Qty',
      'Shopify Available',
      'Published Qty',
    ]);

    interface PackRow {
      masterSku: string;
      masterOnHand: number;
      childSku: string;
      packSize: number;
      currentQty: number;
      invalidPack: boolean;
    }

    const groups = new Map<string, PackRow[]>();
    const issues: DiagnosticIssue[] = [];

    for (const row of parsed.rows) {
      const masterSku = (masterSkuCol ? row[masterSkuCol] : '').trim();
      const childSku = (childSkuCol ? row[childSkuCol] : '').trim();
      if (!masterSku || !childSku) continue;

      const masterRes = parseNumberSafe(masterStockCol ? row[masterStockCol] : '');
      const packRes = parseNumberSafe(packCol ? row[packCol] : '');
      const currentRes = parseNumberSafe(currentCol ? row[currentCol] : '');

      const masterOnHand =
        masterRes.isNaLike || masterRes.value === null
          ? 0
          : Math.max(0, Math.floor(masterRes.value));
      const invalidPack =
        packRes.isNaLike || packRes.value === null || packRes.value <= 0;
      const packSize = invalidPack ? 1 : Math.floor(packRes.value!);
      const currentQty =
        currentRes.isNaLike || currentRes.value === null
          ? 0
          : Math.max(0, Math.floor(currentRes.value));

      if (invalidPack) {
        issues.push({
          severity: 'critical',
          itemKey: `${masterSku} -> ${childSku}`,
          scope: 'Pack Ratio',
          issue: `Invalid Pack Size ("${packRes.rawTrimmed || 'blank'}").`,
          impact: 'Division by zero or invalid ratio breaks child pack calculation.',
          fixApplied: 'Forced True Child Available to 0 until Pack Size >= 1 is supplied.',
        });
      }

      const list = groups.get(masterSku) ?? [];
      list.push({ masterSku, masterOnHand, childSku, packSize, currentQty, invalidPack });
      groups.set(masterSku, list);
    }

    if (groups.size === 0) {
      return emptyCsvResult({
        headline: 'Could not detect Master SKU and Child SKU columns.',
        summary: 'Ensure headers include Master SKU, Master On Hand, Child SKU, Pack Size, and Current Shopify Qty.',
        metricLabels: [
          'Master SKUs Audited',
          'Over-Listed Child SKUs',
          'Over-Committed Master Pools',
          'Excess Virtual Units',
        ],
        itemKey: 'Headers',
        issueMessage: 'Missing required Master SKU or Child SKU headers.',
        fixApplied: 'Align CSV headers with template.',
        filename: 'synced-child-skus.csv',
        buttonLabel: 'Download Synced Child SKU CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'Case-Pack & Bundle Pool Guard',
          headline: 'Sync Master Bulk Stock Across Pack Variants Without Over-Committing',
          body: 'StockGuard provides Shared-Component Bundle Sync and a $0 Sandbox Plan Forever.',
          featureHighlight: 'Shared-Component Bundle Sync · $0 Sandbox Plan Forever',
        },
      });
    }

    let overListedChildCount = 0;
    let overCommittedPools = 0;
    let excessVirtualUnits = 0;
    const exportRows: Record<string, string | number>[] = [];
    const previewRows: (string | number)[][] = [];

    for (const [masterSku, rows] of groups.entries()) {
      const masterOnHand = Math.min(...rows.map((r) => r.masterOnHand));
      const usableMaster = Math.max(0, masterOnHand - masterBuffer);
      const totalCommittedMasterUnits = rows.reduce(
        (sum, r) => sum + r.currentQty * r.packSize,
        0,
      );
      const poolOverCommit = Math.max(0, totalCommittedMasterUnits - masterOnHand);

      if (poolOverCommit > 0) {
        overCommittedPools += 1;
        excessVirtualUnits += poolOverCommit;
        const ratio = masterOnHand > 0 ? (totalCommittedMasterUnits / masterOnHand).toFixed(1) : '∞';
        issues.push({
          severity: 'critical',
          itemKey: masterSku,
          scope: `${rows.length} Pack Variants`,
          issue: `Shared virtual pool over-committed: ${rows.length} child SKUs expose ${totalCommittedMasterUnits} master units vs ${masterOnHand} physical Master On Hand (${ratio}x over-committed).`,
          impact: `${poolOverCommit} excess virtual master units can be purchased simultaneously across 1-pack/multi-pack listings.`,
          fixApplied: `Clamp over-listed child SKUs to True Child Available and enable shared-pool pack deduction.`,
        });
      }

      for (const r of rows) {
        const trueChildAvail = r.invalidPack ? 0 : Math.floor(usableMaster / r.packSize);
        const childDelta = trueChildAvail - r.currentQty;
        const rowMasterCommitted = r.currentQty * r.packSize;

        let status = poolOverCommit > 0 ? 'POOL OVER-COMMITTED' : 'OK';
        if (r.currentQty > trueChildAvail) {
          overListedChildCount += 1;
          const overBy = r.currentQty - trueChildAvail;
          status = `OVER-LISTED (-${overBy})`;
          issues.push({
            severity: 'critical',
            itemKey: r.childSku,
            scope: `Master: ${masterSku} (${r.packSize}x)`,
            issue: `Current Shopify Qty (${r.currentQty}) exceeds True Child Available (${trueChildAvail}) for ${r.packSize}-pack.`,
            impact: `Guaranteed oversell of ${overBy} packs (${overBy * r.packSize} master units) against ${masterOnHand} On Hand after ${masterBuffer}-unit buffer.`,
            fixApplied: `Clamp ${r.childSku} from ${r.currentQty} down to ${trueChildAvail}.`,
          });
        }

        exportRows.push({
          'Master SKU': masterSku,
          'Master On Hand': masterOnHand,
          'Master Buffer': masterBuffer,
          'Usable Master Pool': usableMaster,
          'Child SKU': r.childSku,
          'Pack Size': r.packSize,
          'Current Shopify Qty': r.currentQty,
          'True Child Available': trueChildAvail,
          'Child Sync Delta': childDelta,
          'Current Master Units Committed': rowMasterCommitted,
          'Master Pool Committed Total': totalCommittedMasterUnits,
          'Pool Over-Commit Units': poolOverCommit,
          Status: status,
        });

        if (previewRows.length < 50) {
          previewRows.push([
            masterSku,
            r.childSku,
            `${r.packSize}-pk`,
            masterOnHand,
            r.currentQty,
            trueChildAvail,
            childDelta > 0 ? `+${childDelta}` : String(childDelta),
            `${totalCommittedMasterUnits}/${masterOnHand}`,
            status,
          ]);
        }
      }
    }

    const riskLevel = resolveRiskLevel(issues);

    return {
      riskLevel,
      headline:
        overListedChildCount > 0 || overCommittedPools > 0
          ? `${overListedChildCount} child SKUs over-listed and ${overCommittedPools} master pools over-committed (${formatNumber(excessVirtualUnits)} excess virtual units).`
          : `All ${exportRows.length} child pack SKUs are safely within ${groups.size} master stock pools.`,
      summary: `Evaluated ${exportRows.length} pack variants across ${groups.size} master SKUs using Math.floor(max(0, MasterOnHand - ${masterBuffer}) / PackSize) and checked combined virtual commitment sum(CurrentQty * PackSize) <= MasterOnHand.`,
      summaryMetrics: [
        {
          label: 'Master SKUs Audited',
          value: formatNumber(groups.size),
          subtext: `${exportRows.length} child pack variants`,
          tone: 'neutral',
        },
        {
          label: 'Over-Listed Child SKUs',
          value: formatNumber(overListedChildCount),
          subtext: 'Exceed single-pack max',
          tone: overListedChildCount > 0 ? 'danger' : 'success',
        },
        {
          label: 'Over-Committed Pools',
          value: formatNumber(overCommittedPools),
          subtext: 'sum(Qty * Pack) > Master',
          tone: overCommittedPools > 0 ? 'danger' : 'success',
        },
        {
          label: 'Excess Virtual Units',
          value: `${formatNumber(excessVirtualUnits)} units`,
          subtext: `${masterBuffer}-unit master buffer`,
          tone: excessVirtualUnits > 0 ? 'danger' : 'success',
        },
      ],
      issues,
      tablePreview: {
        title: 'Master/Child Pack Ratio & Pool Audit',
        headers: [
          'Master SKU',
          'Child SKU',
          'Pack',
          'Master OH',
          'Listed',
          'True Max',
          'Delta',
          'Pool Used',
          'Status',
        ],
        rows: previewRows,
      },
      downloadableCsv: makeCsvFile(
        'synced-child-skus.csv',
        'Download Synced Child SKU CSV',
        exportHeaders,
        exportRows,
      ),
      stockGuardHook: {
        riskBadge:
          overCommittedPools > 0
            ? `${formatNumber(excessVirtualUnits)} Master Units Over-Committed`
            : 'Real-Time Master/Child Pack Sync',
        headline: 'Eliminate Case-Pack Virtual Over-Commitment Across 1x, 6x & 12x SKUs',
        body: 'When singles, 6-packs, and 12-cases all pull from one pallet, manual CSV sync exposes phantom multiples of the same stock. StockGuard delivers Shared-Component Bundle Sync, a 20% Zero-Out Circuit Breaker, and 1-Click Rollback—start on our $0 Sandbox Plan Forever (Starter $19 · Growth $39 · Pro $79/mo).',
        featureHighlight: 'Shared-Component Bundle Sync · 1-Click Rollback · $0 Sandbox',
      },
    };
  },
  seo: {
    painPointHeadline: 'How Selling 1-Packs, 6-Packs, and 12-Cases Quietly Over-Commits Your Master Stock',
    painPointParagraphs: [
      'Beverage, supplement, coffee, and CPG brands on Shopify frequently sell the same physical unit as a single item, a 3-pack, a 6-pack, and a wholesale 12-case. Because Shopify treats separate SKUs as independent inventory lines by default, merchants either manually update pack counts with spreadsheets or mirror the full master balance to every variant.',
      'Even when each child SKU looks conservative on its own, combined listings routinely expose 3x to 5x more master units than physically exist in the warehouse. If 40 cans sit on the shelf and Shopify lists 40 singles, 15 three-packs, 8 six-packs, and 4 twelve-cases, your store has silently committed 181 cans against 40 physical cans.',
      'This calculator computes exact True Child Available = floor(max(0, MasterOnHand - Buffer) / PackSize) for every case-pack variant AND checks whether sum(CurrentQty * PackSize) exceeds Master On Hand—giving you a clean Synced Child SKU CSV before orders collide.',
    ],
    howToSteps: [
      {
        title: 'Export Master & Child Pack Table',
        description:
          'List each Master SKU and its physical On Hand units alongside every Child SKU, its Pack Size multiplier, and current Shopify quantity.',
      },
      {
        title: 'Set Master Pool Safety Buffer',
        description:
          'Hold back 2–5 master units to absorb breakage, picking variance, and simultaneous multi-pack checkouts.',
      },
      {
        title: 'Audit Both Over-Listing & Pool Over-Commitment',
        description:
          'Review both individual child SKUs exceeding floor(usable / PackSize) and total master units committed across all pack listings.',
      },
      {
        title: 'Export Synced Child SKU CSV',
        description:
          'Download the corrected child variant quantities and ratios to realign your Shopify listings immediately.',
      },
    ],
    technicalNotes: [
      'True Child Available per pack variant = Math.floor(Math.max(0, MasterOnHand - MasterBuffer) / PackSize).',
      'Shared virtual pool commitment per Master SKU sums (Current Shopify Qty * Pack Size) across all sibling child SKUs and flags critical over-commitment whenever the total exceeds Master On Hand.',
      'Invalid or zero Pack Size entries are flagged as critical BOM errors and clamped to 0 sellable packs to prevent division-by-zero corruption.',
      'Pair high-velocity multi-pack launches with the Shared-Component Oversell Simulator to size dynamic burst buffers.',
    ],
    faqs: [
      {
        question: 'Why does a 12-case drop from 3 to 2 even when I only have 27 master units?',
        answer:
          'With a 3-unit master safety buffer, only 24 usable units remain. Floor(24 / 12) = 2 complete cases; 27 - 24 = 3 units stay protected for singles or shrinkage.',
      },
      {
        question: 'Can all child SKUs be healthy individually and still over-commit the master pool?',
        answer:
          'Yes! If you list 20 singles and two 12-cases against 25 master units, both look nearly safe independently, yet combined they expose 44 master units against 25 physical units.',
      },
      {
        question: 'Should I set Master Buffer to 0 for wholesale B2B-only cases?',
        answer:
          'You can set Master Buffer to 0 if B2B cases ship strictly from dedicated sealed pallets, though keeping at least 1–3 units buffered protects against damaged cases.',
      },
      {
        question: 'How does StockGuard automate master/child pack syncing?',
        answer:
          'StockGuard uses Shared-Component Bundle Sync to decrement the master pool proportionally whenever any 1-pack, 6-pack, or 12-case sells—available to dry-run on the $0 Sandbox Plan Forever.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums (Wholesale & B2B)',
      'r/ecommerce',
      'CPG Founders / Beverage Communities',
    ],
    searchTriggers: [
      'shopify single pack 6 pack 12 case same inventory',
      'master child sku ratio shopify',
      'case pack inventory sync calculator',
      'selling singles and cases from same stock shopify',
    ],
    threadArchetype: 'CPG brand selling singles, 6-packs, and cases wants master stock math checked',
    replyTemplate:
      `When you sell 1-packs, 3-packs, 6-packs, and 12-cases off the same master pallet, the sneaky trap isn't just the \`floor(usable / pack_size)\` formula—it's that listing max stock across all four variants simultaneously exposes 4x your physical stock.\n\nThis free Master/Child SKU Sync Ratio Calculator audits both checks at once: ${SITE_URL}/tools/master-child-sku-sync-ratio-calculator/\n\nIt calculates \`floor(max(0, master - buffer) / pack_size)\`, flags virtual pool over-commitment (\`sum(qty * pack) > master\`), and exports a Synced Child SKU CSV.\n\nIf you want real-time automated deductions across pack sizes without spreadsheets, StockGuard supports Shared-Component Bundle Sync with a $0 Sandbox Plan Forever.`,
  },
};

// ---------------------------------------------------------------------------
// Tool 17: Backorder & Restock ETA Date Generator
// ---------------------------------------------------------------------------

const backorderEtaTool: ToolDefinition = {
  slug: 'backorder-restock-eta-date-generator',
  category: 'bundles-multilocation',
  shortName: 'Restock ETA Generator',
  title: 'Shopify Backorder & Pre-Order Restock ETA Date Generator',
  seoTitle: 'Shopify Backorder Restock ETA & Metafield CSV Generator | StockGuard',
  metaDescription:
    'Compute exact UTC restock ETA dates from PO ship dates, production, transit, receiving, and delay buffers, skip weekends to Monday, and export Shopify Metafield CSVs.',
  h1: 'Shopify Backorder & Pre-Order Restock ETA Date Generator',
  subtitle:
    'Turn messy factory ship dates and multi-leg freight durations into exact weekday Restock ETA dates, storefront customer messages, and Shopify Metafield import CSVs.',
  badge: 'Pre-Order & Metafields',
  inputs: [
    {
      id: 'poCsv',
      label: 'Purchase Order & Lead Time CSV',
      type: 'csv',
      rows: 7,
      placeholder:
        'SKU, PO Ship Date, Production Days, Transit Days, Receiving Days, Buffer Pct\nDESK-WALNUT-60, 2026-05-01, 14, 18, 3, 15',
      helperText:
        'Columns: SKU, PO Ship Date (YYYY-MM-DD), Production Days, Transit Days, Receiving Days, Buffer Pct.',
    },
    {
      id: 'skipWeekends',
      label: 'Weekend Arrival Handling',
      type: 'select',
      defaultValue: 'yes',
      options: [
        { label: 'Advance Sat/Sun arrivals to Monday', value: 'yes' },
        { label: 'Calendar days only', value: 'no' },
      ],
      helperText:
        '3PL receiving docks rarely check in containers on Saturday or Sunday; advancing Sat (+2d) and Sun (+1d) prevents broken customer promises.',
    },
  ],
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
  sampleData: {
    skipWeekends: 'yes',
    poCsv: [
      'SKU,PO Ship Date,Production Days,Transit Days,Receiving Days,Buffer Pct',
      'DESK-WALNUT-60,2026-05-01,5,7,2,10',
      'CHAIR-MESH-PRO,2026-05-04,10,20,3,0',
      'LAMP-BRASS-ARC,05/19/2026,7,14,2,10',
      'MAT-WOOL-XL,2026-05-08,12,25,4,15',
    ].join('\n'),
  },
  run(values) {
    const skipWeekends =
      strInput(values.skipWeekends, 'yes') === 'no' ? 'no' : 'yes';
    const parsed = parseCsv(strInput(values.poCsv));

    const exportHeaders = [
      'SKU',
      'PO Ship Date',
      'Production Days',
      'Transit Days',
      'Receiving Days',
      'Buffer Pct',
      'Buffer Days',
      'Total Lead Days',
      'Raw ETA Date',
      'Weekend Shift Days',
      'Exact Restock ETA Date',
      'ETA Weekday',
      'Customer Backorder Message',
      'Metafield: custom.restock_eta',
      'Metafield: custom.backorder_notice',
    ];

    if (parsed.rows.length === 0) {
      return emptyCsvResult({
        headline: 'PO CSV is empty — paste purchase order dates to generate Restock ETAs.',
        summary:
          'Provide SKU, PO Ship Date (YYYY-MM-DD), Production Days, Transit Days, Receiving Days, and Buffer Pct.',
        metricLabels: [
          'PO Lines Processed',
          'Average Lead Days',
          'Weekend Shifts Applied',
          'Date / Buffer Errors',
        ],
        itemKey: 'poCsv',
        issueMessage: 'No PO rows found in Purchase Order CSV.',
        fixApplied:
          'Include columns: SKU, PO Ship Date, Production Days, Transit Days, Receiving Days, Buffer Pct.',
        filename: 'shopify-restock-eta-metafields.csv',
        buttonLabel: 'Download Shopify Metafield Import CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'Backorder & Pre-Order Accuracy',
          headline: 'Prevent Supplier Feed Glitches From Wiping Out Active Pre-Order Inventory',
          body: 'Running backorders means a bad supplier CSV can falsely zero out pre-sale allocations or overwrite warehouse counts. StockGuard protects imports with a 20% Zero-Out Circuit Breaker and 1-Click Rollback—start on our $0 Sandbox Plan Forever.',
          featureHighlight: '20% Zero-Out Circuit Breaker · 1-Click Rollback · $0 Sandbox',
        },
      });
    }

    const skuCol = findColumn(parsed.headers, ['SKU', 'Variant SKU', 'Product SKU']);
    const dateCol = findColumn(parsed.headers, [
      'PO Ship Date',
      'Ship Date',
      'PO Date',
      'Order Date',
    ]);
    const prodCol = findColumn(parsed.headers, ['Production Days', 'Production', 'Mfg Days']);
    const transitCol = findColumn(parsed.headers, ['Transit Days', 'Transit', 'Freight Days']);
    const recvCol = findColumn(parsed.headers, ['Receiving Days', 'Receiving', 'Dock Days']);
    const bufCol = findColumn(parsed.headers, ['Buffer Pct', 'Buffer %', 'Buffer']);

    const issues: DiagnosticIssue[] = [];
    const exportRows: Record<string, string | number>[] = [];
    const previewRows: (string | number)[][] = [];

    let validCount = 0;
    let totalLeadSum = 0;
    let weekendShifts = 0;
    let errorCount = 0;

    for (const row of parsed.rows) {
      const sku = (skuCol ? row[skuCol] : '').trim();
      if (!sku) continue;

      const rawDateStr = (dateCol ? row[dateCol] : '').trim();
      const shipDate = parseUtcIsoDate(rawDateStr);

      const prodRes = parseNumberSafe(prodCol ? row[prodCol] : '');
      const transitRes = parseNumberSafe(transitCol ? row[transitCol] : '');
      const recvRes = parseNumberSafe(recvCol ? row[recvCol] : '');
      const bufRes = parseNumberSafe(bufCol ? row[bufCol] : '');

      const prodDays =
        prodRes.isNaLike || prodRes.value === null ? 0 : Math.max(0, Math.round(prodRes.value));
      const transitDays =
        transitRes.isNaLike || transitRes.value === null
          ? 0
          : Math.max(0, Math.round(transitRes.value));
      const recvDays =
        recvRes.isNaLike || recvRes.value === null ? 0 : Math.max(0, Math.round(recvRes.value));
      const bufferPct =
        bufRes.isNaLike || bufRes.value === null ? 0 : Math.max(0, bufRes.value);

      if (!shipDate) {
        errorCount += 1;
        issues.push({
          severity: 'critical',
          itemKey: sku,
          scope: 'PO Ship Date',
          issue: `Invalid or non-ISO date "${rawDateStr || 'blank'}" (expected YYYY-MM-DD).`,
          impact: 'Ambiguous MM/DD vs DD/MM dates cannot produce a deterministic customer ETA.',
          fixApplied: 'Flagged row and withheld ETA output until formatted as YYYY-MM-DD.',
        });
        exportRows.push({
          SKU: sku,
          'PO Ship Date': rawDateStr,
          'Production Days': prodDays,
          'Transit Days': transitDays,
          'Receiving Days': recvDays,
          'Buffer Pct': bufferPct,
          'Buffer Days': '',
          'Total Lead Days': '',
          'Raw ETA Date': 'INVALID DATE',
          'Weekend Shift Days': 0,
          'Exact Restock ETA Date': 'INVALID DATE',
          'ETA Weekday': 'Invalid',
          'Customer Backorder Message': 'Restock date pending supplier confirmation.',
          'Metafield: custom.restock_eta': '',
          'Metafield: custom.backorder_notice': 'Restock date pending supplier confirmation.',
        });
        if (previewRows.length < 50) {
          previewRows.push([
            sku,
            rawDateStr || '(blank)',
            prodDays + transitDays + recvDays,
            'INVALID',
            'Fix YYYY-MM-DD',
            'Restock date pending supplier confirmation.',
          ]);
        }
        continue;
      }

      const baseTotal = prodDays + transitDays + recvDays;
      const bufferDays = Math.ceil((baseTotal * bufferPct) / 100);
      const totalDays = baseTotal + bufferDays;

      const rawEtaMs = shipDate.getTime() + totalDays * 86_400_000;
      const rawEtaDate = new Date(rawEtaMs);
      const rawEtaIso = formatUtcIsoDate(rawEtaDate);
      const rawDow = rawEtaDate.getUTCDay();

      let shiftDays = 0;
      if (skipWeekends === 'yes') {
        if (rawDow === 6) shiftDays = 2;
        else if (rawDow === 0) shiftDays = 1;
      } else if (rawDow === 6 || rawDow === 0) {
        issues.push({
          severity: 'warning',
          itemKey: sku,
          scope: WEEKDAY_NAMES[rawDow],
          issue: `ETA ${rawEtaIso} lands on a ${WEEKDAY_NAMES[rawDow]} with weekend skipping disabled.`,
          impact: 'Most 3PL receiving docks are closed on weekends, pushing real fulfillment to Monday.',
          fixApplied: 'Enable "Advance Sat/Sun arrivals to Monday" to avoid customer expectation drift.',
        });
      }

      if (shiftDays > 0) weekendShifts += 1;

      if (bufferPct === 0 && baseTotal >= 14) {
        errorCount += 1;
        issues.push({
          severity: 'warning',
          itemKey: sku,
          scope: `${baseTotal}d Lead Time`,
          issue: `Zero delay buffer (0%) on a ${baseTotal}-day production/freight PO.`,
          impact: 'Even a 2-day customs hold or port congestion will break your advertised storefront ship date.',
          fixApplied: 'Consider adding a 10%–15% transit contingency buffer.',
        });
      }

      const finalEtaDate = new Date(rawEtaMs + shiftDays * 86_400_000);
      const finalEtaIso = formatUtcIsoDate(finalEtaDate);
      const finalWeekday = WEEKDAY_NAMES[finalEtaDate.getUTCDay()];
      const customerMsg = `Backordered — Estimated dispatch by ${formatCustomerDate(finalEtaDate)} (${finalEtaIso}).`;

      validCount += 1;
      totalLeadSum += totalDays + shiftDays;

      exportRows.push({
        SKU: sku,
        'PO Ship Date': rawDateStr,
        'Production Days': prodDays,
        'Transit Days': transitDays,
        'Receiving Days': recvDays,
        'Buffer Pct': bufferPct,
        'Buffer Days': bufferDays,
        'Total Lead Days': totalDays,
        'Raw ETA Date': rawEtaIso,
        'Weekend Shift Days': shiftDays,
        'Exact Restock ETA Date': finalEtaIso,
        'ETA Weekday': finalWeekday,
        'Customer Backorder Message': customerMsg,
        'Metafield: custom.restock_eta': finalEtaIso,
        'Metafield: custom.backorder_notice': customerMsg,
      });

      if (previewRows.length < 50) {
        previewRows.push([
          sku,
          rawDateStr,
          totalDays,
          shiftDays > 0 ? `+${shiftDays}d (${finalWeekday})` : finalWeekday,
          finalEtaIso,
          customerMsg,
        ]);
      }
    }

    if (exportRows.length === 0) {
      return emptyCsvResult({
        headline: 'No valid SKU rows found in PO CSV.',
        summary: 'Ensure CSV headers include SKU and PO Ship Date.',
        metricLabels: [
          'PO Lines Processed',
          'Average Lead Days',
          'Weekend Shifts Applied',
          'Date / Buffer Errors',
        ],
        itemKey: 'Headers',
        issueMessage: 'No SKU rows parsed.',
        fixApplied: 'Add valid SKU and ISO PO Ship Date rows.',
        filename: 'shopify-restock-eta-metafields.csv',
        buttonLabel: 'Download Shopify Metafield Import CSV',
        templateHeaders: exportHeaders,
        stockGuardHook: {
          riskBadge: 'Backorder & Pre-Order Accuracy',
          headline: 'Protect Pre-Order SKUs From Bad Supplier CSV Overwrites',
          body: 'StockGuard protects Shopify inventory with a 20% Zero-Out Circuit Breaker and $0 Sandbox Plan Forever.',
          featureHighlight: '20% Zero-Out Circuit Breaker · $0 Sandbox Plan Forever',
        },
      });
    }

    const avgLead = validCount > 0 ? Math.round(totalLeadSum / validCount) : 0;
    const riskLevel = resolveRiskLevel(issues);

    return {
      riskLevel,
      headline:
        errorCount > 0 || issues.length > 0
          ? `${exportRows.length} PO lines processed with ${issues.length} date/buffer risks (${weekendShifts} weekend shifts to Monday).`
          : `Generated exact UTC Restock ETAs for ${validCount} PO lines (${weekendShifts} shifted from weekend to Monday).`,
      summary: `Computed UTC calendar lead days = Production + Transit + Receiving + ceil(sum * BufferPct / 100) across ${exportRows.length} SKUs. Ready for Shopify custom.restock_eta metafield import.`,
      summaryMetrics: [
        {
          label: 'PO Lines Processed',
          value: formatNumber(exportRows.length),
          subtext: `${validCount} valid ISO dates`,
          tone: 'neutral',
        },
        {
          label: 'Avg Total Lead Time',
          value: `${formatNumber(avgLead)} days`,
          subtext: 'Including buffer & dock shifts',
          tone: 'neutral',
        },
        {
          label: 'Weekend Shifts -> Mon',
          value: formatNumber(weekendShifts),
          subtext: skipWeekends === 'yes' ? 'Sat (+2d) / Sun (+1d) shifted' : 'Calendar only',
          tone: 'neutral',
        },
        {
          label: 'Date / Buffer Alerts',
          value: formatNumber(issues.length),
          subtext: issues.length > 0 ? 'Fix invalid dates / 0% buffers' : 'All POs verified',
          tone: issues.some((i) => i.severity === 'critical')
            ? 'danger'
            : issues.length > 0
              ? 'warning'
              : 'success',
        },
      ],
      issues,
      tablePreview: {
        title: 'Restock ETA & Storefront Backorder Preview',
        headers: [
          'SKU',
          'PO Ship Date',
          'Lead Days',
          'ETA Weekday',
          'Exact Restock ETA',
          'Customer Backorder Message',
        ],
        rows: previewRows,
      },
      downloadableCsv: makeCsvFile(
        'shopify-restock-eta-metafields.csv',
        'Download Shopify Metafield Import CSV',
        exportHeaders,
        exportRows,
      ),
      stockGuardHook: {
        riskBadge:
          issues.length > 0
            ? `${issues.length} Backorder ETA Risks Flagged`
            : 'Pre-Order Feed Protection',
        headline: 'Guard Active Backorder & Pre-Order Feeds With 1-Click Rollback',
        body: 'Supplier updates during long pre-order lead times often carry stale blanks or "N/A" counts that wipe out pre-sale stock. StockGuard enforces a 20% Zero-Out Circuit Breaker with 1-Click Rollback & Zero-Write Uninstall—try it on our $0 Sandbox Plan Forever (Starter $19 · Growth $39 · Pro $79/mo).',
        featureHighlight: '20% Zero-Out Circuit Breaker · 1-Click Rollback · $0 Sandbox',
      },
    };
  },
  seo: {
    painPointHeadline: 'Why Off-by-One Timezones and Weekend Dock Closures Break Shopify Pre-Order Promises',
    painPointParagraphs: [
      'When merchants calculate restock ETAs in local spreadsheet formulas, two silent failures constantly ambush customer expectations: timezone shifts flip ISO dates backward by a day when imported into Shopify metafields, and raw calendar additions land ETA dates on Saturdays or Sundays when your 3PL receiving dock is locked.',
      'Shipping delays also punish unbuffered freight schedules. Quoting raw Production + Transit + Receiving days with a 0% buffer leaves no cushion for customs inspection, port congestion, or weekend warehouse backlogs—driving support tickets and chargeback disputes the day after your quoted date passes.',
      'This generator parses every PO Ship Date strictly in UTC (YYYY-MM-DD), adds Production + Transit + Receiving plus a ceiling percentage buffer, automatically advances Saturday (+2 days) and Sunday (+1 day) arrivals to Monday, and outputs customer-ready backorder notices alongside Shopify Metafield Import columns.',
    ],
    howToSteps: [
      {
        title: 'Paste PO Ship Dates & Lead Components',
        description:
          'Provide SKU, ISO PO Ship Date (YYYY-MM-DD), Production Days, Transit Days, Receiving Days, and a contingency Buffer Pct.',
      },
      {
        title: 'Enable Weekend Dock Adjustment',
        description:
          'Keep "Advance Sat/Sun arrivals to Monday" selected so weekend arrivals never promise impossible Saturday/Sunday check-ins.',
      },
      {
        title: 'Fix Invalid Formats & Zero-Buffer POs',
        description:
          'Catch ambiguous MM/DD/YYYY dates or 0%-buffer ocean freight orders before pushing ETAs to your storefront.',
      },
      {
        title: 'Import Shopify Metafield CSV',
        description:
          'Download custom.restock_eta and custom.backorder_notice columns to display clean dynamic restock badges in your Shopify theme.',
      },
    ],
    technicalNotes: [
      'Dates are parsed strictly as YYYY-MM-DD in UTC (Date.UTC) and validated against calendar rollovers (rejecting invalid dates such as 2026-02-30).',
      'Total lead days = Production + Transit + Receiving + Math.ceil((Production + Transit + Receiving) * BufferPct / 100).',
      'When skipWeekends is enabled, Saturday ETA (UTC day 6) adds +2 days and Sunday ETA (UTC day 0) adds +1 day so final dates always fall Monday–Friday.',
      'Exports Matrixify / Shopify Metafield-compatible headers (Metafield: custom.restock_eta and Metafield: custom.backorder_notice).',
    ],
    faqs: [
      {
        question: 'Why does the generator require YYYY-MM-DD ISO dates?',
        answer:
          'MM/DD/YYYY vs DD/MM/YYYY formats are ambiguous across US and EU suppliers (05/04/2026 could mean May 4 or April 5), and Shopify date metafields natively require YYYY-MM-DD.',
      },
      {
        question: 'How does the weekend-to-Monday rule work?',
        answer:
          'If the buffered ETA lands on Saturday, it adds 2 days to Monday; if it lands on Sunday, it adds 1 day to Monday, ensuring receiving and dispatch promises match weekday 3PL operations.',
      },
      {
        question: 'Can I paste the exported backorder message directly into Shopify Liquid?',
        answer:
          'Yes! Bind {{ product.metafields.custom.backorder_notice }} or {{ variant.metafields.custom.restock_eta }} in your product template to display exact per-SKU ETAs.',
      },
      {
        question: 'How does StockGuard protect stores taking pre-orders and backorders?',
        answer:
          'StockGuard prevents unexpected supplier CSV drops from zeroing out active pre-order counts using a 20% Zero-Out Circuit Breaker and 1-Click Rollback—available on the $0 Sandbox Plan Forever.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums (Storefront & Metafields)',
      'r/ecommerce',
      'Shopify Theme & Pre-Order Groups',
    ],
    searchTriggers: [
      'shopify restock eta metafield csv',
      'calculate backorder ship date skip weekends excel',
      'shopify pre order dynamic eta message',
      'po lead time calculator weekday eta',
    ],
    threadArchetype: 'Merchant managing pre-orders wants dynamic restock dates in Shopify metafields',
    replyTemplate:
      `If you want exact \`YYYY-MM-DD\` ETA dates for Shopify metafields without Excel timezone quirks or Saturday/Sunday dock promises, check out this free Backorder Restock ETA Generator: ${SITE_URL}/tools/backorder-restock-eta-date-generator/\n\nIt parses PO dates strictly in UTC, adds Production + Transit + Receiving + \`ceil(base * buffer%)\`, bumps weekend arrivals to Monday, and exports \`custom.restock_eta\` + customer-ready message columns.\n\nIf you also sync supplier CSVs alongside pre-orders, StockGuard adds a 20% Zero-Out Circuit Breaker and 1-Click Rollback with a $0 Sandbox Plan Forever.`,
  },
};

// ---------------------------------------------------------------------------
// Tool 18: Zero-Out Circuit Breaker Threshold Tuner
// ---------------------------------------------------------------------------

const circuitBreakerTunerTool: ToolDefinition = {
  slug: 'zero-out-circuit-breaker-threshold-tuner',
  category: 'bundles-multilocation',
  shortName: 'Circuit Breaker Tuner',
  title: 'Shopify Zero-Out Circuit Breaker Threshold Tuner & Audit',
  seoTitle: 'Shopify Zero-Out Circuit Breaker Statistical Threshold Tuner | StockGuard',
  metaDescription:
    'Statistically tune your Shopify inventory sync Zero-Out Circuit Breaker threshold from catalog churn, compare vs StockGuard’s 20% default, and audit past feed crashes.',
  h1: 'Shopify Zero-Out Circuit Breaker Threshold Tuner & Audit',
  subtitle:
    'Model your catalog’s natural per-sync stockout rate (p & sigma) to tune a false-positive-free Circuit Breaker threshold, and test which historical supplier glitches would be BLOCKED vs PASSED.',
  badge: 'Zero-Out Statistical Tuner',
  inputs: [
    {
      id: 'totalActiveSkus',
      label: 'Total Active Tracked SKUs',
      type: 'number',
      defaultValue: 1200,
      helperText: 'Total active SKUs updated across your Shopify inventory feeds.',
    },
    {
      id: 'dailyNaturalStockouts',
      label: 'Natural Daily Stockouts (SKUs/Day)',
      type: 'number',
      defaultValue: 18,
      helperText:
        'Average number of SKUs that legitimately sell down to 0 units per day.',
    },
    {
      id: 'syncsPerDay',
      label: 'Supplier / ERP Syncs Per Day',
      type: 'number',
      defaultValue: 6,
      helperText: 'How many full or delta inventory syncs run every 24 hours.',
    },
    {
      id: 'falsePositiveTolerance',
      label: 'Circuit Breaker Sensitivity Mode',
      type: 'select',
      defaultValue: 'balanced',
      options: [
        { label: 'Balanced (Recommended: 3.5-sigma)', value: 'balanced' },
        { label: 'Strict Protection (Tighter threshold)', value: 'strict' },
        { label: 'High-Turnover Wholesale (Wider threshold)', value: 'relaxed' },
      ],
      helperText:
        'Balances fast interception of partial supplier drops against zero false-positive pauses.',
    },
    {
      id: 'historicalIncidentsCsv',
      label: 'Historical Sync Events & Incidents CSV (Optional)',
      type: 'csv',
      rows: 7,
      placeholder:
        'Date, Supplier, Zeroed SKUs, Feed SKUs, Notes\n2026-10-18, 3PL_Nightly_Feed, 198, 1200, Partial warehouse column drop',
      helperText:
        'Columns: Date, Supplier, Zeroed SKUs (or Zero-Out Pct), optional Feed SKUs, Notes.',
    },
  ],
  sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
  sampleData: {
    totalActiveSkus: 1200,
    dailyNaturalStockouts: 18,
    syncsPerDay: 6,
    falsePositiveTolerance: 'balanced',
    historicalIncidentsCsv: [
      'Date,Supplier,Zeroed SKUs,Feed SKUs,Notes',
      '2026-10-04,Supplier_CSV_Main,4,1200,Normal weekend flash sell-through',
      '2026-10-18,3PL_Nightly_Feed,198,1200,Partial warehouse column dropped',
      '2026-11-02,Dropship_EDI_Sync,540,1200,Supplier N/A string wipeout',
      '2026-11-19,ERP_Delta_Push,9,1200,Natural Monday restock transition',
    ].join('\n'),
  },
  run(values) {
    const totalActiveSkus = Math.max(1, Math.round(numInput(values.totalActiveSkus, 1200, 1, 10_000_000)));
    const dailyNaturalStockouts = Math.max(0, numInput(values.dailyNaturalStockouts, 18, 0, 10_000_000));
    const syncsPerDay = Math.max(1, numInput(values.syncsPerDay, 6, 1, 1440));
    const modeRaw = strInput(values.falsePositiveTolerance, 'balanced');
    const mode: 'strict' | 'balanced' | 'relaxed' =
      modeRaw === 'strict' || modeRaw === 'relaxed' ? modeRaw : 'balanced';

    const pRaw = dailyNaturalStockouts / (totalActiveSkus * syncsPerDay);
    const p = Math.min(1, Math.max(0, pRaw));
    const sigma = Math.sqrt((p * (1 - p)) / totalActiveSkus);

    const zByMode = { strict: 2.5, balanced: 3.5, relaxed: 5.0 } as const;
    const floorByMode = { strict: 5, balanced: 12, relaxed: 22 } as const;
    const headroomByMode = { strict: 1.0, balanced: 1.15, relaxed: 1.3 } as const;

    const z = zByMode[mode];
    const statisticalUpperPct = (p + z * sigma) * 100;
    const uncappedThreshold = Math.max(floorByMode[mode], statisticalUpperPct * headroomByMode[mode]);
    const recommendedThresholdPct = Math.round(Math.min(35, Math.max(5, uncappedThreshold)) * 10) / 10;
    const stockGuardDefaultPct = 20;
    const deltaVsDefault = Number((recommendedThresholdPct - stockGuardDefaultPct).toFixed(1));

    const parsed = parseCsv(strInput(values.historicalIncidentsCsv));
    const exportHeaders = [
      'Date',
      'Supplier',
      'Zeroed SKUs',
      'Feed SKUs',
      'Zero-Out Pct',
      'Recommended Threshold Pct',
      'StockGuard 20% Default',
      'Verdict (Tuned)',
      'Verdict (20% Default)',
      'Notes',
    ];

    const issues: DiagnosticIssue[] = [];
    const exportRows: Record<string, string | number>[] = [];
    const previewRows: (string | number)[][] = [];

    if (pRaw > 0.2) {
      issues.push({
        severity: 'warning',
        itemKey: 'Catalog Churn Rate',
        scope: `${(p * 100).toFixed(2)}% per sync`,
        issue: `Natural stockout rate (${(p * 100).toFixed(2)}% per sync) exceeds 20% StockGuard default.`,
        impact: 'Default 20% threshold may pause legitimate wholesale clearance syncs unless widened.',
        fixApplied: `Tuned threshold to ${recommendedThresholdPct}% (clamped safely <= 35%).`,
      });
    }

    let blockedTunedCount = 0;
    let blockedDefaultCount = 0;
    let passedCount = 0;

    if (parsed.rows.length > 0) {
      const dateCol = findColumn(parsed.headers, ['Date', 'Sync Date', 'Timestamp', 'Incident']);
      const supplierCol = findColumn(parsed.headers, ['Supplier', 'Feed', 'Source', 'Vendor']);
      const zeroedCol = findColumn(parsed.headers, [
        'Zeroed SKUs',
        'SKUs Zeroed',
        'SKUs Affected',
        'Affected SKUs',
        'Zero Count',
      ]);
      const scopeCol = findColumn(parsed.headers, [
        'Feed SKUs',
        'Total SKUs',
        'Total Active SKUs',
        'Scope SKUs',
      ]);
      const pctCol = findColumn(parsed.headers, [
        'Zero-Out Pct',
        'Drop Pct',
        'Zero Pct',
        'Pct Zeroed',
      ]);
      const notesCol = findColumn(parsed.headers, ['Notes', 'Root Cause', 'Cause', 'Reason']);

      for (let idx = 0; idx < parsed.rows.length; idx++) {
        const row = parsed.rows[idx];
        const dateVal = (dateCol ? row[dateCol] : '').trim() || `Sync #${idx + 1}`;
        const supplier = (supplierCol ? row[supplierCol] : '').trim() || 'Unknown Feed';
        const notes = (notesCol ? row[notesCol] : '').trim();

        const scopeRes = parseNumberSafe(scopeCol ? row[scopeCol] : '');
        const feedSkus =
          scopeRes.isNaLike || scopeRes.value === null || scopeRes.value <= 0
            ? totalActiveSkus
            : Math.round(scopeRes.value);

        const zeroedRes = parseNumberSafe(zeroedCol ? row[zeroedCol] : '');
        const pctRes = parseNumberSafe(pctCol ? row[pctCol] : '');

        if (zeroedRes.isNaLike && pctRes.isNaLike) {
          issues.push({
            severity: 'warning',
            itemKey: `${dateVal} (${supplier})`,
            scope: 'Malformed Incident Row',
            issue: `Missing or non-numeric Zeroed SKUs / Zero-Out Pct ("${zeroedRes.rawTrimmed || pctRes.rawTrimmed || 'blank'}").`,
            impact: 'Treated row as 0% drop; historical wipeout severity may be understated.',
            fixApplied: 'Supply numeric Zeroed SKUs or Zero-Out Pct to backtest accurately.',
          });
        }

        let zeroedSkus =
          zeroedRes.isNaLike || zeroedRes.value === null
            ? 0
            : Math.max(0, Math.round(zeroedRes.value));
        let dropPct =
          !pctRes.isNaLike && pctRes.value !== null
            ? Math.max(0, pctRes.value)
            : (zeroedSkus / Math.max(1, feedSkus)) * 100;

        if (zeroedRes.isNaLike && !pctRes.isNaLike && pctRes.value !== null) {
          zeroedSkus = Math.round((dropPct / 100) * feedSkus);
        }

        const dropPctRounded = Number(dropPct.toFixed(2));
        const verdictTuned = dropPct >= recommendedThresholdPct ? 'BLOCKED' : 'PASSED';
        const verdictDefault = dropPct >= stockGuardDefaultPct ? 'BLOCKED' : 'PASSED';

        if (verdictTuned === 'BLOCKED') blockedTunedCount += 1;
        else passedCount += 1;
        if (verdictDefault === 'BLOCKED') blockedDefaultCount += 1;

        if (verdictTuned === 'BLOCKED' && verdictDefault === 'PASSED') {
          issues.push({
            severity: 'warning',
            itemKey: `${dateVal} (${supplier})`,
            scope: `${dropPctRounded}% Drop`,
            issue: `Zero-out spike of ${dropPctRounded}% (${zeroedSkus}/${feedSkus} SKUs) slipped past 20% default, but is BLOCKED by tuned ${recommendedThresholdPct}% threshold.`,
            impact: `${zeroedSkus} active SKUs would have been silently zeroed out under a loose 20% rule.`,
            fixApplied: `Circuit breaker trips at ${recommendedThresholdPct}% and holds import for 1-click review.`,
          });
        } else if (verdictTuned === 'BLOCKED') {
          issues.push({
            severity: 'critical',
            itemKey: `${dateVal} (${supplier})`,
            scope: `${dropPctRounded}% Wipeout`,
            issue: `Supplier wipeout dropped ${zeroedSkus}/${feedSkus} SKUs (${dropPctRounded}%) — exceeds ${recommendedThresholdPct}% threshold.`,
            impact: `Blocked catastrophic catalog outage (${notes || 'unexpected bulk zero-out'}).`,
            fixApplied: `Sync paused automatically prior to Shopify mutation; pre-sync snapshot preserved.`,
          });
        } else if (verdictDefault === 'BLOCKED' && verdictTuned === 'PASSED') {
          issues.push({
            severity: 'info',
            itemKey: `${dateVal} (${supplier})`,
            scope: `${dropPctRounded}% Churn`,
            issue: `High-turnover sync (${dropPctRounded}%) would trip 20% default, but passes tuned ${recommendedThresholdPct}% policy.`,
            impact: 'Eliminates false-positive alerts during normal wholesale clearance batches.',
            fixApplied: `Permitted under ${mode} mode (${recommendedThresholdPct}% cap).`,
          });
        }

        exportRows.push({
          Date: dateVal,
          Supplier: supplier,
          'Zeroed SKUs': zeroedSkus,
          'Feed SKUs': feedSkus,
          'Zero-Out Pct': `${dropPctRounded}%`,
          'Recommended Threshold Pct': `${recommendedThresholdPct}%`,
          'StockGuard 20% Default': `${stockGuardDefaultPct}%`,
          'Verdict (Tuned)': verdictTuned,
          'Verdict (20% Default)': verdictDefault,
          Notes: notes,
        });

        if (previewRows.length < 50) {
          previewRows.push([
            dateVal,
            supplier,
            `${zeroedSkus} / ${feedSkus}`,
            `${dropPctRounded}%`,
            verdictTuned,
            verdictDefault,
            notes || '—',
          ]);
        }
      }
    }

    // Always append policy summary row if no historical incidents were provided so CSV is never empty
    if (exportRows.length === 0) {
      exportRows.push({
        Date: 'POLICY-BASELINE',
        Supplier: `${mode.toUpperCase()} (${z}-sigma)`,
        'Zeroed SKUs': Math.round(p * totalActiveSkus),
        'Feed SKUs': totalActiveSkus,
        'Zero-Out Pct': `${(p * 100).toFixed(3)}%`,
        'Recommended Threshold Pct': `${recommendedThresholdPct}%`,
        'StockGuard 20% Default': `${stockGuardDefaultPct}%`,
        'Verdict (Tuned)': 'PASSED',
        'Verdict (20% Default)': 'PASSED',
        Notes: `sigma=${sigma.toFixed(6)}; 3.5-sigma upper=${statisticalUpperPct.toFixed(2)}%`,
      });
      previewRows.push([
        'POLICY-BASELINE',
        `${mode.toUpperCase()} (${z}-sigma)`,
        `${Math.round(p * totalActiveSkus)} / ${totalActiveSkus}`,
        `${(p * 100).toFixed(3)}%`,
        'PASSED',
        'PASSED',
        'Natural baseline churn per sync',
      ]);
    }

    const riskLevel = resolveRiskLevel(issues);
    const defaultComparisonText =
      deltaVsDefault < 0
        ? `${Math.abs(deltaVsDefault)}% tighter than StockGuard's 20% default`
        : deltaVsDefault > 0
          ? `${deltaVsDefault}% wider than StockGuard's 20% default`
          : `Matches StockGuard's 20% default`;

    return {
      riskLevel,
      headline:
        blockedTunedCount > 0
          ? `Recommended ${recommendedThresholdPct}% Circuit Breaker blocks ${blockedTunedCount} of ${exportRows.length} historical feeds (${defaultComparisonText}).`
          : `Recommended Circuit Breaker threshold: ${recommendedThresholdPct}% (${defaultComparisonText}).`,
      summary: `Per-sync natural zero-out rate p = ${(p * 100).toFixed(3)}% (sigma = ${(sigma * 100).toFixed(3)}%). At ${z}-sigma (${mode}), ${recommendedThresholdPct}% protects ${formatNumber(totalActiveSkus)} active SKUs across ${syncsPerDay} daily syncs (${blockedDefaultCount} blocked at 20% default vs ${blockedTunedCount} at ${recommendedThresholdPct}%, ${passedCount} normal syncs passed).`,
      summaryMetrics: [
        {
          label: 'Recommended Threshold',
          value: `${recommendedThresholdPct}%`,
          subtext: defaultComparisonText,
          tone: recommendedThresholdPct < 20 ? 'warning' : 'success',
        },
        {
          label: 'Per-Sync Natural Rate (p)',
          value: `${(p * 100).toFixed(3)}%`,
          subtext: `sigma = ${(sigma * 100).toFixed(3)}% across ${formatNumber(totalActiveSkus)} SKUs`,
          tone: 'neutral',
        },
        {
          label: 'Statistical Upper Bound',
          value: `${statisticalUpperPct.toFixed(2)}%`,
          subtext: `${z}-sigma natural noise ceiling`,
          tone: 'neutral',
        },
        {
          label: 'Incidents Blocked',
          value: `${blockedTunedCount} / ${parsed.rows.length || 0}`,
          subtext:
            parsed.rows.length > 0
              ? `vs ${blockedDefaultCount} at 20% default`
              : 'Add incident CSV to backtest',
          tone: blockedTunedCount > 0 ? 'danger' : 'success',
        },
      ],
      issues,
      tablePreview: {
        title: 'Circuit Breaker Policy & Historical Sync Backtest',
        headers: [
          'Date',
          'Supplier / Feed',
          'Zeroed / Scope',
          'Drop %',
          `Tuned (${recommendedThresholdPct}%)`,
          'Default (20%)',
          'Notes',
        ],
        rows: previewRows,
      },
      downloadableCsv: makeCsvFile(
        'circuit-breaker-policy-audit.csv',
        'Download Policy & Incident Audit CSV',
        exportHeaders,
        exportRows,
      ),
      stockGuardHook: {
        riskBadge: `Tuned Breaker: ${recommendedThresholdPct}% (vs 20% Default)`,
        headline: `Enforce a ${recommendedThresholdPct}% Zero-Out Circuit Breaker Automatically on Every Import`,
        body: `StockGuard ships with a 20% Zero-Out Circuit Breaker out of the box—and lets you tune thresholds cleanly with immutable pre-sync snapshots, 1-Click Rollback & Zero-Write Uninstall. Backtest your supplier feeds risk-free on our $0 Sandbox Plan Forever (Starter $19 · Growth $39 · Pro $79/mo).`,
        featureHighlight: '20% Zero-Out Circuit Breaker · 1-Click Rollback · $0 Sandbox',
      },
    };
  },
  seo: {
    painPointHeadline: 'Why a Single Broken Supplier CSV Can Zero Out Half Your Shopify Catalog Overnight',
    painPointParagraphs: [
      'Automated supplier CSVs, SFTP drops, and 3PL nightly feeds fail in subtle ways: a missing warehouse tab, an unescaped semicolon, or a supplier changing "0" to "N/A" causes naive sync scripts to treat thousands of active SKUs as 0 available. By the time your team wakes up, Shopify has marked your top collections Sold Out and killed ad ROAS.',
      'Setting a blanket threshold blindly creates the opposite headache: too tight (like 1%) and normal Black Friday clearance sell-through trips false alarms; too loose (like 50%) and a single dropped warehouse column silently wipes out 200 SKUs before anyone notices.',
      'This tuner calculates your exact per-sync stockout probability p = dailyNaturalStockouts / (totalActiveSkus * syncsPerDay) and binomial standard deviation sigma, recommends a clamped 5%–35% Circuit Breaker threshold compared directly against StockGuard’s 20% default, and backtests your historical feed incidents.',
    ],
    howToSteps: [
      {
        title: 'Enter Catalog Size & Natural Daily Stockouts',
        description:
          'Provide your active tracked SKU count, typical SKUs hitting 0 stock per day from real sales, and how many syncs run daily.',
      },
      {
        title: 'Select Sensitivity Profile',
        description:
          'Choose Balanced (3.5-sigma), Strict Protection for stable catalogs, or High-Turnover Wholesale for clearance-heavy feeds.',
      },
      {
        title: 'Backtest Historical Feed Incidents',
        description:
          'Paste past supplier sync logs to see which wipeouts get BLOCKED and which natural sales runs get PASSED.',
      },
      {
        title: 'Export Policy & Audit Report',
        description:
          'Download the Threshold Policy & Incident Audit CSV to document your guardrail rule or configure StockGuard directly.',
      },
    ],
    technicalNotes: [
      'Per-sync natural zero-out probability: p = dailyNaturalStockouts / (totalActiveSkus * syncsPerDay), clamped cleanly to [0, 1].',
      'Standard deviation of sample proportion per sync: sigma = Math.sqrt(p * (1 - p) / totalActiveSkus).',
      'Recommended Circuit Breaker Threshold % combines mode sigma bounds (2.5σ / 3.5σ / 5.0σ) and operational guardrails, clamped between 5% and 35% and benchmarked against StockGuard’s 20% default.',
      'Historical incident evaluation flags partial drops (e.g. 16.5%) that pass a generic 20% cutoff yet are caught cleanly by tighter tuned thresholds.',
    ],
    faqs: [
      {
        question: 'Why does StockGuard default to a 20% Zero-Out Circuit Breaker?',
        answer:
          'For most DTC catalogs syncing multiple times daily, legitimate sell-through rarely zeros more than 0.2%–2% of SKUs in a single sync, whereas broken supplier files typically wipe out 20%–100%.',
      },
      {
        question: 'When should I tune tighter than 20% (down toward 10%–12%)?',
        answer:
          'If you carry 1,000+ SKUs across multiple suppliers—where a single vendor feed outage only affects 10%–18% of your total catalog—tightening your breaker catches vendor-specific wipeouts faster.',
      },
      {
        question: 'Why clamp the recommendation between 5% and 35%?',
        answer:
          'Below 5% risks false positives on active promotional weekends; above 35% allows partial warehouse outages to overwrite too many live SKUs before halting.',
      },
      {
        question: 'Can I test StockGuard’s Circuit Breaker on real supplier CSVs without modifying my store?',
        answer:
          'Yes! StockGuard’s $0 Sandbox Plan Forever lets you dry-run unlimited supplier imports and inspect blocked anomalies before enabling live writes (Starter $19 · Growth $39 · Pro $79/mo).',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums (Inventory CSV & Apps)',
      'r/ecommerce',
      'Dropship / 3PL Ops Slack Groups',
    ],
    searchTriggers: [
      'shopify csv import zeroed out inventory',
      'prevent supplier feed from setting stock to 0',
      'inventory sync circuit breaker threshold',
      'supplier csv n/a wiped out shopify stock',
    ],
    threadArchetype: 'Merchant woke up to 30% of their catalog set to 0 after a supplier feed glitch',
    replyTemplate:
      `That overnight supplier feed wipeout ("N/A" or dropped column turning hundreds of SKUs to 0) is brutal—especially when ads keep running to Sold Out pages.\n\nIf you want to set a mathematical cutoff instead of guessing, run your SKU count and daily stockout rate through this free Zero-Out Circuit Breaker Threshold Tuner: ${SITE_URL}/tools/zero-out-circuit-breaker-threshold-tuner/\n\nIt calculates your catalog's natural per-sync zero-out rate (\`p\`, \`sigma\`), compares a tuned 5%–35% breaker against a 20% baseline, and lets you backtest past supplier incidents.\n\nIf you want that circuit breaker running automatically on live imports with 1-Click Rollback, StockGuard has a 20% Zero-Out Circuit Breaker and a $0 Sandbox Plan Forever to dry-run imports first.`,
  },
};

// ---------------------------------------------------------------------------
// Exported Ordered Tool Array (Tools 11-18)
// ---------------------------------------------------------------------------

export const bundlesMultilocationTools: ToolDefinition[] = [
  bundleBottleneckTool,
  sharedComponentSimulatorTool,
  multiLocationAllocatorTool,
  fulfillmentMoveTool,
  flashSaleBufferTool,
  masterChildRatioTool,
  backorderEtaTool,
  circuitBreakerTunerTool,
];
