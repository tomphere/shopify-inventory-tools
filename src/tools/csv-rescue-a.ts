import {
  CsvDelimiter,
  detectDelimiter,
  formatNumber,
  isFormulaInjection,
  normalizeHeader,
  parseCsv,
  parseNumberSafe,
  repairMojibake,
  stringifyCsv,
  stripBom,
} from '@/lib/csv';
import { SITE_URL } from '@/lib/constants';
import type {
  DiagnosticIssue,
  SummaryMetric,
  ToolDefinition,
  ToolRunResult,
} from '@/lib/types';

// ---------------------------------------------------------------------------
// Shared internal helpers (local to csv-rescue-a)
// ---------------------------------------------------------------------------

function asString(val: string | number | undefined | null): string {
  if (val === undefined || val === null) return '';
  return String(val);
}

function asNumber(val: string | number | undefined | null, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const parsed = parseNumberSafe(val);
  return parsed.value !== null ? parsed.value : fallback;
}

/**
 * Finds a matching header while guarding against substring collisions such as
 * "Available" matching "Unavailable".
 */
function findSafeColumn(
  headers: string[],
  candidates: string[],
  excludeSubstrings: string[] = [],
): string | undefined {
  const normExcludes = excludeSubstrings.map(normalizeHeader);
  const normCandidates = candidates.map(normalizeHeader);

  for (const cand of normCandidates) {
    const exact = headers.find((h) => normalizeHeader(h) === cand);
    if (exact) return exact;
  }

  for (const cand of normCandidates) {
    const partial = headers.find((h) => {
      const nh = normalizeHeader(h);
      if (!nh.includes(cand)) return false;
      return !normExcludes.some((ex) => nh.includes(ex));
    });
    if (partial) return partial;
  }

  return undefined;
}

function findQtyColumns(headers: string[]): string[] {
  const qtyKeywords = [
    'available',
    'on_hand',
    'onhand',
    'variant_inventory_qty',
    'inventory_qty',
    'qty',
    'quantity',
    'stock',
    'incoming',
    'unavailable',
    'committed',
    'inventory',
  ];
  const excludeKeywords = [
    'price',
    'cost',
    'compare',
    'weight',
    'sku',
    'barcode',
    'gtin',
    'upc',
    'ean',
    'handle',
    'title',
    'location',
    'tracker',
    'policy',
    'hs_code',
    'coo',
  ];

  return headers.filter((h) => {
    const nh = normalizeHeader(h);
    if (!nh) return false;
    if (excludeKeywords.some((ex) => nh.includes(ex))) return false;
    return qtyKeywords.some((kw) => nh === kw || nh.includes(kw));
  });
}

function delimiterLabel(d: CsvDelimiter): string {
  switch (d) {
    case ',':
      return 'Comma (,)';
    case ';':
      return 'Semicolon (;)';
    case '\t':
      return 'Tab (\\t)';
    case '|':
      return 'Pipe (|)';
  }
}

function sanitizeFormulaCell(val: string): string {
  if (!val) return val;
  if (isFormulaInjection(val)) {
    return `'${val.trimStart()}`;
  }
  return val;
}

function toolUrl(slug: string): string {
  return `${SITE_URL}/tools/${slug}/`;
}

function emptyCsvResult(
  filename: string,
  buttonLabel: string,
  emptyHeaders: string[],
  headline: string,
  summary: string,
  metrics: [SummaryMetric, SummaryMetric, SummaryMetric, SummaryMetric],
  hook: ToolRunResult['stockGuardHook'],
  issueMessage?: string,
): ToolRunResult {
  return {
    riskLevel: issueMessage ? 'warning' : 'healthy',
    headline,
    summary,
    summaryMetrics: metrics,
    issues: issueMessage
      ? [
          {
            severity: 'warning',
            itemKey: 'CSV_INPUT',
            scope: 'Input Validation',
            issue: issueMessage,
            impact: 'No inventory rows could be audited or patched.',
            fixApplied: 'Paste a valid CSV with header and data rows, or load the sample data.',
          },
        ]
      : [],
    tablePreview: {
      title: 'Preview (No Data Rows)',
      headers: emptyHeaders,
      rows: [],
    },
    downloadableCsv: {
      filename,
      buttonLabel,
      content: stringifyCsv(emptyHeaders, []),
      mimeType: 'text/csv;charset=utf-8;',
    },
    stockGuardHook: hook,
  };
}

// ---------------------------------------------------------------------------
// Tool 1: shopify-csv-zero-stock-checker
// ---------------------------------------------------------------------------

interface StoreEntry {
  id: string;
  rowIndex: number;
  skuRaw: string;
  skuNorm: string;
  locationRaw: string;
  locationNorm: string;
  handle: string;
  currentQty: number | null;
  rawQtyStr: string;
}

function runZeroStockChecker(values: Record<string, string | number>): ToolRunResult {
  const currentRaw = asString(values.currentStoreCsv);
  const supplierRaw = asString(values.supplierCsv);
  const rawThreshold = asNumber(values.breakerThresholdPct, 20);
  const threshold = Math.max(0, Math.min(100, rawThreshold));

  const currentCsv = parseCsv(currentRaw);
  const supplierCsv = parseCsv(supplierRaw);

  const defaultHook: ToolRunResult['stockGuardHook'] = {
    riskBadge: '20% Zero-Out Circuit Breaker',
    headline: 'Automate This Exact Zero-Out Check on Every Supplier Sync',
    body: 'StockGuard compares every incoming supplier feed against a live Shopify inventory snapshot and trips a 20% Zero-Out Circuit Breaker automatically before "N/A" blanks or broken feeds wipe active SKUs to 0. Test any CSV risk-free on our $0 Sandbox Plan Forever (Starter $19 · Growth $39 · Pro $79/mo) with 1-Click Rollback & Zero-Write Uninstall.',
    featureHighlight:
      '$0 Sandbox Plan Forever · 20% Zero-Out Circuit Breaker · 1-Click Rollback & Zero-Write Uninstall',
  };

  if (currentCsv.rows.length === 0 || supplierCsv.rows.length === 0) {
    const missingWhich =
      currentCsv.rows.length === 0 && supplierCsv.rows.length === 0
        ? 'Both Current Store CSV and Supplier Feed CSV are empty.'
        : currentCsv.rows.length === 0
          ? 'Current Shopify Store Inventory CSV has no data rows.'
          : 'Incoming Supplier CSV has no data rows.';
    return emptyCsvResult(
      'safe-patched-shopify-inventory.csv',
      'Download Safe Patched Shopify CSV',
      ['Handle', 'SKU', 'Location', 'Available'],
      'Paste Both Store and Supplier CSVs to Run Zero-Out Diff',
      missingWhich,
      [
        { label: 'Zero-Out Exposure', value: '0.0%', subtext: '0 active SKUs audited', tone: 'neutral' },
        { label: 'N/A & Blank Coercions', value: '0', subtext: 'No feed rows parsed', tone: 'neutral' },
        { label: 'Explicit Zero-Outs', value: '0', subtext: 'Awaiting CSV input', tone: 'neutral' },
        { label: 'Circuit Breaker', value: 'STANDBY', subtext: `Threshold: ${threshold}%`, tone: 'neutral' },
      ],
      defaultHook,
      missingWhich,
    );
  }

  const curSkuCol = findSafeColumn(currentCsv.headers, ['Variant SKU', 'SKU', 'Item SKU', 'Product SKU']);
  const curLocCol = findSafeColumn(currentCsv.headers, ['Location', 'Location Name', 'Warehouse', 'Fulfillment Location']);
  const curQtyCol = findSafeColumn(
    currentCsv.headers,
    ['Available', 'On hand', 'Variant Inventory Qty', 'Qty', 'Quantity', 'Stock', 'Inventory'],
    ['unavailable', 'committed', 'incoming'],
  );
  const curHandleCol = findSafeColumn(currentCsv.headers, ['Handle', 'Title', 'Product Title', 'Name']);

  const supSkuCol = findSafeColumn(supplierCsv.headers, ['Variant SKU', 'SKU', 'Item SKU', 'Product SKU']);
  const supLocCol = findSafeColumn(supplierCsv.headers, ['Location', 'Location Name', 'Warehouse', 'Fulfillment Location']);
  const supQtyCol = findSafeColumn(
    supplierCsv.headers,
    ['Available', 'On hand', 'Qty', 'Quantity', 'Stock', 'Supplier Qty', 'Inventory', 'Variant Inventory Qty'],
    ['unavailable', 'committed', 'incoming'],
  );

  if (!curSkuCol || !curQtyCol || !supSkuCol || !supQtyCol) {
    const missingCols: string[] = [];
    if (!curSkuCol) missingCols.push('Store SKU');
    if (!curQtyCol) missingCols.push('Store Available/On hand/Qty');
    if (!supSkuCol) missingCols.push('Supplier SKU');
    if (!supQtyCol) missingCols.push('Supplier Available/Qty/Stock');
    return emptyCsvResult(
      'safe-patched-shopify-inventory.csv',
      'Download Safe Patched Shopify CSV',
      currentCsv.headers.length > 0 ? currentCsv.headers : ['SKU', 'Available'],
      'Required SKU or Quantity Columns Not Detected',
      `Could not match required columns: ${missingCols.join(', ')}.`,
      [
        { label: 'Zero-Out Exposure', value: '0.0%', subtext: 'Column mismatch', tone: 'warning' },
        { label: 'N/A & Blank Coercions', value: '0', subtext: 'Check header names', tone: 'neutral' },
        { label: 'Explicit Zero-Outs', value: '0', subtext: 'Check header names', tone: 'neutral' },
        { label: 'Circuit Breaker', value: 'STANDBY', subtext: `Threshold: ${threshold}%`, tone: 'warning' },
      ],
      defaultHook,
      `Missing expected columns: ${missingCols.join(', ')}. Ensure headers include SKU and Available/Qty.`,
    );
  }

  const storeEntries: StoreEntry[] = [];
  const bySkuLoc = new Map<string, StoreEntry[]>();
  const bySku = new Map<string, StoreEntry[]>();

  currentCsv.rows.forEach((row, idx) => {
    const skuRaw = (row[curSkuCol] ?? '').trim();
    if (!skuRaw) return;
    const skuNorm = skuRaw.toUpperCase();
    const locationRaw = curLocCol ? (row[curLocCol] ?? '').trim() : '';
    const locationNorm = locationRaw.toLowerCase();
    const rawQtyStr = (row[curQtyCol] ?? '').trim();
    const parsed = parseNumberSafe(rawQtyStr);
    const handle = curHandleCol ? (row[curHandleCol] ?? '').trim() : '';

    const entry: StoreEntry = {
      id: `${idx}`,
      rowIndex: idx,
      skuRaw,
      skuNorm,
      locationRaw,
      locationNorm,
      handle,
      currentQty: parsed.value,
      rawQtyStr,
    };
    storeEntries.push(entry);

    const skuList = bySku.get(skuNorm) ?? [];
    skuList.push(entry);
    bySku.set(skuNorm, skuList);

    if (locationNorm) {
      const key = `${skuNorm}::${locationNorm}`;
      const locList = bySkuLoc.get(key) ?? [];
      locList.push(entry);
      bySkuLoc.set(key, locList);
    }
  });

  const activeEntries = storeEntries.filter((e) => e.currentQty !== null && e.currentQty > 0);
  const activeSkuCount = activeEntries.length;

  interface ZeroMatchDetail {
    entry: StoreEntry;
    supplierRaw: string;
    kind: 'na_coerced' | 'explicit_zero' | 'negative';
    parsedQty: number | null;
  }

  const zeroedById = new Map<string, ZeroMatchDetail>();
  const safeUpdatesById = new Map<string, { newQty: number; supplierRaw: string }>();
  const negativeMatches: ZeroMatchDetail[] = [];
  const orphanIssues: DiagnosticIssue[] = [];

  for (let sIdx = 0; sIdx < supplierCsv.rows.length; sIdx++) {
    const sRow = supplierCsv.rows[sIdx];
    const skuRaw = (sRow[supSkuCol] ?? '').trim();
    if (!skuRaw) continue;
    const skuNorm = skuRaw.toUpperCase();
    const sLocRaw = supLocCol ? (sRow[supLocCol] ?? '').trim() : '';
    const sLocNorm = sLocRaw.toLowerCase();
    const rawSupQty = sRow[supQtyCol] ?? '';
    const parsedSup = parseNumberSafe(rawSupQty);

    let matched: StoreEntry[] | undefined;
    if (sLocNorm && curLocCol) {
      matched = bySkuLoc.get(`${skuNorm}::${sLocNorm}`);
    }
    if (!matched || matched.length === 0) {
      // Only fall back to SKU-wide match when supplier omitted location or store has no location column
      if (!sLocNorm || !curLocCol) {
        matched = bySku.get(skuNorm);
      }
    }

    if (!matched || matched.length === 0) {
      if (parsedSup.isNaLike) {
        orphanIssues.push({
          severity: 'info',
          itemKey: skuRaw,
          scope: sLocRaw || 'Supplier Feed',
          issue: `Unmatched SKU "${skuRaw}" has non-numeric value "${rawSupQty || '(blank)'}".`,
          impact: 'Not present in Current Store CSV; would be skipped or rejected if newly created.',
          fixApplied: 'Left untouched; review SKU mapping before creation.',
        });
      }
      continue;
    }

    for (const entry of matched) {
      if (entry.currentQty !== null && entry.currentQty > 0) {
        if (parsedSup.isNaLike) {
          safeUpdatesById.delete(entry.id);
          zeroedById.set(entry.id, {
            entry,
            supplierRaw: rawSupQty === '' ? '(blank)' : rawSupQty,
            kind: 'na_coerced',
            parsedQty: null,
          });
        } else if (parsedSup.value === 0) {
          safeUpdatesById.delete(entry.id);
          zeroedById.set(entry.id, {
            entry,
            supplierRaw: rawSupQty,
            kind: 'explicit_zero',
            parsedQty: 0,
          });
        } else if (parsedSup.isNegative) {
          safeUpdatesById.delete(entry.id);
          negativeMatches.push({
            entry,
            supplierRaw: rawSupQty,
            kind: 'negative',
            parsedQty: parsedSup.value,
          });
        } else if (parsedSup.value !== null && !zeroedById.has(entry.id)) {
          safeUpdatesById.set(entry.id, {
            newQty: Math.round(parsedSup.value),
            supplierRaw: rawSupQty,
          });
        }
      } else if (parsedSup.value !== null && parsedSup.value >= 0) {
        safeUpdatesById.set(entry.id, {
          newQty: Math.round(parsedSup.value),
          supplierRaw: rawSupQty,
        });
      }
    }
  }

  let naCoercedCount = 0;
  let explicitZeroCount = 0;
  let unitsSaved = 0;

  for (const detail of zeroedById.values()) {
    if (detail.kind === 'na_coerced') naCoercedCount++;
    else if (detail.kind === 'explicit_zero') explicitZeroCount++;
    unitsSaved += detail.entry.currentQty ?? 0;
  }

  const zeroedActiveCount = zeroedById.size;
  const zeroOutPct = activeSkuCount > 0 ? (zeroedActiveCount / activeSkuCount) * 100 : 0;
  const breakerTripped = activeSkuCount > 0 && zeroOutPct >= threshold;

  const issues: DiagnosticIssue[] = [];

  if (activeSkuCount === 0) {
    issues.push({
      severity: 'warning',
      itemKey: 'NO_ACTIVE_SKUS',
      scope: 'Store Baseline',
      issue: 'No active SKUs with positive stock (qty > 0) were found in Current Store CSV.',
      impact: 'Zero-Out % cannot measure active inventory exposure without positive baseline rows.',
      fixApplied: 'Ensure your Current Store CSV includes SKUs with positive Available / On hand stock.',
    });
  }

  if (breakerTripped) {
    issues.push({
      severity: 'critical',
      itemKey: 'CIRCUIT_BREAKER_TRIPPED',
      scope: 'Storewide Protection',
      issue: `Storewide Zero-Out rate hit ${zeroOutPct.toFixed(1)}% (${zeroedActiveCount} of ${activeSkuCount} active SKUs), breaching your ${threshold}% Circuit Breaker threshold.`,
      impact: `Importing this feed directly into Shopify would wipe ${formatNumber(unitsSaved)} in-stock units to 0 and delist active bestsellers from your storefront.`,
      fixApplied: `StockGuard's 20% Zero-Out Circuit Breaker stops this entire zero-out wave. Patched CSV preserved currentQty on all ${zeroedActiveCount} threatened SKUs.`,
    });
  }

  for (const detail of zeroedById.values()) {
    const isNa = detail.kind === 'na_coerced';
    issues.push({
      severity: breakerTripped ? 'critical' : 'warning',
      itemKey: detail.entry.skuRaw,
      scope: detail.entry.locationRaw || detail.entry.handle || 'Default Location',
      issue: isNa
        ? `Supplier sent "${detail.supplierRaw}" while live store holds ${detail.entry.currentQty} units.`
        : `Supplier sent explicit 0 stock while live store holds ${detail.entry.currentQty} units.`,
      impact: isNa
        ? `Excel/CSV parsers or naive sync scripts coerce "${detail.supplierRaw}" to 0, silently wiping ${detail.entry.currentQty} sellable units.`
        : `Would set active SKU from ${detail.entry.currentQty} down to 0 immediately on import.`,
      fixApplied:
        isNa || breakerTripped
          ? `Blocked zero-out in Safe Patched CSV; preserved currentQty (${detail.entry.currentQty}).`
          : `Flagged for manual sign-off; below ${threshold}% breaker threshold.`,
    });
  }

  for (const neg of negativeMatches) {
    issues.push({
      severity: 'warning',
      itemKey: neg.entry.skuRaw,
      scope: neg.entry.locationRaw || 'Default Location',
      issue: `Negative supplier quantity "${neg.supplierRaw}" on active SKU (currentQty: ${neg.entry.currentQty}).`,
      impact: 'Negative supplier numbers cause Shopify CSV rejections or erroneous stock drops.',
      fixApplied: `Blocked negative quantity and preserved currentQty (${neg.entry.currentQty}).`,
    });
  }

  issues.push(...orphanIssues.slice(0, 5));

  // Build Safe Patched Shopify CSV (clean store headers) & Audit CSV (secondaryDownload)
  const patchedRows: Record<string, string | number>[] = [];
  const auditRows: Record<string, string | number>[] = [];

  const entryByRowIdx = new Map<number, StoreEntry>();
  for (const e of storeEntries) entryByRowIdx.set(e.rowIndex, e);

  currentCsv.rows.forEach((row, idx) => {
    const outRow: Record<string, string | number> = { ...row };
    const entry = entryByRowIdx.get(idx);

    if (!entry) {
      patchedRows.push(outRow);
      return;
    }

    const zeroDetail = zeroedById.get(entry.id);
    const negDetail = negativeMatches.find((n) => n.entry.id === entry.id);
    const safeUpdate = safeUpdatesById.get(entry.id);

    let patchedQty: string | number = entry.currentQty ?? row[curQtyCol] ?? '';
    let supplierDisplay = '(unchanged)';
    let riskLabel = 'UNCHANGED';
    let auditStatus = 'NO_SUPPLIER_UPDATE_KEPT_CURRENT';

    if (zeroDetail) {
      supplierDisplay = zeroDetail.supplierRaw;
      if (zeroDetail.kind === 'na_coerced') {
        patchedQty = entry.currentQty ?? 0;
        riskLabel = 'CRITICAL_NA_COERCED_TO_0';
        auditStatus = 'BLOCKED_NA_PRESERVED_CURRENT_QTY';
      } else if (breakerTripped) {
        patchedQty = entry.currentQty ?? 0;
        riskLabel = 'CRITICAL_BREAKER_BLOCKED_ZERO';
        auditStatus = 'BLOCKED_BY_CIRCUIT_BREAKER_PRESERVED_CURRENT_QTY';
      } else {
        patchedQty = 0;
        riskLabel = 'WARNING_EXPLICIT_ZERO_BELOW_THRESHOLD';
        auditStatus = 'ALLOWED_EXPLICIT_ZERO_BELOW_THRESHOLD';
      }
    } else if (negDetail) {
      supplierDisplay = negDetail.supplierRaw;
      patchedQty = entry.currentQty ?? 0;
      riskLabel = 'WARNING_NEGATIVE_QTY';
      auditStatus = 'BLOCKED_NEGATIVE_PRESERVED_CURRENT_QTY';
    } else if (safeUpdate) {
      supplierDisplay = safeUpdate.supplierRaw;
      patchedQty = safeUpdate.newQty;
      riskLabel = 'SAFE';
      auditStatus = 'SAFE_POSITIVE_UPDATE';
    }

    outRow[curQtyCol] = patchedQty;
    patchedRows.push(outRow);

    auditRows.push({
      SKU: entry.skuRaw,
      Location: entry.locationRaw || 'Default',
      Current_Qty: entry.currentQty ?? entry.rawQtyStr,
      Supplier_Raw: supplierDisplay,
      Patched_Qty: patchedQty,
      Zero_Out_Risk: riskLabel,
      Audit_Status: auditStatus,
    });
  });

  const previewRows = auditRows
    .sort((a, b) => {
      const score = (v: string | number) =>
        String(v).startsWith('CRITICAL') ? 0 : String(v).startsWith('WARNING') ? 1 : 2;
      return score(a.Zero_Out_Risk) - score(b.Zero_Out_Risk);
    })
    .slice(0, 20)
    .map((r) => [
      r.SKU,
      r.Location,
      r.Current_Qty,
      r.Supplier_Raw,
      r.Patched_Qty,
      r.Audit_Status,
    ]);

  const riskLevel: ToolRunResult['riskLevel'] = breakerTripped
    ? 'critical'
    : zeroedActiveCount > 0 || negativeMatches.length > 0
      ? 'warning'
      : 'healthy';

  const headline = breakerTripped
    ? `Circuit Breaker Tripped: ${zeroOutPct.toFixed(1)}% of Active Catalog Threatened (${zeroedActiveCount}/${activeSkuCount} SKUs)`
    : zeroedActiveCount > 0
      ? `${zeroedActiveCount} Zero-Out / N/A Coercions Detected (${zeroOutPct.toFixed(1)}% Below ${threshold}% Breaker)`
      : 'All Matched Supplier Quantities Are Safe to Import';

  const summary = breakerTripped
    ? `Blocked ${zeroedActiveCount} zero-out events (${naCoercedCount} N/A-blank coercions and ${explicitZeroCount} explicit zeros) across ${activeSkuCount} active SKUs (${zeroOutPct.toFixed(1)}% >= ${threshold}% threshold), protecting ${formatNumber(unitsSaved)} units in your Safe Patched Shopify CSV.`
    : zeroedActiveCount > 0
      ? `Found ${naCoercedCount} N/A-blank traps and ${explicitZeroCount} explicit zeros out of ${activeSkuCount} active SKUs (${zeroOutPct.toFixed(1)}%). All N/A & negative rows were blocked and preserved at current store quantities.`
      : `Audited ${activeSkuCount} active store SKUs against ${supplierCsv.rows.length} supplier rows with zero accidental zero-outs or N/A traps.`;

  return {
    riskLevel,
    headline,
    summary,
    summaryMetrics: [
      {
        label: 'Zero-Out Exposure',
        value: `${zeroOutPct.toFixed(1)}%`,
        subtext: `${zeroedActiveCount} of ${activeSkuCount} active SKUs`,
        tone: breakerTripped ? 'danger' : zeroedActiveCount > 0 ? 'warning' : 'success',
      },
      {
        label: 'N/A & Blank Coercions',
        value: String(naCoercedCount),
        subtext: 'Silent zero-out traps blocked',
        tone: naCoercedCount > 0 ? 'danger' : 'success',
      },
      {
        label: 'Explicit Zero-Outs',
        value: String(explicitZeroCount),
        subtext: 'Active SKUs dropped to 0',
        tone: explicitZeroCount > 0 ? (breakerTripped ? 'danger' : 'warning') : 'success',
      },
      {
        label: 'Circuit Breaker',
        value: breakerTripped ? 'TRIPPED' : 'ARMED',
        subtext: `Threshold: ${threshold}% · ${formatNumber(unitsSaved)} units protected`,
        tone: breakerTripped ? 'danger' : 'success',
      },
    ],
    issues,
    tablePreview: {
      title: 'Zero-Out Diff & Safe Patch Audit',
      headers: ['SKU', 'Location', 'Current Qty', 'Supplier Raw', 'Patched Qty', 'Audit Status'],
      rows: previewRows,
    },
    downloadableCsv: {
      filename: 'safe-patched-shopify-inventory.csv',
      buttonLabel: 'Download Safe Patched Shopify CSV',
      content: stringifyCsv(currentCsv.headers, patchedRows),
      mimeType: 'text/csv;charset=utf-8;',
    },
    secondaryDownload: {
      filename: 'zero-out-audit-report.csv',
      buttonLabel: 'Download Audit Diff CSV (With Audit Column)',
      content: stringifyCsv(
        ['SKU', 'Location', 'Current_Qty', 'Supplier_Raw', 'Patched_Qty', 'Zero_Out_Risk', 'Audit_Status'],
        auditRows,
      ),
      mimeType: 'text/csv;charset=utf-8;',
    },
    stockGuardHook: {
      riskBadge: breakerTripped
        ? `Circuit Breaker Tripped (${zeroOutPct.toFixed(1)}% ≥ ${threshold}%)`
        : 'Automated Sync Safety Guard',
      headline: breakerTripped
        ? `Stop ${zeroOutPct.toFixed(1)}% Catalog Wipeouts Before They Hit Your Live Shopify Store`
        : 'Never Rely on Manual CSV Diffs Before Every Supplier Update',
      body: `StockGuard enforces this exact ${threshold}% Zero-Out Circuit Breaker automatically on every scheduled CSV, FTP, or API sync—quarantining "N/A", "#N/A", "null", "-", and blank rows before Shopify overwrites live stock. Try it risk-free on our $0 Sandbox Plan Forever (Starter $19 · Growth $39 · Pro $79/mo) backed by Immutable Pre-Sync Snapshots and 1-Click Rollback & Zero-Write Uninstall.`,
      featureHighlight:
        '20% Zero-Out Circuit Breaker · $0 Sandbox Plan Forever · 1-Click Rollback & Zero-Write Uninstall',
    },
  };
}

// ---------------------------------------------------------------------------
// Tool 2: shopify-inventory-csv-validator
// ---------------------------------------------------------------------------

const SHOPIFY_2024_HEADERS = [
  'Handle',
  'Title',
  'Option1 Name',
  'Option1 Value',
  'SKU',
  'HS Code',
  'COO',
  'Location',
  'Incoming',
  'Unavailable',
  'Committed',
  'Available',
  'On hand',
] as const;

const STOCK_BUCKETS_2024 = ['Incoming', 'Unavailable', 'Committed', 'Available', 'On hand'] as const;

function runInventoryCsvValidator(values: Record<string, string | number>): ToolRunResult {
  const raw = asString(values.inventoryCsv);
  const format = asString(values.shopifyFormat) || 'multi_location_2024';
  const parsed = parseCsv(raw);

  const defaultHook: ToolRunResult['stockGuardHook'] = {
    riskBadge: 'Schema & Formula Guard',
    headline: 'Skip Fragile Manual Shopify CSV Uploads Entirely',
    body: 'Even a single fractional stock number, duplicate (Handle, Option, Location) row, or misused "not stocked" cell can stall a Shopify bulk import mid-batch. StockGuard validates inventory updates in a $0 Sandbox Plan Forever before touching Shopify, with a 20% Zero-Out Circuit Breaker and 1-Click Rollback & Zero-Write Uninstall (Starter $19 · Growth $39 · Pro $79/mo).',
    featureHighlight: '$0 Sandbox Plan Forever · 20% Zero-Out Circuit Breaker · 1-Click Rollback',
  };

  if (parsed.headers.length === 0 || parsed.rows.length === 0) {
    return emptyCsvResult(
      'cleaned-shopify-inventory.csv',
      'Download Cleaned Shopify Inventory CSV',
      [...SHOPIFY_2024_HEADERS],
      'Paste a Shopify Inventory CSV to Validate',
      'No header or inventory rows were detected in the input.',
      [
        { label: 'Rows Audited', value: '0', subtext: 'Awaiting CSV input', tone: 'neutral' },
        { label: 'Critical Errors', value: '0', subtext: 'No rows checked', tone: 'neutral' },
        { label: 'Schema Warnings', value: '0', subtext: 'No rows checked', tone: 'neutral' },
        { label: 'Cleaned Rows Ready', value: '0', subtext: 'Output CSV empty', tone: 'neutral' },
      ],
      defaultHook,
      'Input CSV is empty or missing data rows.',
    );
  }

  const issues: DiagnosticIssue[] = [];
  const headers = parsed.headers;

  const handleCol = findSafeColumn(headers, ['Handle', 'Product Handle']);
  const titleCol = findSafeColumn(headers, ['Title', 'Product Title']);
  const opt1NameCol = findSafeColumn(headers, ['Option1 Name']);
  const opt1ValCol = findSafeColumn(headers, ['Option1 Value']);
  const opt2NameCol = findSafeColumn(headers, ['Option2 Name']);
  const opt2ValCol = findSafeColumn(headers, ['Option2 Value']);
  const opt3NameCol = findSafeColumn(headers, ['Option3 Name']);
  const opt3ValCol = findSafeColumn(headers, ['Option3 Value']);
  const skuCol = findSafeColumn(headers, ['SKU', 'Variant SKU']);
  const hsCol = findSafeColumn(headers, ['HS Code']);
  const cooCol = findSafeColumn(headers, ['COO']);
  const locCol = findSafeColumn(headers, ['Location', 'Location Name']);

  const incomingCol = findSafeColumn(headers, ['Incoming'], ['available', 'on_hand']);
  const unavailableCol = findSafeColumn(headers, ['Unavailable']);
  const committedCol = findSafeColumn(headers, ['Committed']);
  const availableCol = findSafeColumn(headers, ['Available'], ['unavailable', 'committed', 'incoming']);
  const onHandCol = findSafeColumn(headers, ['On hand', 'On Hand']);

  // 1. Validate headers against selected format
  const missingCriticalHeaders: string[] = [];
  const missingWarningHeaders: string[] = [];

  if (!handleCol) missingCriticalHeaders.push('Handle');
  if (!locCol && format === 'multi_location_2024') missingCriticalHeaders.push('Location');
  if (!availableCol && !onHandCol) missingCriticalHeaders.push('Available / On hand');

  if (!skuCol) missingWarningHeaders.push('SKU');
  if (format === 'multi_location_2024') {
    for (const h of ['Title', 'Option1 Name', 'Option1 Value', 'HS Code', 'COO', 'Incoming', 'Unavailable', 'Committed', 'Available', 'On hand']) {
      if (!findSafeColumn(headers, [h], h === 'Available' ? ['unavailable'] : [])) {
        if (h !== 'Available' && h !== 'On hand') {
          missingWarningHeaders.push(h);
        } else if (availableCol || onHandCol) {
          missingWarningHeaders.push(h);
        }
      }
    }
  } else {
    if (!locCol) missingWarningHeaders.push('Location');
  }

  if (missingCriticalHeaders.length > 0) {
    issues.push({
      severity: 'critical',
      itemKey: 'CSV_HEADERS',
      scope: 'Header Schema',
      issue: `Missing mandatory Shopify Inventory CSV column(s): ${missingCriticalHeaders.join(', ')}.`,
      impact: 'Shopify Admin will immediately reject the import file before updating a single SKU.',
      fixApplied: `Rebuilt standard ${format === 'multi_location_2024' ? '2024+ Multi-Location' : 'Legacy'} header layout in cleaned CSV.`,
    });
  }

  if (missingWarningHeaders.length > 0) {
    issues.push({
      severity: 'warning',
      itemKey: 'SCHEMA_COLUMNS',
      scope: 'Header Schema',
      issue: `Missing recommended Shopify column(s): ${missingWarningHeaders.join(', ')}.`,
      impact:
        format === 'multi_location_2024'
          ? 'Shopify 2024+ Inventory CSV exports include Incoming, Unavailable, Committed, Available, and On hand columns.'
          : 'Missing optional identifier columns makes auditing and fulfillment tracking harder.',
      fixApplied: 'Added standard Shopify columns with safe defaults where absent.',
    });
  }

  // Determine output headers
  const extraOptionHeaders = [
    ...(opt2NameCol ? ['Option2 Name'] : []),
    ...(opt2ValCol ? ['Option2 Value'] : []),
    ...(opt3NameCol ? ['Option3 Name'] : []),
    ...(opt3ValCol ? ['Option3 Value'] : []),
  ];
  const outputHeaders: string[] =
    format === 'multi_location_2024'
      ? [
          'Handle',
          'Title',
          'Option1 Name',
          'Option1 Value',
          ...extraOptionHeaders,
          'SKU',
          'HS Code',
          'COO',
          'Location',
          'Incoming',
          'Unavailable',
          'Committed',
          'Available',
          'On hand',
        ]
      : Array.from(
          new Set([
            ...(handleCol ? [handleCol] : ['Handle']),
            ...(titleCol ? [titleCol] : ['Title']),
            ...(opt1NameCol ? [opt1NameCol] : ['Option1 Name']),
            ...(opt1ValCol ? [opt1ValCol] : ['Option1 Value']),
            ...(opt2NameCol ? [opt2NameCol] : []),
            ...(opt2ValCol ? [opt2ValCol] : []),
            ...(opt3NameCol ? [opt3NameCol] : []),
            ...(opt3ValCol ? [opt3ValCol] : []),
            ...(skuCol ? [skuCol] : ['SKU']),
            ...(locCol ? [locCol] : ['Location']),
            ...(availableCol ? [availableCol] : !onHandCol ? ['Available'] : []),
            ...(onHandCol ? [onHandCol] : []),
          ]),
        );

  const seenCompositeKeys = new Map<string, number>();
  const cleanedRows: Record<string, string | number>[] = [];
  const previewRows: (string | number)[][] = [];

  let criticalCount = missingCriticalHeaders.length;
  let warningCount = missingWarningHeaders.length;
  let formulaInjectionCount = 0;
  let duplicateRowCount = 0;
  let notStockedMisuseCount = 0;
  let nonIntegerCount = 0;
  let missingIdentifierCount = 0;

  const bucketMapping: { label: string; col: string | undefined; allowNotStocked: boolean }[] = [
    { label: 'Incoming', col: incomingCol, allowNotStocked: false },
    { label: 'Unavailable', col: unavailableCol, allowNotStocked: false },
    { label: 'Committed', col: committedCol, allowNotStocked: false },
    { label: 'Available', col: availableCol, allowNotStocked: format === 'multi_location_2024' },
    { label: 'On hand', col: onHandCol, allowNotStocked: format === 'multi_location_2024' },
  ];

  // Fallback qty columns if legacy format uses custom qty headers not named Available/On hand
  const fallbackQtyCols = findQtyColumns(headers).filter(
    (c) => ![incomingCol, unavailableCol, committedCol, availableCol, onHandCol].includes(c),
  );

  parsed.rows.forEach((row, idx) => {
    const rowNum = idx + 2; // 1-based including header
    const rowIssues: string[] = [];

    const handle = handleCol ? (row[handleCol] ?? '').trim() : '';
    const sku = skuCol ? (row[skuCol] ?? '').trim() : '';
    const location = locCol ? (row[locCol] ?? '').trim() : '';
    const opt1 = opt1ValCol ? (row[opt1ValCol] ?? '').trim() : '';
    const opt2 = opt2ValCol ? (row[opt2ValCol] ?? '').trim() : '';
    const opt3 = opt3ValCol ? (row[opt3ValCol] ?? '').trim() : '';
    const itemLabel = sku || handle || `Row ${rowNum}`;

    // Formula injection scan across every cell in row
    const sanitizedRow: Record<string, string> = {};
    for (const h of headers) {
      const cellVal = row[h] ?? '';
      if (isFormulaInjection(cellVal)) {
        formulaInjectionCount++;
        criticalCount++;
        rowIssues.push(`Formula injection in "${h}"`);
        issues.push({
          severity: 'critical',
          itemKey: itemLabel,
          scope: `Row ${rowNum} · ${h}`,
          issue: `Dangerous spreadsheet formula prefix detected: "${cellVal}".`,
          impact: 'Executes arbitrary formulas or corrupts catalog fields when opened in Excel or parsed downstream.',
          fixApplied: `Neutralized "${h}" with leading apostrophe or reset numeric field to 0.`,
        });
        sanitizedRow[h] = sanitizeFormulaCell(cellVal);
      } else {
        sanitizedRow[h] = cellVal;
      }
    }

    // Missing Handle / SKU check
    if (!handle) {
      missingIdentifierCount++;
      criticalCount++;
      rowIssues.push('Missing Handle');
      issues.push({
        severity: 'critical',
        itemKey: sku || `Row ${rowNum}`,
        scope: `Row ${rowNum}`,
        issue: 'Missing required Handle identifier.',
        impact: 'Shopify cannot map inventory rows without a product Handle and rejects the row on import.',
        fixApplied: 'Omitted row lacking Handle from cleaned CSV; restore the Shopify product Handle before re-adding.',
      });
    }

    if (!sku) {
      missingIdentifierCount++;
      warningCount++;
      rowIssues.push('Missing SKU');
      issues.push({
        severity: 'warning',
        itemKey: handle || `Row ${rowNum}`,
        scope: `Row ${rowNum}`,
        issue: 'Empty SKU field on inventory row.',
        impact: 'While Shopify matches by Handle + Options, missing SKUs break 3PL, ERP, and supplier CSV syncs.',
        fixApplied: 'Preserved row for Handle-based import; assign a unique SKU in Shopify Admin.',
      });
    }

    // Duplicate (Handle, Option, Location) check
    let isDuplicateRow = false;
    if (handle) {
      const compositeKey = `${handle.toLowerCase()}::${opt1.toLowerCase()}::${opt2.toLowerCase()}::${opt3.toLowerCase()}::${location.toLowerCase()}`;
      const firstSeen = seenCompositeKeys.get(compositeKey);
      if (firstSeen !== undefined) {
        isDuplicateRow = true;
        duplicateRowCount++;
        criticalCount++;
        rowIssues.push(`Duplicate of Row ${firstSeen}`);
        issues.push({
          severity: 'critical',
          itemKey: itemLabel,
          scope: `Row ${rowNum} · ${location || 'Default'}`,
          issue: `Duplicate (Handle, Option, Location) key already appeared on Row ${firstSeen}.`,
          impact: 'Duplicate location keys cause unpredictable last-write-wins overwrites or Shopify import aborts.',
          fixApplied: `Deduplicated Row ${rowNum} in cleaned CSV (kept Row ${firstSeen}).`,
        });
      } else {
        seenCompositeKeys.set(compositeKey, rowNum);
      }
    }

    // Inspect stock buckets & "not stocked" rules
    const bucketNumericValues: Record<string, number | null> = {};
    const bucketHasNotStocked: Record<string, boolean> = {};
    let rowHasPositiveNumericStock = false;

    for (const b of bucketMapping) {
      if (!b.col) continue;
      const rawCell = (row[b.col] ?? '').trim();
      const lower = rawCell.toLowerCase();
      if (lower === 'not stocked') {
        if (!b.allowNotStocked) {
          bucketHasNotStocked[b.label] = false;
          notStockedMisuseCount++;
          criticalCount++;
          rowIssues.push(`"not stocked" in ${b.label}`);
          issues.push({
            severity: 'critical',
            itemKey: itemLabel,
            scope: `Row ${rowNum} · ${b.label}`,
            issue: `Invalid "not stocked" value inside "${b.label}" column.`,
            impact: 'Shopify only allows "not stocked" in Available/On hand for unstocked locations—never in Incoming, Unavailable, or Committed.',
            fixApplied: `Replaced "not stocked" in ${b.label} with 0.`,
          });
          bucketNumericValues[b.label] = 0;
        } else {
          bucketHasNotStocked[b.label] = true;
        }
      } else {
        const parsedNum = parseNumberSafe(rawCell);
        if (parsedNum.isNaLike) {
          nonIntegerCount++;
          criticalCount++;
          rowIssues.push(`Non-numeric "${rawCell || '(blank)'}" in ${b.label}`);
          issues.push({
            severity: 'critical',
            itemKey: itemLabel,
            scope: `Row ${rowNum} · ${b.label}`,
            issue: `Non-integer stock value "${rawCell || '(blank)'}" in "${b.label}".`,
            impact: 'Shopify rejects "N/A" and non-numeric strings or coerces blanks inconsistently.',
            fixApplied: `Sanitized ${b.label} from "${rawCell || '(blank)'}" to 0.`,
          });
          bucketNumericValues[b.label] = 0;
        } else if (parsedNum.value !== null) {
          if (!Number.isInteger(parsedNum.value)) {
            nonIntegerCount++;
            criticalCount++;
            const rounded = Math.round(parsedNum.value);
            rowIssues.push(`Decimal ${rawCell} in ${b.label}`);
            issues.push({
              severity: 'critical',
              itemKey: itemLabel,
              scope: `Row ${rowNum} · ${b.label}`,
              issue: `Fractional quantity "${rawCell}" in "${b.label}".`,
              impact: 'Shopify Inventory CSV strictly requires whole integers and rejects decimal quantities.',
              fixApplied: `Rounded ${b.label} from ${rawCell} to whole integer ${rounded}.`,
            });
            bucketNumericValues[b.label] = rounded;
            if (rounded > 0) rowHasPositiveNumericStock = true;
          } else if (parsedNum.isNegative && ['Incoming', 'Unavailable', 'Committed'].includes(b.label)) {
            warningCount++;
            rowIssues.push(`Negative ${rawCell} in ${b.label}`);
            issues.push({
              severity: 'warning',
              itemKey: itemLabel,
              scope: `Row ${rowNum} · ${b.label}`,
              issue: `Negative quantity (${rawCell}) in "${b.label}".`,
              impact: 'Incoming, Unavailable, and Committed buckets cannot be negative in Shopify.',
              fixApplied: `Clamped ${b.label} from ${rawCell} to 0.`,
            });
            bucketNumericValues[b.label] = 0;
          } else {
            bucketNumericValues[b.label] = parsedNum.value;
            if (parsedNum.value > 0) rowHasPositiveNumericStock = true;
          }
        }
      }
    }

    // Check contradictory "not stocked" alongside active quantities
    for (const label of ['Available', 'On hand'] as const) {
      if (bucketHasNotStocked[label] && rowHasPositiveNumericStock) {
        notStockedMisuseCount++;
        criticalCount++;
        const oh = bucketNumericValues['On hand'] ?? 0;
        const com = bucketNumericValues['Committed'] ?? 0;
        const unav = bucketNumericValues['Unavailable'] ?? 0;
        const repairedVal = label === 'Available' ? Math.max(0, oh - com - unav) : Math.max(0, (bucketNumericValues['Available'] ?? 0) + com + unav);
        rowIssues.push(`Contradictory "not stocked" in ${label}`);
        issues.push({
          severity: 'critical',
          itemKey: itemLabel,
          scope: `Row ${rowNum} · ${label}`,
          issue: `"${label}" is set to "not stocked" while another inventory bucket on this row holds positive stock.`,
          impact: 'Shopify rejects contradictory "not stocked" rows when On hand or Committed units exist at the same location.',
          fixApplied: `Reconciled "${label}" to ${repairedVal} based on active location buckets.`,
        });
        bucketNumericValues[label] = repairedVal;
        bucketHasNotStocked[label] = false;
      }
    }

    // Check any legacy fallback numeric columns
    for (const col of fallbackQtyCols) {
      const rawCell = (row[col] ?? '').trim();
      const parsedNum = parseNumberSafe(rawCell);
      if (parsedNum.isNaLike || (parsedNum.value !== null && !Number.isInteger(parsedNum.value))) {
        nonIntegerCount++;
        criticalCount++;
        const fixed = parsedNum.value !== null ? Math.round(parsedNum.value) : 0;
        rowIssues.push(`Invalid qty "${rawCell}" in ${col}`);
        issues.push({
          severity: 'critical',
          itemKey: itemLabel,
          scope: `Row ${rowNum} · ${col}`,
          issue: `Invalid stock quantity "${rawCell || '(blank)'}" in "${col}".`,
          impact: 'Non-integer or text stock values cause Shopify import errors or 0-coercion.',
          fixApplied: `Converted "${col}" to ${fixed}.`,
        });
        sanitizedRow[col] = String(fixed);
      }
    }

    const canExportRow = Boolean(handle) && !isDuplicateRow;
    if (canExportRow) {
      const cleanOut: Record<string, string | number> = {};
      if (format === 'multi_location_2024') {
        cleanOut['Handle'] = sanitizeFormulaCell(handle);
        cleanOut['Title'] = sanitizeFormulaCell(titleCol ? sanitizedRow[titleCol] ?? '' : '');
        cleanOut['Option1 Name'] = sanitizeFormulaCell(opt1NameCol ? sanitizedRow[opt1NameCol] ?? '' : '');
        cleanOut['Option1 Value'] = sanitizeFormulaCell(opt1ValCol ? sanitizedRow[opt1ValCol] ?? '' : '');
        if (opt2NameCol) cleanOut['Option2 Name'] = sanitizeFormulaCell(sanitizedRow[opt2NameCol] ?? '');
        if (opt2ValCol) cleanOut['Option2 Value'] = sanitizeFormulaCell(sanitizedRow[opt2ValCol] ?? '');
        if (opt3NameCol) cleanOut['Option3 Name'] = sanitizeFormulaCell(sanitizedRow[opt3NameCol] ?? '');
        if (opt3ValCol) cleanOut['Option3 Value'] = sanitizeFormulaCell(sanitizedRow[opt3ValCol] ?? '');
        cleanOut['SKU'] = sanitizeFormulaCell(sku);
        cleanOut['HS Code'] = sanitizeFormulaCell(hsCol ? sanitizedRow[hsCol] ?? '' : '');
        cleanOut['COO'] = sanitizeFormulaCell(cooCol ? sanitizedRow[cooCol] ?? '' : '');
        cleanOut['Location'] = sanitizeFormulaCell(location);
        for (const b of STOCK_BUCKETS_2024) {
          if (bucketHasNotStocked[b]) {
            cleanOut[b] = 'not stocked';
          } else {
            cleanOut[b] = bucketNumericValues[b] ?? 0;
          }
        }
      } else {
        for (const h of outputHeaders) {
          if (h === availableCol || h === 'Available') {
            cleanOut[h] = bucketHasNotStocked['Available'] ? 'not stocked' : (bucketNumericValues['Available'] ?? 0);
          } else if (h === onHandCol || h === 'On hand') {
            cleanOut[h] = bucketHasNotStocked['On hand'] ? 'not stocked' : (bucketNumericValues['On hand'] ?? 0);
          } else {
            cleanOut[h] = sanitizedRow[h] ?? '';
          }
        }
      }
      cleanedRows.push(cleanOut);
    }

    previewRows.push([
      rowNum,
      handle || '(missing)',
      sku || '(blank)',
      location || '(blank)',
      bucketHasNotStocked['Available'] ? 'not stocked' : (bucketNumericValues['Available'] ?? (availableCol ? row[availableCol] : '')),
      rowIssues.length > 0 ? rowIssues.join('; ') : 'VALID',
    ]);
  });

  const riskLevel: ToolRunResult['riskLevel'] =
    criticalCount > 0 ? 'critical' : warningCount > 0 ? 'warning' : 'healthy';

  const headline =
    criticalCount > 0
      ? `Import Would Fail: ${criticalCount} Critical Errors Across ${parsed.rows.length} Inventory Rows`
      : warningCount > 0
        ? `${warningCount} Schema Warnings Found — Cleaned CSV Ready`
        : `All ${parsed.rows.length} Shopify Inventory Rows Passed Validation`;

  const summary =
    criticalCount > 0 || warningCount > 0
      ? `Detected ${nonIntegerCount} invalid/fractional quantities, ${notStockedMisuseCount} "not stocked" misuses, ${duplicateRowCount} duplicate (Handle, Option, Location) rows, ${missingIdentifierCount} missing Handle/SKU cells, and ${formulaInjectionCount} formula injections. Exported ${cleanedRows.length} sanitized rows.`
      : `Every header and row conforms to Shopify's ${format === 'multi_location_2024' ? '2024+ multi-location' : 'legacy'} inventory specification with integer quantities and unique location keys.`;

  return {
    riskLevel,
    headline,
    summary,
    summaryMetrics: [
      {
        label: 'Rows Audited',
        value: String(parsed.rows.length),
        subtext: `${format === 'multi_location_2024' ? '2024+ Multi-Location' : 'Legacy'} mode`,
        tone: 'neutral',
      },
      {
        label: 'Critical Errors',
        value: String(criticalCount),
        subtext: `${duplicateRowCount} dupes · ${formulaInjectionCount} formulas · ${nonIntegerCount} non-int`,
        tone: criticalCount > 0 ? 'danger' : 'success',
      },
      {
        label: 'Schema & ID Warnings',
        value: String(warningCount),
        subtext: `${missingIdentifierCount} missing Handle/SKU · ${notStockedMisuseCount} "not stocked" issues`,
        tone: warningCount > 0 ? 'warning' : 'success',
      },
      {
        label: 'Cleaned Rows Ready',
        value: String(cleanedRows.length),
        subtext: `${parsed.rows.length - cleanedRows.length} invalid/dupe rows removed`,
        tone: cleanedRows.length > 0 ? 'success' : 'warning',
      },
    ],
    issues,
    tablePreview: {
      title: 'Row-by-Row Validation & Repair Preview',
      headers: ['Row #', 'Handle', 'SKU', 'Location', 'Clean Available', 'Validation Status'],
      rows: previewRows.slice(0, 20),
    },
    downloadableCsv: {
      filename: 'cleaned-shopify-inventory.csv',
      buttonLabel: 'Download Cleaned Shopify Inventory CSV',
      content: stringifyCsv(outputHeaders, cleanedRows),
      mimeType: 'text/csv;charset=utf-8;',
    },
    stockGuardHook: {
      ...defaultHook,
      riskBadge: criticalCount > 0 ? `${criticalCount} Import Blockers Auto-Repaired` : 'Continuous Schema Guard',
    },
  };
}

// ---------------------------------------------------------------------------
// Tool 3: supplier-feed-na-blank-sanitizer
// ---------------------------------------------------------------------------

function runSupplierNaSanitizer(values: Record<string, string | number>): ToolRunResult {
  const raw = asString(values.supplierCsv);
  const mode = asString(values.handlingMode) || 'omit_unsafe_rows';
  const parsed = parseCsv(raw);

  const defaultHook: ToolRunResult['stockGuardHook'] = {
    riskBadge: 'Zero-Out Prevention Guard',
    headline: 'Quarantine Supplier "N/A", "TBD" & Negative Rows Automatically',
    body: 'Dropshippers and wholesale spreadsheets constantly slip "N/A", "#N/A", "Backorder", or "-5" into stock columns. StockGuard runs this sanitizer inside a $0 Sandbox Plan Forever and trips a 20% Zero-Out Circuit Breaker if a broken feed tries to wipe active stock—with 1-Click Rollback & Zero-Write Uninstall (Starter $19 · Growth $39 · Pro $79/mo).',
    featureHighlight: '20% Zero-Out Circuit Breaker · $0 Sandbox Plan Forever · 1-Click Rollback',
  };

  if (parsed.headers.length === 0 || parsed.rows.length === 0) {
    return emptyCsvResult(
      'sanitized-supplier-inventory.csv',
      'Download Sanitized Supplier CSV',
      ['SKU', 'Product Name', 'Qty'],
      'Paste a Supplier CSV Feed to Sanitize',
      'No supplier rows were found in the input.',
      [
        { label: 'Total Supplier Rows', value: '0', subtext: 'Awaiting CSV input', tone: 'neutral' },
        { label: 'N/A & Blank Traps', value: '0', subtext: 'None detected', tone: 'neutral' },
        { label: 'Negative Stock Rows', value: '0', subtext: 'None detected', tone: 'neutral' },
        { label: 'Safe Exported Rows', value: '0', subtext: `Mode: ${mode}`, tone: 'neutral' },
      ],
      defaultHook,
      'Supplier CSV input is empty or contains no data rows.',
    );
  }

  const skuCol = findSafeColumn(parsed.headers, ['Variant SKU', 'SKU', 'Item SKU', 'Product SKU', 'Handle']);
  const qtyCols = findQtyColumns(parsed.headers);

  if (qtyCols.length === 0) {
    return emptyCsvResult(
      'sanitized-supplier-inventory.csv',
      'Download Sanitized Supplier CSV',
      parsed.headers,
      'No Quantity Column Found in Supplier CSV',
      `Scanned headers (${parsed.headers.join(', ')}) but could not identify a stock quantity column (e.g., Qty, Quantity, Stock, Available, On hand).`,
      [
        { label: 'Total Supplier Rows', value: String(parsed.rows.length), subtext: 'Headers unmatched', tone: 'warning' },
        { label: 'N/A & Blank Traps', value: '0', subtext: 'No qty column matched', tone: 'neutral' },
        { label: 'Negative Stock Rows', value: '0', subtext: 'No qty column matched', tone: 'neutral' },
        { label: 'Safe Exported Rows', value: '0', subtext: 'Rename column to Qty', tone: 'warning' },
      ],
      defaultHook,
      'Could not detect a quantity column (expected Qty, Stock, Available, or On hand).',
    );
  }

  const primaryQtyCol = qtyCols[0];
  const issues: DiagnosticIssue[] = [];
  const sanitizedRows: Record<string, string | number>[] = [];
  const auditRows: Record<string, string | number>[] = [];
  const previewRows: (string | number)[][] = [];

  let naBlankCount = 0;
  let negativeCount = 0;
  let decimalCount = 0;

  parsed.rows.forEach((row, idx) => {
    const rowNum = idx + 2;
    const skuLabel = (skuCol ? row[skuCol] : '') || `Row ${rowNum}`;

    let rowCategory: 'safe' | 'blank' | 'na_token' | 'negative' = 'safe';
    let offendingCol = primaryQtyCol;
    let offendingRaw = row[primaryQtyCol] ?? '';
    const updatedRow: Record<string, string | number> = { ...row };

    for (const qCol of qtyCols) {
      const cellRaw = row[qCol] ?? '';
      const trimmed = cellRaw.trim();
      const numRes = parseNumberSafe(cellRaw);

      if (trimmed === '') {
        if (rowCategory === 'safe') {
          rowCategory = 'blank';
          offendingCol = qCol;
          offendingRaw = '(whitespace / blank)';
        }
      } else if (numRes.isNaLike) {
        if (rowCategory === 'safe' || rowCategory === 'blank') {
          rowCategory = 'na_token';
          offendingCol = qCol;
          offendingRaw = trimmed;
        }
      } else if (numRes.isNegative) {
        if (rowCategory === 'safe') {
          rowCategory = 'negative';
          offendingCol = qCol;
          offendingRaw = trimmed;
        }
      } else if (numRes.value !== null) {
        if (!Number.isInteger(numRes.value)) {
          decimalCount++;
          const rounded = Math.round(numRes.value);
          updatedRow[qCol] = rounded;
          issues.push({
            severity: 'warning',
            itemKey: skuLabel,
            scope: `Row ${rowNum} · ${qCol}`,
            issue: `Fractional quantity "${trimmed}" rounded to ${rounded}.`,
            impact: 'Shopify requires integer inventory values.',
            fixApplied: `Rounded ${trimmed} → ${rounded}.`,
          });
        } else {
          updatedRow[qCol] = numRes.value;
        }
      }
    }

    let actionLabel = 'KEEP_SAFE';
    let exportQtyDisplay: string | number = updatedRow[primaryQtyCol] ?? '';

    if (rowCategory === 'blank' || rowCategory === 'na_token') {
      naBlankCount++;
      issues.push({
        severity: 'critical',
        itemKey: skuLabel,
        scope: `Row ${rowNum} · ${offendingCol}`,
        issue: `Non-numeric supplier placeholder ${offendingRaw} in "${offendingCol}".`,
        impact: 'Coerces to 0 in standard CSV scripts or fails Shopify validation, wiping live store stock.',
        fixApplied:
          mode === 'restore_fallback'
            ? 'Flagged with Sanitize_Action sentinel and cleared unsafe qty cell.'
            : 'Omitted row from sanitized CSV so Shopify preserves existing inventory.',
      });

      if (mode === 'restore_fallback') {
        actionLabel = rowCategory === 'blank' ? 'FLAG_BLANK_HOLD' : 'FLAG_NA_HOLD';
        for (const qCol of qtyCols) {
          const r = parseNumberSafe(row[qCol]);
          if (r.isNaLike) updatedRow[qCol] = '';
        }
        exportQtyDisplay = '(cleared / hold)';
        updatedRow['Sanitize_Action'] = actionLabel;
        sanitizedRows.push(updatedRow);
      } else {
        actionLabel = rowCategory === 'blank' ? 'OMITTED_BLANK' : 'OMITTED_NA_TOKEN';
        exportQtyDisplay = 'OMITTED';
      }
    } else if (rowCategory === 'negative') {
      negativeCount++;
      if (mode === 'clamp_negative_to_zero') {
        actionLabel = 'CLAMPED_NEGATIVE_TO_0';
        for (const qCol of qtyCols) {
          const r = parseNumberSafe(row[qCol]);
          if (r.isNegative) updatedRow[qCol] = 0;
        }
        exportQtyDisplay = 0;
        sanitizedRows.push(updatedRow);
        issues.push({
          severity: 'warning',
          itemKey: skuLabel,
          scope: `Row ${rowNum} · ${offendingCol}`,
          issue: `Negative supplier stock "${offendingRaw}" clamped to 0.`,
          impact: 'Supplier oversold/backorder indicator cannot be imported negatively as available stock.',
          fixApplied: `Clamped ${offendingRaw} → 0 per selected clamp mode.`,
        });
      } else if (mode === 'restore_fallback') {
        actionLabel = 'FLAG_NEGATIVE_HOLD';
        for (const qCol of qtyCols) {
          const r = parseNumberSafe(row[qCol]);
          if (r.isNegative) updatedRow[qCol] = '';
        }
        exportQtyDisplay = '(cleared / hold)';
        updatedRow['Sanitize_Action'] = actionLabel;
        sanitizedRows.push(updatedRow);
        issues.push({
          severity: 'critical',
          itemKey: skuLabel,
          scope: `Row ${rowNum} · ${offendingCol}`,
          issue: `Negative quantity "${offendingRaw}" detected in "${offendingCol}".`,
          impact: 'Negative supplier values fail import or misstate warehouse stock.',
          fixApplied: 'Flagged with Sanitize_Action sentinel and cleared unsafe cell.',
        });
      } else {
        actionLabel = 'OMITTED_NEGATIVE';
        exportQtyDisplay = 'OMITTED';
        issues.push({
          severity: 'critical',
          itemKey: skuLabel,
          scope: `Row ${rowNum} · ${offendingCol}`,
          issue: `Negative quantity "${offendingRaw}" detected in "${offendingCol}".`,
          impact: 'Importing negative supplier quantities breaks Shopify inventory feeds or causes unexpected drops.',
          fixApplied: 'Omitted unsafe negative row so Shopify retains existing stock.',
        });
      }
    } else {
      if (mode === 'restore_fallback') {
        updatedRow['Sanitize_Action'] = 'KEEP_SAFE';
      }
      sanitizedRows.push(updatedRow);
    }

    auditRows.push({
      ...row,
      Sanitize_Action: actionLabel,
    });

    previewRows.push([
      rowNum,
      skuLabel,
      row[primaryQtyCol]?.trim() === '' ? '(blank)' : row[primaryQtyCol] ?? '',
      rowCategory === 'safe' ? 'Valid' : rowCategory === 'negative' ? 'Negative Stock' : 'N/A / Placeholder',
      exportQtyDisplay,
      actionLabel,
    ]);
  });

  const totalUnsafe = naBlankCount + negativeCount;
  const outputHeaders =
    mode === 'restore_fallback' ? [...parsed.headers, 'Sanitize_Action'] : parsed.headers;

  const riskLevel: ToolRunResult['riskLevel'] =
    totalUnsafe > 0 ? 'critical' : decimalCount > 0 ? 'warning' : 'healthy';

  const headline =
    totalUnsafe > 0
      ? `Quarantined ${totalUnsafe} Unsafe Supplier Rows (${naBlankCount} N/A-Blanks · ${negativeCount} Negative)`
      : `All ${parsed.rows.length} Supplier Rows Contain Valid Numeric Quantities`;

  const summary =
    totalUnsafe > 0
      ? `Detected ${naBlankCount} N/A/placeholder/blank values and ${negativeCount} negative numbers across ${parsed.rows.length} supplier rows. Exported ${sanitizedRows.length} safe rows using "${mode}".`
      : `No N/A tokens, blanks, or negative stock counts found across ${parsed.rows.length} rows.`;

  return {
    riskLevel,
    headline,
    summary,
    summaryMetrics: [
      {
        label: 'Total Supplier Rows',
        value: String(parsed.rows.length),
        subtext: `Checked column: ${primaryQtyCol}`,
        tone: 'neutral',
      },
      {
        label: 'N/A & Blank Traps',
        value: String(naBlankCount),
        subtext: 'N/A, null, TBD, Call, Backorder, -',
        tone: naBlankCount > 0 ? 'danger' : 'success',
      },
      {
        label: 'Negative Stock Rows',
        value: String(negativeCount),
        subtext: mode === 'clamp_negative_to_zero' ? 'Clamped to 0' : 'Blocked from import',
        tone: negativeCount > 0 ? (mode === 'clamp_negative_to_zero' ? 'warning' : 'danger') : 'success',
      },
      {
        label: 'Safe Exported Rows',
        value: String(sanitizedRows.length),
        subtext: `${parsed.rows.length - sanitizedRows.length} unsafe rows omitted`,
        tone: sanitizedRows.length > 0 ? 'success' : 'warning',
      },
    ],
    issues,
    tablePreview: {
      title: 'Sanitization Summary (Sanitize_Action Preview)',
      headers: ['Row #', 'SKU', 'Raw Qty', 'Detected Risk', 'Output Qty', 'Sanitize_Action'],
      rows: previewRows.slice(0, 25),
    },
    downloadableCsv: {
      filename: 'sanitized-supplier-inventory.csv',
      buttonLabel: 'Download Sanitized Shopify-Safe CSV',
      content: stringifyCsv(outputHeaders, sanitizedRows),
      mimeType: 'text/csv;charset=utf-8;',
    },
    secondaryDownload: {
      filename: 'supplier-sanitize-audit-log.csv',
      buttonLabel: 'Download Full Audit CSV (With Sanitize_Action)',
      content: stringifyCsv([...parsed.headers, 'Sanitize_Action'], auditRows),
      mimeType: 'text/csv;charset=utf-8;',
    },
    stockGuardHook: {
      ...defaultHook,
      riskBadge: totalUnsafe > 0 ? `${totalUnsafe} Zero-Coercion Traps Blocked` : 'Supplier Feed Hygiene',
    },
  };
}

// ---------------------------------------------------------------------------
// Tool 4: shopify-csv-utf8-bom-encoding-fixer
// ---------------------------------------------------------------------------

function runUtf8BomFixer(values: Record<string, string | number>): ToolRunResult {
  const raw = asString(values.rawCsv);
  const targetBom = asString(values.targetBom) || 'strip_utf8';
  const includeBom = targetBom === 'with_utf8_bom';

  const defaultHook: ToolRunResult['stockGuardHook'] = {
    riskBadge: 'Automated Encoding & Delimiter Sync',
    headline: 'Stop Fixing Excel Semicolons and BOM Headers by Hand',
    body: 'European wholesale spreadsheets arrive in semicolon-delimited Windows-1252 encoding or UTF-8 BOM that makes Shopify throw "Missing Handle column". StockGuard normalizes supplier encodings automatically inside a $0 Sandbox Plan Forever with a 20% Zero-Out Circuit Breaker and 1-Click Rollback & Zero-Write Uninstall (Starter $19 · Growth $39 · Pro $79/mo).',
    featureHighlight: '$0 Sandbox Plan Forever · Auto-Encoding Normalization · 1-Click Rollback',
  };

  if (!raw.trim()) {
    return emptyCsvResult(
      'repaired-utf8-shopify.csv',
      'Download Repaired UTF-8 Comma CSV',
      ['Handle', 'Title', 'SKU'],
      'Paste a Corrupted or European CSV to Repair',
      'Input text is empty.',
      [
        { label: 'Detected Delimiter', value: 'None', subtext: 'Awaiting CSV text', tone: 'neutral' },
        { label: 'BOM Header Status', value: 'None', subtext: 'Awaiting CSV text', tone: 'neutral' },
        { label: 'Mojibake Repairs', value: '0', subtext: '0 patterns fixed', tone: 'neutral' },
        { label: 'Comma Quote Fixes', value: '0', subtext: '0 fields wrapped', tone: 'neutral' },
      ],
      defaultHook,
      'Paste raw CSV text to detect delimiters, UTF-8 BOM headers, and mojibake characters.',
    );
  }

  const { text: withoutBom, hadBom } = stripBom(raw);
  const detectedDelimiter = detectDelimiter(withoutBom);
  const mojibakeResult = repairMojibake(withoutBom);
  const parsed = parseCsv(mojibakeResult.repaired, detectedDelimiter);

  if (parsed.headers.length === 0) {
    return emptyCsvResult(
      'repaired-utf8-shopify.csv',
      'Download Repaired UTF-8 Comma CSV',
      ['Handle', 'Title'],
      'Could Not Parse CSV Headers',
      'Unable to extract column headers from the input text.',
      [
        { label: 'Detected Delimiter', value: delimiterLabel(detectedDelimiter), subtext: 'Parsed headerless', tone: 'warning' },
        { label: 'BOM Header Status', value: hadBom ? 'Stripped' : 'Clean', subtext: 'No header row', tone: 'neutral' },
        { label: 'Mojibake Repairs', value: String(mojibakeResult.replacements), subtext: 'Text repaired', tone: 'neutral' },
        { label: 'Comma Quote Fixes', value: '0', subtext: 'No rows parsed', tone: 'neutral' },
      ],
      defaultHook,
      'Could not parse a valid CSV header row.',
    );
  }

  const issues: DiagnosticIssue[] = [];
  let quotedCommaFixes = 0;
  let jaggedRowCount = 0;

  if (hadBom) {
    issues.push({
      severity: includeBom ? 'info' : 'critical',
      itemKey: 'UTF8_BOM_HEADER',
      scope: `Header "${parsed.headers[0]}"`,
      issue: 'Detected UTF-8 Byte Order Mark (BOM: \\uFEFF / ï»¿) at start of file.',
      impact:
        'Shopify CSV import reads the BOM as part of the first column name (e.g., "ï»¿Handle") and rejects the entire file with "Missing Handle column".',
      fixApplied: includeBom
        ? 'Stripped corrupted BOM prefix and re-encoded clean standard UTF-8 BOM for Excel.'
        : 'Stripped UTF-8 BOM cleanly so Shopify reads the first header cleanly.',
    });
  }

  if (detectedDelimiter !== ',') {
    issues.push({
      severity: 'critical',
      itemKey: 'NON_COMMA_DELIMITER',
      scope: 'File Format',
      issue: `Detected ${delimiterLabel(detectedDelimiter)} delimiter instead of Shopify-required Comma (,).`,
      impact: 'Shopify parses semicolon/tab CSVs into a single merged column and fails on import.',
      fixApplied: `Converted all rows from ${delimiterLabel(detectedDelimiter)} to standard RFC-4180 comma-delimited CSV.`,
    });
  }

  if (mojibakeResult.replacements > 0) {
    issues.push({
      severity: 'warning',
      itemKey: 'MOJIBAKE_ENCODING',
      scope: `${mojibakeResult.replacements} Corrupted Sequences`,
      issue: `Detected Windows-1252 / Latin-1 double-encoded UTF-8 mojibake: ${mojibakeResult.patterns.slice(0, 6).join(', ')}.`,
      impact: 'Garbled product titles, accents, and currency symbols (£, €) display broken characters on your storefront and corrupt SKUs/options.',
      fixApplied: `Repaired ${mojibakeResult.replacements} mojibake sequences back to clean UTF-8 characters.`,
    });
  }

  if (mojibakeResult.hasReplacementChar) {
    issues.push({
      severity: 'warning',
      itemKey: 'UNICODE_REPLACEMENT_CHAR',
      scope: 'Lossy Source Encoding',
      issue: 'Found irreversible Unicode replacement character (\\uFFFD) in source text.',
      impact: 'An earlier save permanently discarded the original byte sequence before export.',
      fixApplied: 'Preserved surrounding text; manually inspect cells containing replacement characters.',
    });
  }

  // Repair jagged rows from unquoted commas in comma-delimited CSVs & count cells needing RFC-4180 quoting
  const headerCount = parsed.headers.length;
  const repairedRows: Record<string, string>[] = [];
  const previewRows: (string | number)[][] = [];

  // Re-parse original raw text before mojibake repair to build crisp before/after preview
  const rawParsedForDiff = parseCsv(withoutBom, detectedDelimiter);

  for (let rIdx = 1; rIdx < parsed.rawRows.length; rIdx++) {
    const rawCells = parsed.rawRows[rIdx];
    const rowObj: Record<string, string> = {};
    const rowFixes: string[] = [];

    if (rawCells.length > headerCount && detectedDelimiter === ',' && headerCount >= 2) {
      jaggedRowCount++;
      const overflow = rawCells.length - headerCount;
      // Heuristic: assume Handle (col 0) is single cell and trailing numeric/option columns align from right,
      // merging overflow cells into column 1 (Title/Description) if headerCount >= 3, else last column.
      const mergeIdx = headerCount >= 3 ? 1 : headerCount - 1;
      const mergedVal = rawCells
        .slice(mergeIdx, mergeIdx + overflow + 1)
        .map((c) => c.trim())
        .join(', ');
      const fixedCells = [
        ...rawCells.slice(0, mergeIdx),
        mergedVal,
        ...rawCells.slice(mergeIdx + overflow + 1),
      ];
      for (let c = 0; c < headerCount; c++) {
        rowObj[parsed.headers[c]] = (fixedCells[c] ?? '').trim();
      }
      quotedCommaFixes++;
      rowFixes.push(`Merged ${overflow} unquoted comma split(s) & RFC-4180 quoted`);
      issues.push({
        severity: 'critical',
        itemKey: rowObj[parsed.headers[0]] || `Row ${rIdx + 1}`,
        scope: `Row ${rIdx + 1}`,
        issue: `Unquoted comma split row into ${rawCells.length} columns (expected ${headerCount}).`,
        impact: 'Shifts Price, SKU, and Stock quantities out of alignment on import.',
        fixApplied: `Rejoined split field ("${mergedVal}") and wrapped in RFC-4180 quotes.`,
      });
    } else {
      if (rawCells.length < headerCount) {
        jaggedRowCount++;
        issues.push({
          severity: 'warning',
          itemKey: (rawCells[0] ?? '').trim() || `Row ${rIdx + 1}`,
          scope: `Row ${rIdx + 1}`,
          issue: `Row has only ${rawCells.length} columns (expected ${headerCount}).`,
          impact: 'Truncated row may leave trailing Shopify inventory fields blank.',
          fixApplied: 'Padded missing trailing cells to match header width.',
        });
      }
      for (let c = 0; c < headerCount; c++) {
        rowObj[parsed.headers[c]] = (rawCells[c] ?? '').trim();
      }
    }

    // Count fields containing commas (unquoted in ; / \t source) that will be RFC-4180 quoted in comma CSV
    for (const h of parsed.headers) {
      const val = rowObj[h] ?? '';
      if (val.includes(',') && detectedDelimiter !== ',') {
        quotedCommaFixes++;
        if (!rowFixes.includes('RFC-4180 quoted embedded commas')) {
          rowFixes.push('RFC-4180 quoted embedded commas');
        }
      }
    }

    const beforeRow = rawParsedForDiff.rows[rIdx - 1] ?? {};
    const changedCols: string[] = [];
    for (const h of parsed.headers) {
      if ((beforeRow[h] ?? '') !== (rowObj[h] ?? '')) {
        changedCols.push(`${beforeRow[h] ?? ''} → ${rowObj[h] ?? ''}`);
      }
    }
    if (changedCols.length > 0) {
      rowFixes.push(`UTF-8 repaired (${changedCols.length} field${changedCols.length > 1 ? 's' : ''})`);
    }
    if (hadBom && rIdx === 1) {
      rowFixes.push(includeBom ? 'Re-encoded UTF-8 BOM' : 'Stripped BOM');
    }
    if (detectedDelimiter !== ',') {
      rowFixes.push(`${detectedDelimiter === '\t' ? 'Tab' : detectedDelimiter} → ,`);
    }

    repairedRows.push(rowObj);

    const previewCol = parsed.headers[1] ?? parsed.headers[0];
    previewRows.push([
      rIdx + 1,
      rowObj[parsed.headers[0]] || `Row ${rIdx + 1}`,
      beforeRow[previewCol] ?? rawCells[1] ?? rawCells[0] ?? '',
      rowObj[previewCol] ?? rowObj[parsed.headers[0]] ?? '',
      rowFixes.length > 0 ? rowFixes.join(' · ') : 'Clean UTF-8',
    ]);
  }

  const outputCsv = stringifyCsv(parsed.headers, repairedRows, {
    includeBom,
    delimiter: ',',
  });

  const hasCritical =
    (hadBom && !includeBom) || detectedDelimiter !== ',' || jaggedRowCount > 0;
  const hasAnyFix =
    hasCritical || hadBom || mojibakeResult.replacements > 0 || mojibakeResult.hasReplacementChar;

  const riskLevel: ToolRunResult['riskLevel'] = hasCritical
    ? 'critical'
    : hasAnyFix
      ? 'warning'
      : 'healthy';

  const headline = hasAnyFix
    ? `Repaired Encoding & Formatting Across ${repairedRows.length} CSV Rows`
    : `CSV Encoding Is Already Clean UTF-8 Comma Format (${repairedRows.length} Rows)`;

  const summary = hasAnyFix
    ? `Detected ${delimiterLabel(detectedDelimiter)} delimiter${hadBom ? ' with UTF-8 BOM prefix' : ''}, repaired ${mojibakeResult.replacements} mojibake sequences, and RFC-4180 quoted ${quotedCommaFixes} comma-containing fields into ${includeBom ? 'UTF-8 with BOM' : 'standard UTF-8 (no BOM)'}.`
    : `No BOM conflict, non-comma delimiter, or Windows-1252 mojibake found across ${repairedRows.length} rows.`;

  return {
    riskLevel,
    headline,
    summary,
    summaryMetrics: [
      {
        label: 'Detected Delimiter',
        value: delimiterLabel(detectedDelimiter),
        subtext: detectedDelimiter === ',' ? 'Shopify-ready' : 'Converted → Comma (,)',
        tone: detectedDelimiter === ',' ? 'success' : 'danger',
      },
      {
        label: 'BOM Header Status',
        value: hadBom ? (includeBom ? 'Re-encoded' : 'Stripped BOM') : includeBom ? 'Added BOM' : 'Clean UTF-8',
        subtext: hadBom ? 'Prevented "Missing Handle" error' : 'No BOM artifact detected',
        tone: hadBom && !includeBom ? 'danger' : 'success',
      },
      {
        label: 'Mojibake Repairs',
        value: String(mojibakeResult.replacements),
        subtext:
          mojibakeResult.patterns.length > 0
            ? mojibakeResult.patterns.slice(0, 2).join(', ')
            : 'No corrupted accents/symbols',
        tone: mojibakeResult.replacements > 0 ? 'warning' : 'success',
      },
      {
        label: 'Comma Quote Fixes',
        value: String(quotedCommaFixes),
        subtext: `${jaggedRowCount} jagged rows repaired`,
        tone: jaggedRowCount > 0 ? 'danger' : quotedCommaFixes > 0 ? 'warning' : 'success',
      },
    ],
    issues,
    tablePreview: {
      title: 'Encoding & Delimiter Repair Preview',
      headers: ['Row #', 'Key', 'Original Text', 'Repaired Output', 'Fixes Applied'],
      rows: previewRows.slice(0, 20),
    },
    downloadableCsv: {
      filename: 'repaired-utf8-shopify.csv',
      buttonLabel: includeBom
        ? 'Download UTF-8 (With BOM) Excel CSV'
        : 'Download Standard UTF-8 Shopify CSV',
      content: outputCsv,
      mimeType: 'text/csv;charset=utf-8;',
    },
    stockGuardHook: {
      ...defaultHook,
      riskBadge: hasAnyFix
        ? `${mojibakeResult.replacements + (hadBom ? 1 : 0) + (detectedDelimiter !== ',' ? 1 : 0)} Encoding Bugs Fixed`
        : 'Zero-Friction Feed Sync',
    },
  };
}

// ---------------------------------------------------------------------------
// Tool 5: shopify-duplicate-sku-barcode-finder
// ---------------------------------------------------------------------------

function runDuplicateSkuBarcodeFinder(values: Record<string, string | number>): ToolRunResult {
  const raw = asString(values.productCsv);
  const dedupeAction = asString(values.dedupeAction) || 'flag_all';
  const parsed = parseCsv(raw);

  const defaultHook: ToolRunResult['stockGuardHook'] = {
    riskBadge: 'SKU Key Integrity Guard',
    headline: 'Stop Duplicate SKUs From Cross-Contaminating Shopify Stock Syncs',
    body: 'When two Shopify variants share the same SKU, supplier feeds and 3PL webhooks overwrite the wrong product—or randomly wipe inventory across unrelated handles. StockGuard detects SKU collisions before syncing on our $0 Sandbox Plan Forever, with a 20% Zero-Out Circuit Breaker and 1-Click Rollback & Zero-Write Uninstall (Starter $19 · Growth $39 · Pro $79/mo).',
    featureHighlight: '$0 Sandbox Plan Forever · 20% Zero-Out Circuit Breaker · 1-Click Rollback',
  };

  if (parsed.headers.length === 0 || parsed.rows.length === 0) {
    return emptyCsvResult(
      'audited-shopify-products.csv',
      'Download Audited Product CSV',
      ['Handle', 'Title', 'Variant SKU', 'Variant Barcode', 'Audit Status'],
      'Paste a Shopify Product CSV to Scan SKUs & Barcodes',
      'No product or variant rows were detected in the input.',
      [
        { label: 'Rows Scanned', value: '0', subtext: 'Awaiting CSV input', tone: 'neutral' },
        { label: 'Duplicate SKUs', value: '0', subtext: 'None detected', tone: 'neutral' },
        { label: 'Missing Variant SKUs', value: '0', subtext: 'None detected', tone: 'neutral' },
        { label: 'Barcode Conflicts', value: '0', subtext: 'Cross-handle GTINs', tone: 'neutral' },
      ],
      defaultHook,
      'Input Product CSV is empty or contains no data rows.',
    );
  }

  const handleCol = findSafeColumn(parsed.headers, ['Handle', 'Product Handle']);
  const titleCol = findSafeColumn(parsed.headers, ['Title', 'Product Title']);
  const skuCol = findSafeColumn(parsed.headers, ['Variant SKU', 'SKU', 'Item SKU', 'Product SKU']);
  const barcodeCol = findSafeColumn(parsed.headers, ['Variant Barcode', 'Barcode', 'GTIN', 'UPC', 'EAN', 'ISBN']);
  const priceCol = findSafeColumn(parsed.headers, ['Variant Price', 'Price']);
  const qtyCol = findSafeColumn(
    parsed.headers,
    ['Variant Inventory Qty', 'Available', 'On hand', 'Qty', 'Quantity'],
    ['unavailable', 'committed', 'incoming'],
  );

  if (!skuCol && !barcodeCol) {
    return emptyCsvResult(
      'audited-shopify-products.csv',
      'Download Audited Product CSV',
      parsed.headers,
      'Missing Variant SKU or Variant Barcode Columns',
      `Scanned headers (${parsed.headers.join(', ')}) but found neither Variant SKU nor Variant Barcode.`,
      [
        { label: 'Rows Scanned', value: String(parsed.rows.length), subtext: 'Columns not found', tone: 'warning' },
        { label: 'Duplicate SKUs', value: '0', subtext: 'No SKU column', tone: 'neutral' },
        { label: 'Missing Variant SKUs', value: '0', subtext: 'No SKU column', tone: 'neutral' },
        { label: 'Barcode Conflicts', value: '0', subtext: 'No Barcode column', tone: 'neutral' },
      ],
      defaultHook,
      'Could not find Variant SKU or Variant Barcode columns in the CSV.',
    );
  }

  // Hash-map O(n) scan
  const skuMap = new Map<string, number[]>();
  const barcodeMap = new Map<string, number[]>();
  const barcodeHandles = new Map<string, Set<string>>();
  const missingSkuIndices = new Set<number>();
  const usedSkus = new Set<string>();

  parsed.rows.forEach((row, idx) => {
    const handle = handleCol ? (row[handleCol] ?? '').trim() : `row_${idx}`;
    const sku = skuCol ? (row[skuCol] ?? '').trim() : '';
    const barcode = barcodeCol ? (row[barcodeCol] ?? '').trim() : '';
    const price = priceCol ? (row[priceCol] ?? '').trim() : '';
    const qty = qtyCol ? (row[qtyCol] ?? '').trim() : '';

    if (sku) {
      const normSku = sku.toUpperCase();
      usedSkus.add(normSku);
      const list = skuMap.get(normSku) ?? [];
      list.push(idx);
      skuMap.set(normSku, list);
    } else if (skuCol && (price !== '' || qty !== '')) {
      // Only flag missing SKU when row represents a variant with stock or price (skip Shopify image-only rows)
      missingSkuIndices.add(idx);
    }

    if (barcode) {
      const normBc = barcode.replace(/^'/, '').trim();
      const bList = barcodeMap.get(normBc) ?? [];
      bList.push(idx);
      barcodeMap.set(normBc, bList);

      const hSet = barcodeHandles.get(normBc) ?? new Set<string>();
      hSet.add(handle.toLowerCase());
      barcodeHandles.set(normBc, hSet);
    }
  });

  const duplicateSkuKeys = new Set<string>();
  let duplicateSkuExtraCount = 0;
  for (const [normSku, indices] of skuMap.entries()) {
    if (indices.length > 1) {
      duplicateSkuKeys.add(normSku);
      duplicateSkuExtraCount += indices.length - 1;
    }
  }

  const conflictingBarcodes = new Set<string>();
  for (const [normBc, hSet] of barcodeHandles.entries()) {
    if (hSet.size > 1) {
      conflictingBarcodes.add(normBc);
    }
  }

  const issues: DiagnosticIssue[] = [];

  for (const normSku of duplicateSkuKeys) {
    const indices = skuMap.get(normSku) ?? [];
    const sampleHandles = indices
      .map((i) => (handleCol ? parsed.rows[i][handleCol] : '') || `Row ${i + 2}`)
      .slice(0, 4);
    issues.push({
      severity: 'critical',
      itemKey: parsed.rows[indices[0]][skuCol!] ?? normSku,
      scope: `${indices.length} Variants (${sampleHandles.join(', ')})`,
      issue: `Duplicate Variant SKU "${parsed.rows[indices[0]][skuCol!]}" appears on ${indices.length} rows (${indices.map((i) => `Row ${i + 2}`).join(', ')}).`,
      impact: 'Inventory sync apps, 3PLs, and CSV updates matching on SKU will cross-overwrite stock between unrelated variants.',
      fixApplied:
        dedupeAction === 'auto_suffix'
          ? `Kept first occurrence and auto-suffixed duplicates (-DUP2, -DUP3, ...).`
          : `Flagged all ${indices.length} rows with DUPLICATE_SKU in Audit Status column.`,
    });
  }

  for (const idx of missingSkuIndices) {
    const row = parsed.rows[idx];
    const handle = handleCol ? row[handleCol] : `Row ${idx + 2}`;
    const price = priceCol ? row[priceCol] : '';
    const qty = qtyCol ? row[qtyCol] : '';
    issues.push({
      severity: 'warning',
      itemKey: handle || `Row ${idx + 2}`,
      scope: `Row ${idx + 2}`,
      issue: `Empty Variant SKU on active variant with Price="${price || '—'}" and Stock="${qty || '—'}".`,
      impact: 'Cannot be matched by supplier stock CSVs, warehouse scanners, or ERP connectors.',
      fixApplied: 'Flagged MISSING_SKU in audit report; assign a unique SKU before syncing.',
    });
  }

  for (const normBc of conflictingBarcodes) {
    const indices = barcodeMap.get(normBc) ?? [];
    const handles = Array.from(barcodeHandles.get(normBc) ?? []);
    issues.push({
      severity: 'critical',
      itemKey: normBc,
      scope: `${handles.length} Different Handles`,
      issue: `Duplicate Variant Barcode / GTIN "${normBc}" shared across ${handles.length} different product handles (${handles.join(', ')}).`,
      impact: 'Breaks Shopify POS barcode scanning, Google Shopping Merchant Center GTIN uniqueness, and 3PL receiving.',
      fixApplied: 'Flagged DUPLICATE_BARCODE across colliding handles for catalog review.',
    });
  }

  // Generate output CSV & preview
  const seenSkuOccurrences = new Map<string, number>();
  const outputRows: Record<string, string>[] = [];
  const auditRows: Record<string, string>[] = [];
  const previewRows: (string | number)[][] = [];

  parsed.rows.forEach((row, idx) => {
    const rowNum = idx + 2;
    const handle = handleCol ? (row[handleCol] ?? '').trim() : '';
    const rawSku = skuCol ? (row[skuCol] ?? '').trim() : '';
    const normSku = rawSku.toUpperCase();
    const rawBarcode = barcodeCol ? (row[barcodeCol] ?? '').trim() : '';
    const normBc = rawBarcode.replace(/^'/, '').trim();

    const flags: string[] = [];
    let finalSku = rawSku;

    if (rawSku && duplicateSkuKeys.has(normSku)) {
      const occ = (seenSkuOccurrences.get(normSku) ?? 0) + 1;
      seenSkuOccurrences.set(normSku, occ);
      if (occ > 1 && dedupeAction === 'auto_suffix' && skuCol) {
        let suffixNum = occ;
        let candidate = `${rawSku}-DUP${suffixNum}`;
        while (usedSkus.has(candidate.toUpperCase())) {
          suffixNum++;
          candidate = `${rawSku}-DUP${suffixNum}`;
        }
        usedSkus.add(candidate.toUpperCase());
        finalSku = candidate;
        flags.push(`RENAMED_TO_${candidate}`);
      } else {
        flags.push('DUPLICATE_SKU');
      }
    }

    if (missingSkuIndices.has(idx)) {
      flags.push('MISSING_SKU');
    }

    if (normBc && conflictingBarcodes.has(normBc)) {
      flags.push('DUPLICATE_BARCODE_CROSS_HANDLE');
    }

    const auditStatus = flags.length > 0 ? flags.join(' | ') : 'OK';

    const outRow: Record<string, string> = { ...row };
    if (skuCol && dedupeAction === 'auto_suffix') {
      outRow[skuCol] = finalSku;
    }
    if (dedupeAction === 'flag_all') {
      outRow['Audit Status'] = auditStatus;
    }
    outputRows.push(outRow);

    auditRows.push({
      ...row,
      ...(skuCol ? { [skuCol]: finalSku, Original_SKU: rawSku } : {}),
      'Audit Status': auditStatus,
    });

    if (flags.length > 0 || parsed.rows.length <= 20) {
      previewRows.push([
        rowNum,
        handle || (titleCol ? row[titleCol] : '') || `Row ${rowNum}`,
        finalSku || '(blank)',
        rawBarcode || '(blank)',
        auditStatus,
      ]);
    }
  });

  const outputHeaders =
    dedupeAction === 'flag_all' ? [...parsed.headers, 'Audit Status'] : parsed.headers;

  const hasCritical = duplicateSkuKeys.size > 0 || conflictingBarcodes.size > 0;
  const hasWarning = missingSkuIndices.size > 0;
  const riskLevel: ToolRunResult['riskLevel'] = hasCritical
    ? 'critical'
    : hasWarning
      ? 'warning'
      : 'healthy';

  const headline =
    hasCritical || hasWarning
      ? `Found ${duplicateSkuKeys.size} Duplicate SKU Groups, ${missingSkuIndices.size} Missing SKUs & ${conflictingBarcodes.size} Barcode Collisions`
      : `All ${parsed.rows.length} Product Rows Have Unique SKUs & Cross-Handle Barcodes`;

  const summary =
    hasCritical || hasWarning
      ? `Hash-map scan across ${parsed.rows.length} rows uncovered ${duplicateSkuExtraCount} redundant duplicate SKU occurrences (${duplicateSkuKeys.size} distinct colliding SKUs), ${missingSkuIndices.size} stocked/priced variants with empty SKUs, and ${conflictingBarcodes.size} barcodes shared across multiple product handles.`
      : `Every stocked variant has a unique Variant SKU and no Variant Barcode collides across different product handles.`;

  return {
    riskLevel,
    headline,
    summary,
    summaryMetrics: [
      {
        label: 'Rows Scanned',
        value: String(parsed.rows.length),
        subtext: `${skuMap.size} unique SKUs indexed`,
        tone: 'neutral',
      },
      {
        label: 'Duplicate SKUs',
        value: String(duplicateSkuExtraCount),
        subtext: `${duplicateSkuKeys.size} colliding SKU group(s)`,
        tone: duplicateSkuExtraCount > 0 ? 'danger' : 'success',
      },
      {
        label: 'Missing Variant SKUs',
        value: String(missingSkuIndices.size),
        subtext: 'Rows with stock or price',
        tone: missingSkuIndices.size > 0 ? 'warning' : 'success',
      },
      {
        label: 'Barcode Conflicts',
        value: String(conflictingBarcodes.size),
        subtext: 'Shared across different Handles',
        tone: conflictingBarcodes.size > 0 ? 'danger' : 'success',
      },
    ],
    issues,
    tablePreview: {
      title: 'SKU & Barcode Collision Audit',
      headers: ['Row #', 'Handle', 'SKU (Output)', 'Barcode / GTIN', 'Audit Status'],
      rows: previewRows.slice(0, 25),
    },
    downloadableCsv: {
      filename:
        dedupeAction === 'auto_suffix'
          ? 'deduped-shopify-products.csv'
          : 'audited-shopify-products.csv',
      buttonLabel:
        dedupeAction === 'auto_suffix'
          ? 'Download Auto-Suffixed Product CSV'
          : 'Download Annotated CSV (With Audit Status)',
      content: stringifyCsv(outputHeaders, outputRows),
      mimeType: 'text/csv;charset=utf-8;',
    },
    secondaryDownload:
      dedupeAction === 'auto_suffix'
        ? {
            filename: 'sku-barcode-audit-report.csv',
            buttonLabel: 'Download Audit Log (Original vs Suffixed)',
            content: stringifyCsv(
              [...parsed.headers, ...(skuCol ? ['Original_SKU'] : []), 'Audit Status'],
              auditRows,
            ),
            mimeType: 'text/csv;charset=utf-8;',
          }
        : undefined,
    stockGuardHook: {
      ...defaultHook,
      riskBadge: hasCritical
        ? `${duplicateSkuKeys.size + conflictingBarcodes.size} Catalog Key Collisions`
        : 'Catalog Sync Protection',
    },
  };
}

// ---------------------------------------------------------------------------
// Exported ToolDefinition[] (Tools 1–5)
// ---------------------------------------------------------------------------

export const csvRescueToolsA: ToolDefinition[] = [
  // 1. shopify-csv-zero-stock-checker
  {
    slug: 'shopify-csv-zero-stock-checker',
    category: 'csv-rescue',
    shortName: 'Zero-Stock Checker',
    title: 'Shopify CSV Zero-Stock Wipeout Checker',
    seoTitle: 'Free Shopify CSV Zero-Stock Checker & Wipeout Preventer | StockGuard',
    metaDescription:
      'Compare your current Shopify store inventory against incoming supplier CSV feeds to catch "N/A" blanks, explicit zeros, and 20%+ storewide wipeouts before importing.',
    h1: 'Shopify CSV Zero-Stock Wipeout Checker',
    subtitle:
      'Diff your live Shopify inventory CSV against incoming supplier feeds to block silent "N/A" zero-coercions and trigger a Circuit Breaker before active SKUs get wiped to 0.',
    badge: 'CSV Rescue · Circuit Breaker',
    inputs: [
      {
        id: 'currentStoreCsv',
        label: 'Current Shopify Store Inventory CSV',
        type: 'csv',
        rows: 7,
        placeholder: 'Handle,Title,SKU,Location,Available\nmerino-crew,Merino Crew,MERINO-CREW-BLK-M,US Warehouse,48',
        helperText: 'Export from Shopify Admin → Products → Inventory (needs SKU and Available / On hand columns; Location optional).',
      },
      {
        id: 'supplierCsv',
        label: 'Incoming Supplier / 3PL Stock CSV',
        type: 'csv',
        rows: 7,
        placeholder: 'SKU,Location,Qty\nMERINO-CREW-BLK-M,US Warehouse,N/A',
        helperText: 'Paste the raw supplier, dropshipper, or 3PL stock spreadsheet you are preparing to import.',
      },
      {
        id: 'breakerThresholdPct',
        label: 'Zero-Out Circuit Breaker Threshold (%)',
        type: 'number',
        defaultValue: 20,
        placeholder: '20',
        helperText: 'Trips a critical Circuit Breaker if zeroed + N/A-coerced active SKUs meet or exceed this storewide percentage (default: 20%).',
      },
    ],
    sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
    sampleData: {
      breakerThresholdPct: 20,
      currentStoreCsv: [
        'Handle,Title,SKU,Location,Available',
        'merino-crew-blk,Merino Crewneck Sweater,MERINO-CREW-BLK-M,US East Warehouse,48',
        'merino-crew-nvy,Merino Crewneck Sweater,MERINO-CREW-NVY-L,US East Warehouse,32',
        'linen-shirt-wht,Coastal Linen Shirt,LINEN-SHIRT-WHT-S,US East Warehouse,19',
        'waxed-canvas-tote,Waxed Canvas Tote,CANVAS-TOTE-OLV,US East Warehouse,64',
        'stoneware-mug-12,Stoneware Coffee Mug,CERAMIC-MUG-12OZ,US East Warehouse,85',
        'espresso-tamper-58,Calibrated Espresso Tamper,ESPRESSO-TAMPER-58,US East Warehouse,14',
        'ribbed-wool-beanie,Ribbed Merino Beanie,WOOL-BEANIE-CHR,US East Warehouse,27',
        'bridle-leather-belt,Bridle Leather Belt,LEATHER-BELT-32,US East Warehouse,22',
        'vacuum-flask-750,Insulated Travel Flask,TRAVEL-FLASK-750,US East Warehouse,41',
        'combed-cotton-socks,Combed Cotton 3-Pack,COTTON-SOCKS-3PK,US East Warehouse,110',
        'organic-apron-ind,Organic Indigo Apron,APRON-IND-OS,US East Warehouse,15',
        'brass-key-clip,Solid Brass Key Clip,KEY-CLIP-BRS,US East Warehouse,53',
      ].join('\n'),
      supplierCsv: [
        'SKU,Location,Qty',
        'MERINO-CREW-BLK-M,US East Warehouse,N/A',
        'MERINO-CREW-NVY-L,US East Warehouse,#N/A',
        'LINEN-SHIRT-WHT-S,US East Warehouse,null',
        'CANVAS-TOTE-OLV,US East Warehouse,-',
        'CERAMIC-MUG-12OZ,US East Warehouse,',
        'ESPRESSO-TAMPER-58,US East Warehouse,0',
        'WOOL-BEANIE-CHR,US East Warehouse,30',
        'LEATHER-BELT-32,US East Warehouse,20',
        'TRAVEL-FLASK-750,US East Warehouse,45',
        'COTTON-SOCKS-3PK,US East Warehouse,105',
        'APRON-IND-OS,US East Warehouse,18',
        'KEY-CLIP-BRS,US East Warehouse,50',
      ].join('\n'),
    },
    run: runZeroStockChecker,
    seo: {
      painPointHeadline: 'Why One Bad Supplier CSV Silently Wipes Out Your Best-Selling Shopify Inventory',
      painPointParagraphs: [
        'Most catastrophic Shopify stockouts do not happen because you sold out—they happen because an automated script, Matrixify sheet, or manual CSV upload treated a supplier placeholder like "N/A", "#N/A", "null", "-", or a blank cell as 0. When that file hits Shopify, live inventory with dozens of units sitting on warehouse shelves flips to Out of Stock in seconds.',
        'Even worse, Shopify keeps no native "undo" button for bulk inventory CSV imports. By the time your paid Meta or Google Shopping ads burn thousands of dollars sending traffic to "Sold Out" product pages, your team is stuck scrambling through old backups trying to remember which SKUs actually had stock.',
        'This free browser-based Zero-Stock Checker solves that blind spot before you import. It diffs your incoming supplier CSV against your live Shopify baseline, separates legitimate positive updates from silent N/A zero-coercions, triggers a configurable 20% Zero-Out Circuit Breaker, and generates a Safe Patched Shopify CSV that preserves your real store counts.',
      ],
      howToSteps: [
        {
          title: 'Export Your Current Shopify Inventory',
          description:
            'In Shopify Admin, go to Products → Inventory → Export and paste the CSV into the first box. It establishes your live positive-stock baseline per SKU and Location.',
        },
        {
          title: 'Paste the Incoming Supplier or 3PL Feed',
          description:
            'Paste the vendor CSV you are about to import. Different column names like Qty, Stock, or On hand are automatically matched to your store inventory.',
        },
        {
          title: 'Review the Zero-Out % & Circuit Breaker Alert',
          description:
            'Check how many active SKUs are threatened by explicit zeros or "N/A", "#N/A", "null", "-", and blank cells. Any wave exceeding your threshold trips a critical Circuit Breaker.',
        },
        {
          title: 'Download the Safe Patched Shopify CSV',
          description:
            'Export the repaired Shopify CSV—which keeps safe positive updates while preserving currentQty on blocked rows—plus a full Audit Diff CSV for your records.',
        },
      ],
      technicalNotes: [
        'Runs 100% client-side in your browser; neither your store catalog nor supplier wholesale counts leave your machine.',
        'Matches composite (SKU, Location) keys automatically when both CSVs include a Location column, and falls back to SKU-level matching when supplier feeds omit warehouse locations.',
        'Counts each threatened active (SKU, Location) record once in Zero-Out % = (zeroedActiveCount / activeSkuCount) × 100 so duplicate supplier rows never distort your threshold calculation.',
        'Preserves currentQty on all "N/A"-like and negative supplier values unconditionally, and halts explicit 0 drops whenever the storewide Circuit Breaker trips.',
      ],
      faqs: [
        {
          question: 'Why does Shopify or Excel turn "N/A" and blanks into 0 stock?',
          answer:
            'Many ERP connectors, Google Sheets scripts, and JavaScript CSV importers coerce non-numeric strings like "N/A", "#N/A", "null", "-", or empty cells via Number(val) || 0. That turns missing data into an explicit 0 inventory overwrite.',
        },
        {
          question: 'What is a 20% Zero-Out Circuit Breaker?',
          answer:
            'A Zero-Out Circuit Breaker is a safety threshold that halts an inventory sync whenever an unusually large slice of your active catalog (default 20% or more) would suddenly drop from positive stock to 0 in a single batch—catching broken vendor feeds before they delist your store.',
        },
        {
          question: 'Does this tool modify my live Shopify store?',
          answer:
            'No. Everything runs locally in read-only mode inside your browser and outputs a downloadable Safe Patched Shopify CSV that you control.',
        },
        {
          question: 'How can I automate this Circuit Breaker on scheduled supplier syncs?',
          answer:
            'StockGuard includes the 20% Zero-Out Circuit Breaker natively alongside a $0 Sandbox Plan Forever, Immutable Pre-Sync Snapshots, and 1-Click Rollback & Zero-Write Uninstall.',
        },
      ],
    },
    communityPlaybook: {
      targetCommunities: [
        'r/shopify',
        'Shopify Community Forums',
        'r/ecommerce',
        'Shopify Partners & Developers Slack',
      ],
      searchTriggers: [
        'supplier csv set all my shopify inventory to 0',
        'shopify inventory import N/A wiped out stock',
        'how to prevent csv import from zeroing out active products shopify',
      ],
      threadArchetype: 'Post-Incident Panic / Pre-Import Vendor Feed Sanity Check',
      replyTemplate: `Oof, been burned by supplier feeds sending "N/A", "-", or blank cells that get coerced to 0 on import. Before running the CSV into Shopify Admin, you can paste both your current inventory export and the vendor sheet into this free browser-only checker (${toolUrl('shopify-csv-zero-stock-checker')}) — it runs a 20% Zero-Out Circuit Breaker locally, flags every SKU that would drop to 0, and gives you a Safe Patched CSV that preserves your existing quantities. If you end up automating daily vendor feeds later, StockGuard has a $0 Sandbox Plan forever with that exact 20% circuit breaker and 1-click rollback built in.`,
    },
  },

  // 2. shopify-inventory-csv-validator
  {
    slug: 'shopify-inventory-csv-validator',
    category: 'csv-rescue',
    shortName: 'Inventory CSV Validator',
    title: 'Shopify Inventory CSV Header & Data Validator',
    seoTitle: 'Free Shopify Inventory CSV Validator (2024+ Multi-Location & Legacy) | StockGuard',
    metaDescription:
      'Validate Shopify Inventory CSV headers, integer stock quantities, "not stocked" rules, duplicate Handle/Location rows, and formula injections before uploading.',
    h1: 'Shopify Inventory CSV Header & Data Validator',
    subtitle:
      'Catch missing Handle/SKU identifiers, fractional quantities, invalid "not stocked" cells, duplicate (Handle, Option, Location) keys, and spreadsheet formula injections before Shopify fails your import.',
    badge: 'CSV Rescue · Schema Guard',
    inputs: [
      {
        id: 'inventoryCsv',
        label: 'Shopify Inventory CSV Content',
        type: 'csv',
        rows: 8,
        placeholder:
          'Handle,Title,Option1 Name,Option1 Value,SKU,HS Code,COO,Location,Incoming,Unavailable,Committed,Available,On hand\nclassic-oxford,Classic Oxford,Size,M,OXF-M,620520,PT,Main Warehouse,0,0,0,25,25',
        helperText: 'Supports Shopify 2024+ multi-location exports (Incoming, Unavailable, Committed, Available, On hand) and legacy exports.',
      },
      {
        id: 'shopifyFormat',
        label: 'Shopify Inventory CSV Format',
        type: 'select',
        defaultValue: 'multi_location_2024',
        options: [
          {
            value: 'multi_location_2024',
            label: '2024+ Multi-Location (Incoming, Unavailable, Committed, Available, On hand)',
          },
          {
            value: 'legacy_location',
            label: 'Legacy Location CSV (Location + Available / On hand)',
          },
        ],
        helperText: 'Select the Shopify Inventory CSV schema your store uses.',
      },
    ],
    sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
    sampleData: {
      shopifyFormat: 'multi_location_2024',
      inventoryCsv: [
        'Handle,Title,Option1 Name,Option1 Value,SKU,HS Code,COO,Location,Incoming,Unavailable,Committed,Available,On hand',
        'classic-oxford-shirt,Classic Oxford Shirt,Size,Medium,OXF-WHT-M,620520,PT,US East Warehouse,10,0,2,34,36',
        'classic-oxford-shirt,Classic Oxford Shirt,Size,Large,OXF-WHT-L,620520,PT,US East Warehouse,0,0,not stocked,12.5,12.5',
        'linen-summer-tote,Linen Summer Tote,Color,Natural,,420292,IN,US East Warehouse,5,0,0,N/A,5',
        ',Merino Travel Socks,Size,One Size,SOCK-MRN-OS,611594,US,US East Warehouse,0,0,0,48,48',
        'classic-oxford-shirt,Classic Oxford Shirt,Size,Medium,OXF-WHT-M,620520,PT,US East Warehouse,0,0,1,29,30',
        'canvas-field-jacket,=CMD|\'/C calc\'!A0,Size,Large,JKT-CNV-L,620193,VN,US East Warehouse,0,0,0,18,18',
        'ceramic-pour-over,Ceramic Pour-Over,Color,Matte Black,CPO-BLK-01,691200,JP,EU Rotterdam Hub,0,0,3,not stocked,15',
        'ceramic-pour-over,Ceramic Pour-Over,Color,Matte Black,CPO-BLK-01,691200,JP,US East Warehouse,0,0,0,22,22',
      ].join('\n'),
    },
    run: runInventoryCsvValidator,
    seo: {
      painPointHeadline: 'Why Shopify Silently Rejects Half-Edited Inventory CSVs (And How to Fix Every Row First)',
      painPointParagraphs: [
        'Since Shopify introduced multi-bucket inventory tracking—Incoming, Unavailable, Committed, Available, and On hand—the Inventory CSV format has become notoriously unforgiving. A single accidental decimal like 12.5 from a warehouse export, a duplicate (Handle, Option, Location) line, or "not stocked" pasted into Committed causes the import to fail with vague errors.',
        'Manual edits in Excel introduce hidden traps too: supplier descriptions starting with "=", "+", "-", or "@" turn into active spreadsheet formula injections, while deleted Handle cells leave orphaned stock rows that Shopify refuses to match. Guessing which line out of 5,000 rows broke the upload wastes hours of back-and-forth email diagnostics with Shopify Support.',
        'Our Shopify Inventory CSV Validator checks every header and row locally against both the 2024+ multi-location spec and legacy location schemas. It flags every broken cell, deduplicates colliding location keys, neutralizes formula injections, reconciles invalid "not stocked" cells, and outputs a clean Shopify-ready CSV in one click.',
      ],
      howToSteps: [
        {
          title: 'Choose Your Shopify CSV Schema Version',
          description:
            'Select 2024+ Multi-Location (with Incoming, Unavailable, Committed, Available, On hand) or Legacy Location format.',
        },
        {
          title: 'Paste Your Shopify Inventory CSV',
          description:
            'Drop in your exported or spreadsheet-edited inventory file. Nothing is uploaded to any server.',
        },
        {
          title: 'Inspect Highlighted Import Blockers',
          description:
            'Review exact row numbers for missing Handles/SKUs, non-integer stock values, "not stocked" misuse, duplicate location rows, and formula injections.',
        },
        {
          title: 'Export the Clean Shopify-Ready CSV',
          description:
            'Download the repaired file with standardized headers, rounded integer quantities, deduplicated keys, and neutralized formula prefixes.',
        },
      ],
      technicalNotes: [
        'Validates exact Shopify Inventory header sets including Handle, Title, Option1 Name, Option1 Value, SKU, HS Code, COO, Location, Incoming, Unavailable, Committed, Available, and On hand.',
        'Distinguishes "Available" from "Unavailable" strictly during header mapping so missing Available columns are never masked by substring matches.',
        'Enforces Shopify\'s "not stocked" rule: valid only for unstocked locations in Available/On hand, never in Incoming/Unavailable/Committed or alongside positive On hand/Committed units.',
        'Neutralizes CSV formula injection payloads (=, +, -, @) on text cells with a leading apostrophe and clamps corrupted numeric buckets safely.',
      ],
      faqs: [
        {
          question: 'When is "not stocked" valid in a Shopify Inventory CSV?',
          answer:
            'In Shopify\'s 2024+ multi-location CSV, "not stocked" is only valid in Available and On hand when a variant is completely unstocked at that location. Putting "not stocked" in Incoming, Unavailable, or Committed—or alongside positive On hand counts—triggers an import error.',
        },
        {
          question: 'Why does Shopify fail when (Handle, Option, Location) repeats?',
          answer:
            'Shopify uniquely keys every inventory row by its product Handle, Option values, and Location name. Duplicate rows create ambiguous stock updates that either fail validation or overwrite earlier lines silently.',
        },
        {
          question: 'Does Shopify allow decimal quantities like 12.5 in Inventory CSVs?',
          answer:
            'No. Shopify inventory buckets strictly accept whole integers. Any fractional number from weight-based or case-pack ERP exports must be rounded to an integer before import.',
        },
        {
          question: 'How does StockGuard eliminate CSV import failures permanently?',
          answer:
            'StockGuard connects your feeds via a $0 Sandbox Plan Forever to dry-run schema and threshold checks before writing anything to Shopify, backed by 1-Click Rollback & Zero-Write Uninstall.',
        },
      ],
    },
    communityPlaybook: {
      targetCommunities: [
        'r/shopify',
        'Shopify Community Forums (Shopify Discussions)',
        'r/dropship',
        'Shopify Operations Slack',
      ],
      searchTriggers: [
        'shopify inventory csv import failed invalid value',
        'not stocked shopify csv error',
        'shopify 2024 inventory csv columns committed unavailable available on hand',
      ],
      threadArchetype: 'Merchant Stuck on Cryptic Shopify Inventory CSV Upload Error',
      replyTemplate: `Shopify's 2024 multi-location CSV is super picky—usually an upload fails because of a stray decimal (like 12.5), "not stocked" sitting inside Committed/Unavailable, a blank Handle, or a duplicate (Handle, Option, Location) row. You can paste the file into this free client-side validator (${toolUrl('shopify-inventory-csv-validator')}) to pinpoint the exact bad rows and download a cleaned CSV in seconds. And if you ever want scheduled supplier imports without manual CSV babysitting, StockGuard has a $0 Sandbox Plan forever where you can preview every sync safely before touching live stock.`,
    },
  },

  // 3. supplier-feed-na-blank-sanitizer
  {
    slug: 'supplier-feed-na-blank-sanitizer',
    category: 'csv-rescue',
    shortName: 'N/A & Blank Sanitizer',
    title: 'Supplier Feed "N/A", Blank & Negative Qty Sanitizer',
    seoTitle: 'Free Supplier CSV N/A, Blank & Negative Stock Sanitizer for Shopify | StockGuard',
    metaDescription:
      'Automatically detect and strip "N/A", "#N/A", "null", "none", "-", "TBD", "Call", "Backorder", blanks, and negative numbers from supplier CSVs before Shopify import.',
    h1: 'Supplier Feed "N/A", Blank & Negative Qty Sanitizer',
    subtitle:
      'Clean toxic vendor placeholders ("N/A", "#N/A", "null", "TBD", "Call", "Backorder", blanks) and negative stock numbers out of supplier feeds before they zero out your Shopify catalog.',
    badge: 'CSV Rescue · Feed Sanitizer',
    inputs: [
      {
        id: 'supplierCsv',
        label: 'Raw Supplier Stock Feed CSV',
        type: 'csv',
        rows: 8,
        placeholder: 'SKU,Product Name,Supplier Qty,Cost\nSUP-TEE-001,Organic Crew Tee,45,12.50\nSUP-HOOD-002,Heavyweight Hoodie,N/A,28.00',
        helperText: 'Paste any vendor or 3PL stock CSV. Price, Cost, SKU, and Weight columns are automatically ignored so only stock columns are sanitized.',
      },
      {
        id: 'handlingMode',
        label: 'Unsafe Row Handling Strategy',
        type: 'select',
        defaultValue: 'omit_unsafe_rows',
        options: [
          {
            value: 'omit_unsafe_rows',
            label: 'Omit unsafe N/A rows so Shopify keeps existing stock',
          },
          {
            value: 'restore_fallback',
            label: 'Flag & set sentinel/audit column',
          },
          {
            value: 'clamp_negative_to_zero',
            label: 'Convert negative stock to 0 while omitting N/A',
          },
        ],
        helperText: 'Choose whether to drop unsafe rows completely, flag them with a Sanitize_Action column, or clamp negative numbers to 0.',
      },
    ],
    sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
    sampleData: {
      handlingMode: 'omit_unsafe_rows',
      supplierCsv: [
        'SKU,Product Name,Supplier Qty,Wholesale Cost',
        'SUP-TEE-001,Organic Crew Tee,45,12.50',
        'SUP-HOOD-002,Heavyweight Hoodie,N/A,28.00',
        'SUP-CAP-003,Washed Twill Cap,#N/A,9.00',
        'SUP-TOTE-004,Waxed Canvas Tote,null,18.00',
        'SUP-MUG-005,Stoneware Mug,none,7.50',
        'SUP-MAT-006,Cork Yoga Mat,-,22.00',
        'SUP-BELT-007,Braided Leather Belt,   ,16.00',
        'SUP-BOT-008,Insulated Bottle,TBD,14.00',
        'SUP-LAMP-009,Brass Desk Lamp,Call,49.00',
        'SUP-CHAIR-010,Folding Camp Chair,Backorder,35.00',
        'SUP-DESK-011,Bamboo Laptop Stand,-5,24.00',
        'SUP-PAD-012,Wool Felt Desk Pad,-12,11.00',
        'SUP-CASE-013,Hardshell Carry Case,18,42.00',
      ].join('\n'),
    },
    run: runSupplierNaSanitizer,
    seo: {
      painPointHeadline: 'Why Vendor Placeholders Like "TBD", "Call", and "#N/A" Are Ticking Time Bombs in Supplier CSVs',
      painPointParagraphs: [
        'Every wholesale vendor and dropship distributor invents their own creative text for missing warehouse counts: Excel exports "#N/A", ERP dumps print "null" or "none", sales reps type "TBD", "Call", or "Backorder", and backordered fulfillment centers send "-5" or "-12". None of those values are valid Shopify inventory integers.',
        'If you feed that raw CSV straight into a bulk uploader or naive Python/Zapier automation, two disasters happen: either the import crashes midway through your catalog, or worse, your sync script silently coerces non-numeric text into 0—wiping out real inventory you actually have sitting in your own warehouse.',
        'This sanitizer scans every quantity column in your supplier feed, detects all placeholder strings, whitespace blanks, and negative numbers, and exports a clean CSV tailored to your exact workflow—whether that means omitting unsafe rows so Shopify keeps existing stock, adding a Sanitize_Action sentinel column, or clamping negative backorders to 0.',
      ],
      howToSteps: [
        {
          title: 'Paste Your Raw Supplier Spreadsheet',
          description:
            'Paste any vendor CSV containing a SKU/Handle column and one or more inventory quantity columns.',
        },
        {
          title: 'Pick Your Sanitization Strategy',
          description:
            'Omit unsafe rows so Shopify keeps existing stock, flag rows with a Sanitize_Action sentinel column, or clamp negative backorders to 0 while dropping N/A rows.',
        },
        {
          title: 'Inspect the Sanitize_Action Preview',
          description:
            'Review every quarantined "N/A", "#N/A", "null", "TBD", "Call", "Backorder", blank, and negative value row-by-row.',
        },
        {
          title: 'Download the Clean Shopify-Safe CSV',
          description:
            'Export your sanitized CSV ready for Shopify upload, plus an optional full audit log tracking every omitted or clamped SKU.',
        },
      ],
      technicalNotes: [
        'Detects case-insensitive tokens including "N/A", "#N/A", "null", "none", "-", "--", "TBD", "Call", "Backorder", "OOS", "Discontinued", "not stocked", and whitespace-only cells.',
        'Automatically excludes non-inventory numeric columns (Cost, Price, Weight, SKU, Barcode) so wholesale pricing is never misclassified as stock.',
        'Rounds fractional numeric stock values cleanly while quarantining negative numbers (-5, -12) separately from text placeholders.',
        'Outputs both the ready-to-import sanitized CSV and a secondary Audit Log CSV preserving the full Sanitize_Action trail.',
      ],
      faqs: [
        {
          question: 'Why is omitting "N/A" rows safer than replacing them with 0?',
          answer:
            'If a supplier only puts "N/A" because their API timed out or they do not track a SKU you stock in-house, replacing "N/A" with 0 wipes out real sellable stock. Omitting unsafe rows leaves Shopify\'s existing stock untouched.',
        },
        {
          question: 'When should I convert negative stock like -5 to 0?',
          answer:
            'Some 3PLs represent open customer backorders as negative available quantities (-5, -12). If you want Shopify to show Sold Out (0) instead of failing import on negative numbers, choose "Convert negative stock to 0 while omitting N/A".',
        },
        {
          question: 'Does this touch my Wholesale Cost or Price columns?',
          answer:
            'No. Quantity detection explicitly skips Price, Cost, Compare At, Weight, SKU, and Barcode headers so only inventory columns are sanitized.',
        },
        {
          question: 'Can StockGuard sanitize supplier feeds automatically every hour?',
          answer:
            'Yes! StockGuard cleans supplier feeds automatically with a 20% Zero-Out Circuit Breaker and $0 Sandbox Plan Forever (Starter $19 · Growth $39 · Pro $79/mo) plus 1-Click Rollback & Zero-Write Uninstall.',
        },
      ],
    },
    communityPlaybook: {
      targetCommunities: [
        'r/shopify',
        'r/dropship',
        'Shopify Community Forums',
        'AutoDS / DSers / Inventory Planner User Groups',
      ],
      searchTriggers: [
        'supplier csv has N/A backorder tbd shopify import error',
        'negative inventory quantity supplier csv shopify',
        'how to ignore blank qty rows in shopify csv import',
      ],
      threadArchetype: 'Merchant Cleaning Messy Wholesale/Dropship Spreadsheet Before Import',
      replyTemplate: `Wholesale vendor sheets love stuffing "N/A", "TBD", "Call", "Backorder", or "-5" into the Qty column—which either breaks Shopify imports or gets coerced to 0 stock. Drop your CSV into this free browser sanitizer (${toolUrl('supplier-feed-na-blank-sanitizer')}) and pick "Omit unsafe N/A rows so Shopify keeps existing stock" (or clamp negatives to 0 while still dropping N/A). Takes two seconds, nothing leaves your browser. Once you're tired of cleaning spreadsheets manually, StockGuard's $0 Sandbox Plan does that same quarantine + 20% circuit breaker automatically before syncing.`,
    },
  },

  // 4. shopify-csv-utf8-bom-encoding-fixer
  {
    slug: 'shopify-csv-utf8-bom-encoding-fixer',
    category: 'csv-rescue',
    shortName: 'UTF-8 & Delimiter Fixer',
    title: 'Shopify CSV UTF-8, BOM, Mojibake & Delimiter Fixer',
    seoTitle: 'Free Shopify CSV UTF-8 BOM, Mojibake & Semicolon Delimiter Fixer | StockGuard',
    metaDescription:
      'Fix European Excel semicolon delimiters, UTF-8 BOM header errors (ï»¿Handle), and garbled Windows-1252 mojibake (Ã©, â€™, Â£, â‚¬) for clean Shopify CSV imports.',
    h1: 'Shopify CSV UTF-8, BOM, Mojibake & Delimiter Fixer',
    subtitle:
      'Convert European semicolon or tab delimiters to commas, strip corrupting UTF-8 BOM prefixes, repair garbled Windows-1252 mojibake (Ã©, â€™, Â£, â‚¬), and quote unescaped commas in RFC-4180 UTF-8.',
    badge: 'CSV Rescue · Encoding Repair',
    inputs: [
      {
        id: 'rawCsv',
        label: 'Raw Corrupted / European Excel CSV',
        type: 'csv',
        rows: 8,
        placeholder: 'ï»¿Handle;Title;Option1 Value;Variant Price\ncafe-mug;CafÃ© Mug, 12oz;CrÃ¨me;18.50',
        helperText: 'Paste CSV content with semicolon (;), tab (\\t), or pipe (|) delimiters, BOM prefixes, or garbled Ã© / â€™ / Â£ / â‚¬ mojibake.',
      },
      {
        id: 'targetBom',
        label: 'Output UTF-8 BOM Setting',
        type: 'select',
        defaultValue: 'strip_utf8',
        options: [
          {
            value: 'strip_utf8',
            label: 'Standard UTF-8 (No BOM - Best for Shopify)',
          },
          {
            value: 'with_utf8_bom',
            label: 'UTF-8 with BOM (Excel-friendly)',
          },
        ],
        helperText: 'Shopify recommends Standard UTF-8 without BOM; choose UTF-8 with BOM only if reopening in legacy Windows Excel.',
      },
    ],
    sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
    sampleData: {
      targetBom: 'strip_utf8',
      rawCsv: [
        'ï»¿Handle;Title;Option1 Value;Variant SKU;Variant Price;Variant Inventory Qty',
        'cafe-au-lait-mug;CafÃ© au Lait Ceramic Mug, 12oz;CrÃ¨me BrÃ»lÃ©e;MUG-CAF-12;18.50;42',
        'mens-chelsea-boot;Menâ€™s Chelsea Boot â€” Handcrafted;Chestnut, EU 43;BOOT-CHS-43;Â£145.00;16',
        'berlin-wool-coat;MÃ¼nchen Merino Coat;Midnight Navy, L;COAT-MUN-L;â‚¬220.00;9',
        'rose-silk-scarf;RosÃ© Silk Scarf, 100% Mulberry;Champagne;SCRF-ROS-01;65.00;28',
      ].join('\n'),
    },
    run: runUtf8BomFixer,
    seo: {
      painPointHeadline: 'Why Excel Breaks Shopify CSVs With Semicolons, Invisible BOMs, and "Ã©" Garbled Text',
      painPointParagraphs: [
        'Opening and saving a Shopify CSV in Microsoft Excel—especially on European or regional Windows locales—is the #1 cause of mystery import crashes. Excel quietly replaces standard commas with semicolons (;), prepends an invisible UTF-8 Byte Order Mark (ï»¿) that turns "Handle" into an unrecognized column, and scrambles accented letters and currency signs into Windows-1252 mojibake like "CafÃ©", "Menâ€™s", "Â£", and "â‚¬".',
        'Manually running Find & Replace on semicolons inside Notepad makes things even worse: any product title or variant option containing a real comma (like "Chestnut, EU 43") gets split into extra columns, shifting every Price and Inventory Qty cell one column to the right.',
        'This browser-based Encoding & Delimiter Fixer strips invisible BOM prefixes, auto-detects semicolon/tab/pipe delimiters, repairs over 40 common UTF-8/Windows-1252 mojibake sequences, properly RFC-4180 quotes fields containing commas, and outputs spotless UTF-8 ready for Shopify.',
      ],
      howToSteps: [
        {
          title: 'Paste the Garbled or Excel-Saved CSV',
          description:
            'Paste your raw file text directly—even if it shows "ï»¿", semicolons, tabs, or corrupted Ã© / â€™ / Â£ / â‚¬ characters.',
        },
        {
          title: 'Select Standard UTF-8 or Excel BOM Output',
          description:
            'Keep Standard UTF-8 (No BOM) for direct Shopify Admin upload, or pick UTF-8 with BOM if you need to reopen it safely in Windows Excel.',
        },
        {
          title: 'Review Every Repaired Pattern & Delimiter Change',
          description:
            'Verify the detected delimiter conversion, BOM removal, exact mojibake character counts, and RFC-4180 comma-quoting fixes.',
        },
        {
          title: 'Download the Clean RFC-4180 UTF-8 CSV',
          description:
            'Save the repaired comma-delimited UTF-8 file and import it cleanly into Shopify without garbled titles or column-shift errors.',
        },
      ],
      technicalNotes: [
        'Detects both raw Unicode BOM (\\uFEFF) and Latin-1 rendered BOM ("ï»¿") via stripBom before parsing column headers.',
        'Scores comma (,), semicolon (;), tab (\\t), and pipe (|) delimiters outside quoted cells to convert European Excel or TSV files safely into comma-delimited CSV.',
        'Reverses double-encoded UTF-8 mojibake across accented European characters (é, è, ü, ö, ä, ñ, ç), smart punctuation (’ “ ” — – …), and currency symbols (£, €).',
        'Automatically wraps comma-containing fields in RFC-4180 double quotes and detects jagged rows caused by unquoted commas in comma-delimited sources.',
      ],
      faqs: [
        {
          question: 'Why does Shopify say "Missing Handle column" when Handle is clearly in cell A1?',
          answer:
            'A hidden UTF-8 BOM (\\uFEFF or ï»¿) sits right before the word "Handle", making Shopify read the first header as "\\uFEFFHandle". Stripping the BOM fixes this immediately.',
        },
        {
          question: 'Why did my product titles turn into "CafÃ©" and "Menâ€™s"?',
          answer:
            'That happens when a UTF-8 file is opened as Windows-1252/Latin-1 in Excel and re-saved. Every multi-byte UTF-8 character splits into two or three garbled Latin-1 characters (mojibake).',
        },
        {
          question: 'What happens to commas inside product titles when converting from semicolons?',
          answer:
            'Any field containing a comma (such as "Ceramic Mug, 12oz") is automatically wrapped in double quotes ("Ceramic Mug, 12oz") per RFC-4180 so Shopify never splits the title into extra columns.',
        },
        {
          question: 'Can StockGuard handle messy supplier CSV encodings automatically?',
          answer:
            'Yes—StockGuard automatically normalizes incoming supplier CSV encodings and delimiters on our $0 Sandbox Plan Forever, backed by a 20% Zero-Out Circuit Breaker and 1-Click Rollback & Zero-Write Uninstall.',
        },
      ],
    },
    communityPlaybook: {
      targetCommunities: [
        'r/shopify',
        'Shopify Community Forums (EU/DE/FR/UK Stores)',
        'r/excel',
        'Shopify Merchants Facebook Groups',
      ],
      searchTriggers: [
        'shopify csv missing handle header excel',
        'shopify csv semicolon instead of comma european excel',
        'fix Ã© â€™ mojibake in shopify product csv',
      ],
      threadArchetype: 'European / Excel User Hit by "Missing Handle" or Garbled Accents on CSV Import',
      replyTemplate: `Classic Excel trap—European Excel saves with semicolons (;) instead of commas, prepends a hidden BOM (ï»¿) that makes Shopify fail with "Missing Handle", and scrambles accents into Ã© / â€™ / â‚¬. Paste the raw CSV text into this free browser fixer (${toolUrl('shopify-csv-utf8-bom-encoding-fixer')})—it strips the BOM, repairs the mojibake, converts semicolons to comma-delimited RFC-4180 UTF-8 (quoting any embedded commas properly), and lets you download a clean Shopify-ready CSV. If you automate vendor feeds regularly, StockGuard's $0 Sandbox Plan handles encoding cleanup + zero-out safety checks automatically.`,
    },
  },

  // 5. shopify-duplicate-sku-barcode-finder
  {
    slug: 'shopify-duplicate-sku-barcode-finder',
    category: 'csv-rescue',
    shortName: 'Duplicate SKU & Barcode Finder',
    title: 'Shopify Duplicate SKU, Missing SKU & Cross-Handle Barcode Finder',
    seoTitle: 'Free Shopify Duplicate SKU & Barcode GTIN Conflict Finder | StockGuard',
    metaDescription:
      'Scan Shopify Product CSV exports with instant hash-map lookup to uncover duplicate Variant SKUs, missing SKUs on stocked variants, and cross-handle barcode conflicts.',
    h1: 'Shopify Duplicate SKU, Missing SKU & Cross-Handle Barcode Finder',
    subtitle:
      'Find duplicate Variant SKUs, unkeyed variants with live stock or price, and colliding GTIN barcodes across different product handles before inventory syncs cross-overwrite your catalog.',
    badge: 'CSV Rescue · Catalog Integrity',
    inputs: [
      {
        id: 'productCsv',
        label: 'Shopify Product Export CSV',
        type: 'csv',
        rows: 8,
        placeholder:
          'Handle,Title,Option1 Value,Variant SKU,Variant Barcode,Variant Price,Variant Inventory Qty\nlinen-shirt,Linen Shirt,Small,LIN-S,012345678905,68.00,25',
        helperText: 'Export from Shopify Admin → Products → Export. Extra image-only rows without stock or price are automatically ignored.',
      },
      {
        id: 'dedupeAction',
        label: 'Duplicate SKU Handling Mode',
        type: 'select',
        defaultValue: 'flag_all',
        options: [
          {
            value: 'flag_all',
            label: 'Keep rows + add Audit Status column',
          },
          {
            value: 'auto_suffix',
            label: 'Auto-suffix duplicate SKUs (-DUP2, -DUP3)',
          },
        ],
        helperText: 'Choose whether to annotate rows with an Audit Status column or automatically make duplicate SKUs unique.',
      },
    ],
    sampleButtonLabel: 'Load Sample Faulty Shopify CSV / Demo Data',
    sampleData: {
      dedupeAction: 'flag_all',
      productCsv: [
        'Handle,Title,Option1 Value,Variant SKU,Variant Barcode,Variant Price,Variant Inventory Qty,Image Src',
        'classic-linen-shirt,Classic Linen Shirt,Small / White,LIN-WHT-S,012345678905,68.00,25,https://cdn.shopify.com/linen-1.jpg',
        'classic-linen-shirt,Classic Linen Shirt,Medium / White,LIN-WHT-M,012345678912,68.00,18,https://cdn.shopify.com/linen-1.jpg',
        'classic-linen-shirt,Classic Linen Shirt,,,,, ,https://cdn.shopify.com/linen-alt.jpg',
        'summer-resort-shirt,Summer Resort Shirt,Small / Ivory,LIN-WHT-S,012345678929,74.00,14,https://cdn.shopify.com/resort-1.jpg',
        'summer-resort-shirt,Summer Resort Shirt,Large / Ivory,LIN-WHT-S,012345678936,74.00,9,https://cdn.shopify.com/resort-2.jpg',
        'canvas-weekender,Canvas Weekender Bag,Olive,,012345678943,120.00,11,https://cdn.shopify.com/bag-1.jpg',
        'leather-duffel,Leather Duffel Bag,Cognac,DUF-COG-01,012345678905,245.00,7,https://cdn.shopify.com/duffel-1.jpg',
        'merino-beanie,Merino Ribbed Beanie,Charcoal,BEA-CHR-01,012345678950,38.00,42,https://cdn.shopify.com/beanie-1.jpg',
        'merino-beanie-gift,Merino Gift Edition,Charcoal,BEA-CHR-GIFT,012345678950,45.00,12,https://cdn.shopify.com/beanie-gift.jpg',
      ].join('\n'),
    },
    run: runDuplicateSkuBarcodeFinder,
    seo: {
      painPointHeadline: 'Why Shopify Allows Duplicate SKUs—And How They Quietly Corrupt Your Inventory Syncs',
      painPointParagraphs: [
        'Shopify does not enforce unique Variant SKUs or unique Barcodes across your catalog. When staff duplicate an existing product to launch a new colorway or seasonal edition, the old Variant SKU and GTIN barcode frequently tag along unnoticed—leaving two completely different products sharing the exact same SKU.',
        'That hidden collision turns toxic the moment you connect a 3PL warehouse, ERP, bundle tool, or supplier CSV sync. Because external systems identify products by SKU, an incoming stock update for "LIN-WHT-S" randomly updates only the first variant—or overwrites both products with conflicting counts—while colliding barcodes break POS barcode scanning and Google Merchant Center feeds.',
        'Our Duplicate SKU & Barcode Finder uses O(n) hash maps inside your browser to scan thousands of variants instantly. It skips Shopify multi-image filler rows cleanly, flags empty SKUs on stocked or priced variants, spots GTINs duplicated across different Handles, and exports either an annotated Audit CSV or an auto-suffixed CSV (-DUP2, -DUP3) with collision-free SKUs.',
      ],
      howToSteps: [
        {
          title: 'Export Your Shopify Product CSV',
          description:
            'Export All Products from Shopify Admin → Products → Export and paste the CSV text into the analyzer.',
        },
        {
          title: 'Choose Annotation or Auto-Suffix Resolution',
          description:
            'Keep rows intact with an Audit Status column for manual review, or automatically suffix colliding SKUs (-DUP2, -DUP3) while guarding against new collisions.',
        },
        {
          title: 'Review SKU, Missing-Key, and Barcode Alerts',
          description:
            'Inspect duplicate Variant SKUs, active priced/stocked variants missing a SKU, and Barcodes shared across separate product Handles.',
        },
        {
          title: 'Download the Audited or Deduplicated CSV',
          description:
            'Export your annotated catalog report or clean auto-suffixed CSV ready for team cleanup and re-import.',
        },
      ],
      technicalNotes: [
        'Scans Variant SKU and Variant Barcode columns via linear O(n) Map<string, number[]> hash lookups so large catalogs evaluate instantaneously.',
        'Normalizes SKUs case-insensitively during collision checks because most 3PLs, ERPs, and warehouse scanners treat "SKU-1" and "sku-1" as identical.',
        'Distinguishes genuine variants (rows containing Variant Price or Variant Inventory Qty) from Shopify multi-image rows where Variant SKU is intentionally blank.',
        'Flags Variant Barcode / GTIN collisions specifically across distinct product Handles and guarantees auto-generated -DUP2/-DUP3 suffixes never collide with existing SKUs.',
      ],
      faqs: [
        {
          question: 'Why does Shopify let two products have the exact same SKU?',
          answer:
            'Shopify keys products internally by numeric Variant ID rather than SKU, so Admin saves duplicate SKUs without warning—even though 3PLs, POS scanners, and CSV inventory syncs break on duplicates.',
        },
        {
          question: 'Will this tool flag Shopify extra image rows as "Missing SKU"?',
          answer:
            'No. Multi-image rows in a Shopify Product CSV have blank Variant Price and blank Variant Inventory Qty. Only rows with stock or price and a blank SKU are flagged.',
        },
        {
          question: 'Should I use Auto-Suffix (-DUP2) directly on a live store?',
          answer:
            'Use Auto-Suffix when you want unique placeholder SKUs ready for cleanup, or download the Audit Status CSV first if your 3PL/ERP already expects specific SKU naming conventions.',
        },
        {
          question: 'How does StockGuard handle duplicate or shared SKUs safely?',
          answer:
            'StockGuard lets you test catalog syncs and Shared-Component Bundle Sync in a $0 Sandbox Plan Forever without mutating Shopify until approved, backed by 1-Click Rollback & Zero-Write Uninstall.',
        },
      ],
    },
    communityPlaybook: {
      targetCommunities: [
        'r/shopify',
        'Shopify Community Forums',
        'r/FulfillmentByAmazon',
        'r/ecommerce',
      ],
      searchTriggers: [
        'find duplicate skus in shopify catalog csv',
        'shopify duplicate barcode across products pos error',
        'why does shopify allow duplicate skus',
      ],
      threadArchetype: 'Catalog Cleanup After Duplicating Products or Before 3PL / ERP Onboarding',
      replyTemplate: `Shopify doesn't block duplicate SKUs or barcodes natively, so duplicating products almost always leaves hidden SKU collisions before a 3PL or POS rollout. You can drop your Shopify Product CSV export into this free browser scanner (${toolUrl('shopify-duplicate-sku-barcode-finder')})—it ignores extra image-only rows, flags duplicate Variant SKUs, missing SKUs on stocked/priced variants, and cross-handle barcode conflicts, and lets you export an Audit Status CSV (or auto-suffix duplicates with -DUP2/-DUP3). When you hook up supplier or bundle syncs afterward, StockGuard also offers a $0 Sandbox Plan forever so you can verify SKU mapping safely before writing to Shopify.`,
    },
  },
];
