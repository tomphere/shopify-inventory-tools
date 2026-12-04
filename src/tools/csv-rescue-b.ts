import type {
  DiagnosticIssue,
  SummaryMetric,
  TablePreview,
  ToolDefinition,
  ToolRunResult,
} from '@/lib/types';
import {
  findColumn,
  formatCurrency,
  formatNumber,
  normalizeHeader,
  parseCsv,
  parseNumberSafe,
  stringifyCsv,
} from '@/lib/csv';

/* -------------------------------------------------------------------------- */
/* Shared Helpers                                                             */
/* -------------------------------------------------------------------------- */

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function asBoundNumber(
  value: unknown,
  fallback: number,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const parsed = parseNumberSafe(
    typeof value === 'number' || typeof value === 'string' ? value : undefined,
  );
  if (parsed.value === null || !Number.isFinite(parsed.value)) return fallback;
  if (parsed.value < min || parsed.value > max) return fallback;
  return parsed.value;
}

function findExactColumn(headers: string[], exactCandidates: string[]): string | undefined {
  const normalizedCandidates = exactCandidates.map(normalizeHeader);
  for (const cand of normalizedCandidates) {
    const exact = headers.find((h) => normalizeHeader(h) === cand);
    if (exact) return exact;
  }
  return undefined;
}

function getExactCell(
  row: Record<string, string>,
  headers: string[],
  exactCandidates: string[],
): string {
  const col = findExactColumn(headers, exactCandidates);
  return col ? (row[col] ?? '').trim() : '';
}

function getFlexibleCell(
  row: Record<string, string>,
  headers: string[],
  exactCandidates: string[],
  fallbackCandidates: string[] = [],
): string {
  const exact = findExactColumn(headers, exactCandidates);
  if (exact) return (row[exact] ?? '').trim();
  if (fallbackCandidates.length > 0) {
    const fb = findColumn(headers, fallbackCandidates);
    if (fb) return (row[fb] ?? '').trim();
  }
  return '';
}

function isImageOnlyRow(row: Record<string, string>, headers: string[]): boolean {
  const imageSrc = getExactCell(row, headers, ['Image Src', 'Image URL', 'Image Position', 'Image Alt Text']);
  if (!imageSrc) return false;

  const variantIndicators = [
    getExactCell(row, headers, ['Variant SKU', 'SKU']),
    getExactCell(row, headers, ['Option1 Value']),
    getExactCell(row, headers, ['Option2 Value']),
    getExactCell(row, headers, ['Option3 Value']),
    getExactCell(row, headers, ['Variant Price', 'Price']),
    getExactCell(row, headers, ['Variant Compare At Price', 'Compare At Price']),
    getExactCell(row, headers, ['Variant Inventory Qty', 'Available', 'On hand']),
    getExactCell(row, headers, ['Variant Barcode', 'Barcode']),
  ];
  return variantIndicators.every((v) => v === '');
}

function computeRiskLevel(issues: DiagnosticIssue[]): 'critical' | 'warning' | 'healthy' {
  if (issues.some((i) => i.severity === 'critical')) return 'critical';
  if (issues.some((i) => i.severity === 'warning')) return 'warning';
  return 'healthy';
}

function capPreviewRows<T>(rows: T[], limit = 60): T[] {
  return rows.slice(0, limit);
}

function humanizeHandle(handle: string): string {
  const cleaned = handle
    .trim()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ');
  if (!cleaned) return 'Untitled Product';
  return cleaned.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function normalizeSkuKey(raw: string): string {
  const collapsed = raw.trim().toUpperCase().replace(/[\s\-_]+/g, '');
  if (!collapsed) return '';
  return collapsed.replace(/^0+(?=[A-Z0-9])/, '');
}

function makeEmptyCsvResult(params: {
  headline: string;
  summary: string;
  metricLabels: [string, string, string, string];
  itemKey: string;
  issueText: string;
  impactText: string;
  fixText: string;
  filename: string;
  buttonLabel: string;
  csvHeaders: string[];
  tableTitle: string;
  stockGuardHook: ToolRunResult['stockGuardHook'];
}): ToolRunResult {
  const summaryMetrics: SummaryMetric[] = params.metricLabels.map((label, idx) => ({
    label,
    value: '0',
    subtext: idx === 0 ? 'Awaiting CSV data' : 'No rows analyzed',
    tone: idx === 0 ? 'warning' : 'neutral',
  }));

  const issues: DiagnosticIssue[] = [
    {
      severity: 'warning',
      itemKey: params.itemKey,
      scope: 'CSV Input',
      issue: params.issueText,
      impact: params.impactText,
      fixApplied: params.fixText,
    },
  ];

  const content = stringifyCsv(params.csvHeaders, [], { includeBom: false });

  return {
    riskLevel: 'warning',
    headline: params.headline,
    summary: params.summary,
    summaryMetrics,
    issues,
    tablePreview: {
      title: params.tableTitle,
      headers: params.csvHeaders,
      rows: [],
    },
    downloadableCsv: {
      filename: params.filename,
      buttonLabel: params.buttonLabel,
      content,
      mimeType: 'text/csv;charset=utf-8;',
    },
    stockGuardHook: params.stockGuardHook,
  };
}

/* -------------------------------------------------------------------------- */
/* Tool 6: Shopify Product CSV Diff Viewer                                    */
/* -------------------------------------------------------------------------- */

interface DiffRecord {
  key: string;
  handle: string;
  title: string;
  sku: string;
  status: string;
  priceRaw: string;
  price: number | null;
  priceMalformed: boolean;
  compareAtRaw: string;
  qtyRaw: string;
  qty: number | null;
  qtyMalformed: boolean;
}

function parseDiffCatalog(rawCsv: string): {
  parsed: ReturnType<typeof parseCsv>;
  records: Map<string, DiffRecord>;
  totalVariants: number;
} {
  const parsed = parseCsv(rawCsv);
  const records = new Map<string, DiffRecord>();
  if (parsed.rows.length === 0) {
    return { parsed, records, totalVariants: 0 };
  }

  const headers = parsed.headers;
  const priceCol = findExactColumn(headers, ['Variant Price', 'Price']);
  const compareCol = findExactColumn(headers, ['Variant Compare At Price', 'Compare At Price']);
  const qtyCol = findExactColumn(headers, [
    'Variant Inventory Qty',
    'On hand',
    'On hand (new)',
    'Available',
    'Available (not editable)',
    'Qty',
  ]);
  const locCol = findExactColumn(headers, ['Location', 'Location Name']);

  const baseCounts = new Map<string, number>();
  const rawEntries: { baseKey: string; location: string; rec: DiffRecord }[] = [];

  parsed.rows.forEach((row, idx) => {
    if (isImageOnlyRow(row, headers)) return;

    const sku = getExactCell(row, headers, ['Variant SKU', 'SKU']);
    const handle = getExactCell(row, headers, ['Handle', 'Product Handle']);
    const title = getExactCell(row, headers, ['Title', 'Product Title']);
    const opt1 = getExactCell(row, headers, ['Option1 Value']);
    const opt2 = getExactCell(row, headers, ['Option2 Value']);
    const opt3 = getExactCell(row, headers, ['Option3 Value']);
    const status = getExactCell(row, headers, ['Status']).toLowerCase();
    const location = locCol ? (row[locCol] ?? '').trim() : '';

    const priceRaw = priceCol ? (row[priceCol] ?? '').trim() : '';
    const compareAtRaw = compareCol ? (row[compareCol] ?? '').trim() : '';
    const qtyRaw = qtyCol ? (row[qtyCol] ?? '').trim() : '';

    const priceParsed = priceRaw !== '' ? parseNumberSafe(priceRaw) : null;
    const qtyParsed = qtyRaw !== '' ? parseNumberSafe(qtyRaw) : null;

    let baseKey = sku;
    if (!baseKey) {
      const fallbackParts = [handle, opt1, opt2, opt3].filter((p) => p !== '');
      baseKey = fallbackParts.length > 0 ? fallbackParts.join(' | ') : `Row-${idx + 2}`;
    }

    baseCounts.set(baseKey, (baseCounts.get(baseKey) ?? 0) + 1);
    rawEntries.push({
      baseKey,
      location,
      rec: {
        key: baseKey,
        handle,
        title,
        sku,
        status,
        priceRaw,
        price: priceParsed ? priceParsed.value : null,
        priceMalformed: Boolean(priceRaw !== '' && priceParsed?.isNaLike),
        compareAtRaw,
        qtyRaw,
        qty: qtyParsed ? qtyParsed.value : null,
        qtyMalformed: Boolean(qtyRaw !== '' && qtyParsed?.isNaLike),
      },
    });
  });

  const seenKeyCounts = new Map<string, number>();
  for (const entry of rawEntries) {
    let finalKey = entry.baseKey;
    if ((baseCounts.get(entry.baseKey) ?? 0) > 1 && entry.location) {
      finalKey = `${entry.baseKey} @ ${entry.location}`;
    }
    const seen = seenKeyCounts.get(finalKey) ?? 0;
    seenKeyCounts.set(finalKey, seen + 1);
    if (seen > 0) {
      finalKey = `${finalKey} (#${seen + 1})`;
    }
    entry.rec.key = finalKey;
    records.set(finalKey, entry.rec);
  }

  return { parsed, records, totalVariants: records.size };
}

function runProductCsvDiff(values: Record<string, string | number>): ToolRunResult {
  const oldCsv = asString(values.oldCsv);
  const newCsv = asString(values.newCsv);
  const priceDropAlertPct = asBoundNumber(values.priceDropAlertPct, 20, 1, 100);

  const diffHeaders = [
    'SKU / Key',
    'Handle',
    'Title',
    'Change Type',
    'Severity',
    'Old Status',
    'New Status',
    'Old Price',
    'New Price',
    'Price Change %',
    'Old Qty',
    'New Qty',
    'Qty Delta',
    'Audit Notes',
  ];

  const stockGuardHook: ToolRunResult['stockGuardHook'] = {
    riskBadge: 'Pre-Import Diff Guard',
    headline: 'Stop Silent Price Crashes & Zero-Stock Wipeouts Before They Go Live',
    body: 'StockGuard runs automated pre-sync diffs in the $0 Sandbox Plan Forever, trips a 20% Zero-Out Circuit Breaker if supplier feeds slash stock or prices, and takes immutable snapshots for 1-Click Rollback.',
    featureHighlight:
      '20% Zero-Out Circuit Breaker · 1-Click Rollback & Zero-Write Uninstall · Starter $19 / Growth $39 / Pro $79/mo',
  };

  if (!oldCsv.trim() || !newCsv.trim()) {
    const missingWhich =
      !oldCsv.trim() && !newCsv.trim()
        ? 'Both baseline (Old) and updated (New) CSVs are empty.'
        : !oldCsv.trim()
          ? 'Baseline (Old) CSV is empty.'
          : 'Updated (New) CSV is empty.';

    return makeEmptyCsvResult({
      headline: 'Upload or Paste Both Old & New Shopify CSVs to Run a Diff Audit',
      summary: `${missingWhich} Provide both CSV exports to detect severe price drops, status downgrades, stock zero-outs, and missing SKUs.`,
      metricLabels: ['Baseline SKUs', 'Updated SKUs', 'Critical Risks', 'Total Changes'],
      itemKey: 'CSV-DIFF-INPUT',
      issueText: missingWhich,
      impactText: 'Cannot calculate SKU-level deltas without both a baseline and updated CSV.',
      fixText: 'Paste both CSVs or click Load Sample Faulty Shopify CSV to inspect a real diff.',
      filename: 'shopify-csv-diff-audit.csv',
      buttonLabel: 'Download Diff Audit CSV',
      csvHeaders: diffHeaders,
      tableTitle: 'Row-by-Row Diff Audit Preview',
      stockGuardHook,
    });
  }

  const oldCat = parseDiffCatalog(oldCsv);
  const newCat = parseDiffCatalog(newCsv);

  if (oldCat.totalVariants === 0 || newCat.totalVariants === 0) {
    return makeEmptyCsvResult({
      headline: 'One or Both CSV Inputs Contain Headers Only (0 Data Rows)',
      summary: `Baseline rows: ${oldCat.totalVariants}, Updated rows: ${newCat.totalVariants}. Ensure both CSVs include at least one product or inventory row.`,
      metricLabels: ['Baseline SKUs', 'Updated SKUs', 'Critical Risks', 'Total Changes'],
      itemKey: 'CSV-DIFF-EMPTY-ROWS',
      issueText: 'At least one uploaded CSV has zero product/variant data rows.',
      impactText: 'Importing an empty or header-only CSV risks wiping catalog records or aborting updates.',
      fixText: 'Verify your CSV export includes product/variant rows and re-run the diff.',
      filename: 'shopify-csv-diff-audit.csv',
      buttonLabel: 'Download Diff Audit CSV',
      csvHeaders: diffHeaders,
      tableTitle: 'Row-by-Row Diff Audit Preview',
      stockGuardHook,
    });
  }

  const allKeys: string[] = [];
  const seen = new Set<string>();
  for (const key of oldCat.records.keys()) {
    if (!seen.has(key)) {
      seen.add(key);
      allKeys.push(key);
    }
  }
  for (const key of newCat.records.keys()) {
    if (!seen.has(key)) {
      seen.add(key);
      allKeys.push(key);
    }
  }

  const issues: DiagnosticIssue[] = [];
  const diffRows: {
    rank: number;
    row: Record<string, string | number>;
  }[] = [];

  let changedCount = 0;
  let criticalCount = 0;
  let warningCount = 0;
  let addedCount = 0;
  let deletedCount = 0;
  let priceDropCount = 0;
  let invDropCount = 0;
  let statusDowngradeCount = 0;

  for (const key of allKeys) {
    const oldRec = oldCat.records.get(key);
    const newRec = newCat.records.get(key);

    if (oldRec && !newRec) {
      deletedCount++;
      changedCount++;
      warningCount++;
      const hasStock = (oldRec.qty ?? 0) > 0;
      issues.push({
        severity: 'warning',
        itemKey: key,
        scope: 'Deleted SKU',
        issue: `SKU removed in New CSV (was ${oldRec.status || 'active'}, qty ${oldRec.qtyRaw || 'n/a'}, price ${oldRec.priceRaw || 'n/a'})`,
        impact: hasStock
          ? 'If using Overwrite or supplier-sync deletion rules, live in-stock variant could be unpublished or lost.'
          : 'SKU no longer appears in updated feed; confirm intentional discontinuation.',
        fixApplied: 'Flagged as Deleted SKU in Diff Audit CSV for manual verification before import.',
      });
      diffRows.push({
        rank: 2,
        row: {
          'SKU / Key': key,
          Handle: oldRec.handle,
          Title: oldRec.title,
          'Change Type': 'Deleted SKU',
          Severity: 'WARNING',
          'Old Status': oldRec.status || '—',
          'New Status': '(missing)',
          'Old Price': oldRec.price !== null ? oldRec.price.toFixed(2) : oldRec.priceRaw || '—',
          'New Price': '(missing)',
          'Price Change %': '—',
          'Old Qty': oldRec.qty !== null ? oldRec.qty : oldRec.qtyRaw || '—',
          'New Qty': '(missing)',
          'Qty Delta': oldRec.qty !== null ? -oldRec.qty : '—',
          'Audit Notes': 'Present in Old CSV, missing from New CSV.',
        },
      });
      continue;
    }

    if (!oldRec && newRec) {
      addedCount++;
      changedCount++;
      issues.push({
        severity: 'info',
        itemKey: key,
        scope: 'Added SKU',
        issue: `New SKU introduced in New CSV (price ${newRec.priceRaw || 'n/a'}, qty ${newRec.qtyRaw || 'n/a'})`,
        impact: 'Will create a new variant or product record on Shopify import.',
        fixApplied: 'Listed as Added SKU in Diff Audit CSV for merchandising check.',
      });
      diffRows.push({
        rank: 3,
        row: {
          'SKU / Key': key,
          Handle: newRec.handle,
          Title: newRec.title,
          'Change Type': 'Added SKU',
          Severity: 'INFO',
          'Old Status': '(new)',
          'New Status': newRec.status || '—',
          'Old Price': '(new)',
          'New Price': newRec.price !== null ? newRec.price.toFixed(2) : newRec.priceRaw || '—',
          'Price Change %': '—',
          'Old Qty': '(new)',
          'New Qty': newRec.qty !== null ? newRec.qty : newRec.qtyRaw || '—',
          'Qty Delta': newRec.qty !== null ? `+${newRec.qty}` : '—',
          'Audit Notes': 'New row not present in Old CSV.',
        },
      });
      continue;
    }

    if (!oldRec || !newRec) continue;

    const changeTypes: string[] = [];
    const notes: string[] = [];
    let rowRank = 4;
    let rowSeverityLabel = 'UNCHANGED';

    const escalate = (sev: 'CRITICAL' | 'WARNING' | 'INFO', rank: number) => {
      if (rank < rowRank) {
        rowRank = rank;
        rowSeverityLabel = sev;
      }
    };

    // 1. Price comparison
    let priceChangePctStr = '0.0%';
    if (newRec.priceMalformed) {
      criticalCount++;
      escalate('CRITICAL', 1);
      changeTypes.push('Malformed Price');
      notes.push(`Price became non-numeric ("${newRec.priceRaw}").`);
      issues.push({
        severity: 'critical',
        itemKey: key,
        scope: 'Price Corruption',
        issue: `Variant Price corrupted from ${oldRec.priceRaw || 'blank'} to non-numeric "${newRec.priceRaw}"`,
        impact: 'Shopify will reject the row or parse price unpredictably during import.',
        fixApplied: 'Highlighted in Diff Audit CSV; restore valid decimal price before import.',
      });
    } else if (oldRec.price !== null && oldRec.price > 0 && newRec.price !== null) {
      if (newRec.price !== oldRec.price) {
        const pct = ((newRec.price - oldRec.price) / oldRec.price) * 100;
        priceChangePctStr = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
        const dropPct = -pct;

        if (newRec.price <= 0) {
          priceDropCount++;
          criticalCount++;
          escalate('CRITICAL', 1);
          changeTypes.push('Price Zeroed/Negative');
          notes.push(
            `Price crashed from ${formatCurrency(oldRec.price)} to ${formatCurrency(newRec.price)} (-100%).`,
          );
          issues.push({
            severity: 'critical',
            itemKey: key,
            scope: 'Giveaway Price Trap',
            issue: `Price dropped from ${formatCurrency(oldRec.price)} to ${formatCurrency(newRec.price)} (${priceChangePctStr})`,
            impact: 'Customers can check out for $0.00, triggering immediate margin loss and fulfillment chaos.',
            fixApplied: 'Blocked in diff report; restore original price before importing.',
          });
        } else if (dropPct >= priceDropAlertPct) {
          priceDropCount++;
          criticalCount++;
          escalate('CRITICAL', 1);
          changeTypes.push('Severe Price Drop');
          notes.push(
            `Price dropped ${dropPct.toFixed(1)}% (${formatCurrency(oldRec.price)} → ${formatCurrency(newRec.price)}), exceeding ${priceDropAlertPct}% threshold.`,
          );
          issues.push({
            severity: 'critical',
            itemKey: key,
            scope: 'Severe Price Drop',
            issue: `Price fell ${dropPct.toFixed(1)}% (${formatCurrency(oldRec.price)} → ${formatCurrency(newRec.price)}, threshold ${priceDropAlertPct}%)`,
            impact: 'Likely decimal-point typo or bad vendor discount formula causing below-cost sales.',
            fixApplied: 'Flagged as Critical Severe Price Drop in Diff Audit CSV.',
          });
        } else {
          escalate('INFO', 3);
          changeTypes.push(pct < 0 ? 'Minor Price Drop' : 'Price Increase');
          notes.push(
            `Price changed ${formatCurrency(oldRec.price)} → ${formatCurrency(newRec.price)} (${priceChangePctStr}).`,
          );
        }
      }
    }

    // 2. Status change
    if (oldRec.status !== newRec.status && (oldRec.status || newRec.status)) {
      if (oldRec.status === 'active' && (newRec.status === 'draft' || newRec.status === 'archived')) {
        statusDowngradeCount++;
        const isArchived = newRec.status === 'archived';
        if (isArchived) criticalCount++;
        else warningCount++;
        escalate(isArchived ? 'CRITICAL' : 'WARNING', isArchived ? 1 : 2);
        changeTypes.push(`Status: active → ${newRec.status}`);
        notes.push(`Product status downgraded from active to ${newRec.status}.`);
        issues.push({
          severity: isArchived ? 'critical' : 'warning',
          itemKey: key,
          scope: 'Visibility Change',
          issue: `Status changed from "active" to "${newRec.status}"`,
          impact: 'Immediately unpublishes product from Online Store and breaks paid ad landing pages (404).',
          fixApplied: 'Flagged status downgrade in Diff Audit CSV for confirmation.',
        });
      } else {
        escalate('INFO', 3);
        changeTypes.push('Status Change');
        notes.push(`Status changed ${oldRec.status || 'blank'} → ${newRec.status || 'blank'}.`);
      }
    }

    // 3. Inventory change
    let qtyDeltaStr = '0';
    if (newRec.qtyMalformed) {
      criticalCount++;
      escalate('CRITICAL', 1);
      changeTypes.push('Malformed Qty');
      notes.push(`Inventory became non-numeric ("${newRec.qtyRaw}").`);
      issues.push({
        severity: 'critical',
        itemKey: key,
        scope: 'Inventory Corruption',
        issue: `Inventory quantity changed from "${oldRec.qtyRaw || 'blank'}" to non-numeric "${newRec.qtyRaw}"`,
        impact: 'Non-numeric N/A strings in Shopify CSVs frequently trigger zero-out stock wipeouts.',
        fixApplied: 'Flagged as Inventory Corruption; sanitize before Shopify upload.',
      });
    } else if (oldRec.qty !== null && newRec.qty !== null) {
      const delta = newRec.qty - oldRec.qty;
      qtyDeltaStr = delta > 0 ? `+${delta}` : String(delta);

      if (newRec.qty < 0) {
        invDropCount++;
        criticalCount++;
        escalate('CRITICAL', 1);
        changeTypes.push('Negative Inventory');
        notes.push(`Inventory went negative (${oldRec.qty} → ${newRec.qty}).`);
        issues.push({
          severity: 'critical',
          itemKey: key,
          scope: 'Negative Stock',
          issue: `Inventory dropped to negative (${oldRec.qty} → ${newRec.qty})`,
          impact: 'Indicates oversold backlog or corrupted feed arithmetic.',
          fixApplied: 'Flagged negative inventory in Diff Audit CSV.',
        });
      } else if (oldRec.qty > 0 && newRec.qty === 0) {
        invDropCount++;
        criticalCount++;
        escalate('CRITICAL', 1);
        changeTypes.push('Inventory Zeroed');
        notes.push(`Inventory wiped out from ${oldRec.qty} to 0 (-100%).`);
        issues.push({
          severity: 'critical',
          itemKey: key,
          scope: 'Zero-Stock Wipeout',
          issue: `Inventory dropped from ${formatNumber(oldRec.qty)} to 0 (-100%)`,
          impact: 'Takes an in-stock SKU out of stock immediately, halting revenue and ad ROAS.',
          fixApplied: 'Flagged as Zero-Stock Wipeout in Diff Audit CSV.',
        });
      } else if (oldRec.qty > 0 && newRec.qty < oldRec.qty) {
        const dropPct = ((oldRec.qty - newRec.qty) / oldRec.qty) * 100;
        if (dropPct >= 50) {
          invDropCount++;
          warningCount++;
          escalate('WARNING', 2);
          changeTypes.push('Large Inventory Drop');
          notes.push(`Inventory dropped ${dropPct.toFixed(0)}% (${oldRec.qty} → ${newRec.qty}).`);
          issues.push({
            severity: 'warning',
            itemKey: key,
            scope: 'Inventory Drop >= 50%',
            issue: `Inventory fell ${dropPct.toFixed(1)}% (${formatNumber(oldRec.qty)} → ${formatNumber(newRec.qty)})`,
            impact: 'Sharp stock reduction may reflect partial location overwrite rather than genuine sales.',
            fixApplied: 'Flagged in Diff Audit CSV for location/warehouse verification.',
          });
        } else {
          escalate('INFO', 3);
          changeTypes.push('Inventory Adjusted');
          notes.push(`Inventory adjusted ${oldRec.qty} → ${newRec.qty} (${qtyDeltaStr}).`);
        }
      } else if (delta !== 0) {
        escalate('INFO', 3);
        changeTypes.push('Inventory Restocked');
        notes.push(`Inventory increased ${oldRec.qty} → ${newRec.qty} (${qtyDeltaStr}).`);
      }
    }

    if (changeTypes.length > 0) {
      changedCount++;
    }

    diffRows.push({
      rank: rowRank,
      row: {
        'SKU / Key': key,
        Handle: newRec.handle || oldRec.handle,
        Title: newRec.title || oldRec.title,
        'Change Type': changeTypes.length > 0 ? changeTypes.join(' + ') : 'Unchanged',
        Severity: rowSeverityLabel,
        'Old Status': oldRec.status || '—',
        'New Status': newRec.status || '—',
        'Old Price': oldRec.price !== null ? oldRec.price.toFixed(2) : oldRec.priceRaw || '—',
        'New Price': newRec.price !== null ? newRec.price.toFixed(2) : newRec.priceRaw || '—',
        'Price Change %': priceChangePctStr,
        'Old Qty': oldRec.qty !== null ? oldRec.qty : oldRec.qtyRaw || '—',
        'New Qty': newRec.qty !== null ? newRec.qty : newRec.qtyRaw || '—',
        'Qty Delta': qtyDeltaStr,
        'Audit Notes': notes.length > 0 ? notes.join(' ') : 'No material delta detected.',
      },
    });
  }

  diffRows.sort((a, b) => a.rank - b.rank);
  const sortedRecordObjs = diffRows.map((d) => d.row);
  const riskLevel = computeRiskLevel(issues);

  const previewTarget =
    changedCount > 0 ? sortedRecordObjs.filter((r) => r['Change Type'] !== 'Unchanged') : sortedRecordObjs;

  const tablePreview: TablePreview = {
    title: 'Row-by-Row Diff Audit Preview',
    headers: diffHeaders,
    rows: capPreviewRows(previewTarget).map((r) => diffHeaders.map((h) => r[h] ?? '')),
  };

  const summaryMetrics: SummaryMetric[] = [
    {
      label: 'SKUs Compared',
      value: formatNumber(allKeys.length),
      subtext: `${oldCat.totalVariants} old · ${newCat.totalVariants} new`,
      tone: 'neutral',
    },
    {
      label: 'Severe Price Drops',
      value: formatNumber(priceDropCount),
      subtext: `Threshold >= ${priceDropAlertPct}% off`,
      tone: priceDropCount > 0 ? 'danger' : 'success',
    },
    {
      label: 'Stock / Status Risks',
      value: formatNumber(invDropCount + statusDowngradeCount),
      subtext: `${invDropCount} stock drops · ${statusDowngradeCount} delistings`,
      tone: invDropCount + statusDowngradeCount > 0 ? 'danger' : 'success',
    },
    {
      label: 'Catalog Churn',
      value: `${addedCount} / ${deletedCount}`,
      subtext: 'Added / Deleted SKUs',
      tone: deletedCount > 0 ? 'warning' : 'neutral',
    },
  ];

  const headline =
    riskLevel === 'critical'
      ? `Blocked ${criticalCount} Critical Regression${criticalCount === 1 ? '' : 's'} Across ${changedCount} Changed Rows`
      : riskLevel === 'warning'
        ? `Found ${warningCount} Diff Warning${warningCount === 1 ? '' : 's'} Across ${changedCount} Changed Rows`
        : changedCount === 0
          ? `0 Differences Found — Both CSVs Match Across All ${allKeys.length} SKUs`
          : `Healthy Diff — ${changedCount} Safe Catalog Updates, 0 Regressions`;

  const summary =
    riskLevel === 'healthy'
      ? `Compared ${oldCat.totalVariants} baseline rows against ${newCat.totalVariants} updated rows. No severe price drops (>= ${priceDropAlertPct}%), stock zero-outs, status downgrades, or SKU deletions were detected.`
      : `Compared ${oldCat.totalVariants} baseline rows against ${newCat.totalVariants} updated rows. Detected ${priceDropCount} severe price drop(s), ${invDropCount} large/zeroed stock drop(s), ${statusDowngradeCount} status downgrade(s), ${deletedCount} deleted SKU(s), and ${addedCount} added SKU(s).`;

  return {
    riskLevel,
    headline,
    summary,
    summaryMetrics,
    issues,
    tablePreview,
    downloadableCsv: {
      filename: 'shopify-product-diff-audit.csv',
      buttonLabel: 'Download Diff Audit CSV',
      content: stringifyCsv(diffHeaders, sortedRecordObjs, { includeBom: false }),
      mimeType: 'text/csv;charset=utf-8;',
    },
    stockGuardHook,
  };
}

const tool6SampleOldCsv = [
  'Handle,Title,Option1 Name,Option1 Value,Option2 Name,Option2 Value,Variant SKU,Variant Price,Variant Compare At Price,Variant Inventory Qty,Status',
  'classic-cotton-tee,Classic Cotton Tee,Size,Medium,Color,Black,TSH-BLK-M,38.00,45.00,120,active',
  'heavyweight-hoodie,Heavyweight Fleece Hoodie,Size,Large,Color,Navy,HDY-NVY-L,84.00,,65,active',
  'canvas-dad-cap,Canvas Dad Cap,Color,Olive,,,CAP-OLV-OS,28.00,,145,active',
  'weekender-tote,Weekender Canvas Tote,Color,Tan,,,BAG-TAN-OS,64.00,,80,active',
  'field-jacket,Waxed Field Jacket,Size,Small,Color,Charcoal,JKT-CHR-S,165.00,,30,active',
  'merino-crew-sock,Merino Crew Socks,Size,Medium,Color,White,SOCK-WHT-M,18.00,,95,active',
  'vintage-poster,Vintage Studio Poster,Size,18x24,Finish,Matte,,42.00,,40,active',
].join('\n');

const tool6SampleNewCsv = [
  'Handle,Title,Option1 Name,Option1 Value,Option2 Name,Option2 Value,Variant SKU,Variant Price,Variant Compare At Price,Variant Inventory Qty,Status',
  'classic-cotton-tee,Classic Cotton Tee,Size,Medium,Color,Black,TSH-BLK-M,19.00,45.00,118,active',
  'heavyweight-hoodie,Heavyweight Fleece Hoodie,Size,Large,Color,Navy,HDY-NVY-L,0.00,,65,active',
  'canvas-dad-cap,Canvas Dad Cap,Color,Olive,,,CAP-OLV-OS,28.00,,0,active',
  'weekender-tote,Weekender Canvas Tote,Color,Tan,,,BAG-TAN-OS,64.00,,24,active',
  'field-jacket,Waxed Field Jacket,Size,Small,Color,Charcoal,JKT-CHR-S,165.00,,30,draft',
  'ceramic-camp-mug,Ceramic Camp Mug 12oz,Size,12oz,,,MUG-CER-12,24.00,,150,active',
  'vintage-poster,Vintage Studio Poster,Size,18x24,Finish,Matte,,29.40,,40,active',
].join('\n');

const productCsvDiffTool: ToolDefinition = {
  slug: 'shopify-product-csv-diff-viewer',
  category: 'csv-rescue',
  shortName: 'Product CSV Diff Viewer',
  title: 'Shopify Product CSV Diff Viewer — Catch Price Drops & Stock Wipeouts',
  seoTitle: 'Free Shopify Product CSV Diff Viewer & Audit Tool | StockGuard',
  metaDescription:
    'Compare old and new Shopify Product or Inventory CSVs in your browser. Instantly catch >=20% price drop typos, active-to-draft delistings, zeroed stock, and missing SKUs.',
  h1: 'Shopify Product CSV Diff Viewer & Pre-Import Audit',
  subtitle:
    'Compare yesterday’s Shopify export against today’s supplier or Excel edit before clicking Import. Spot stealth $0.00 price drops, zeroed stock, and accidental draft changes in seconds.',
  badge: 'CSV Diff & Regression Audit',
  inputs: [
    {
      id: 'oldCsv',
      label: 'Baseline (Old) Shopify CSV',
      type: 'csv',
      placeholder: 'Paste your current live Shopify Product or Inventory export CSV...',
      helperText: 'Exported from Shopify Admin before edits. Supports SKU and Handle+Option fallback.',
      rows: 7,
    },
    {
      id: 'newCsv',
      label: 'Updated (New) Shopify CSV',
      type: 'csv',
      placeholder: 'Paste the modified CSV or supplier update you plan to import...',
      helperText: 'We compare every SKU locally in your browser — nothing leaves your device.',
      rows: 7,
    },
    {
      id: 'priceDropAlertPct',
      label: 'Severe Price Drop Alert Threshold (%)',
      type: 'number',
      defaultValue: 20,
      helperText: 'Flag any SKU whose price drops by this percentage or more (default: 20%).',
    },
  ],
  sampleButtonLabel: 'Load Sample Faulty Shopify CSVs',
  sampleData: {
    oldCsv: tool6SampleOldCsv,
    newCsv: tool6SampleNewCsv,
    priceDropAlertPct: 20,
  },
  run: runProductCsvDiff,
  seo: {
    painPointHeadline: 'Why Importing an Un-Diffed Shopify CSV Is Like Deploying Code Without a Diff',
    painPointParagraphs: [
      'Shopify’s native CSV importer shows you a tiny 1-product sample preview before overwriting thousands of live variants. If an Excel VLOOKUP shifted down one row, a supplier converted USD to EUR incorrectly, or a bulk edit accidentally dragged Status from active to draft, Shopify applies every single mistake to your live storefront within seconds—and there is no native "Undo CSV Import" button.',
      'Even worse, silent regressions rarely trigger Shopify import errors. A price accidentally slashed from $84.00 to $0.00 or $8.40 is completely valid CSV syntax. By the time a merchant spots a spike in suspiciously cheap orders or notices paid Google Shopping ads driving clicks to unpublished draft pages, margin has already evaporated.',
      'Running a deterministic SKU-keyed diff before every upload isolates only the rows that changed. By surfacing severe price drops, >=50% stock plunges, zero-outs, status downgrades, and disappeared SKUs in one row-by-row audit report, you can catch catastrophic spreadsheet errors before a single customer sees them.',
    ],
    howToSteps: [
      {
        title: 'Export Your Live Baseline CSV',
        description:
          'In Shopify Admin, export your current Products or Inventory CSV before touching anything in Excel or Google Sheets and paste it into Baseline (Old) CSV.',
      },
      {
        title: 'Paste the Edited or Supplier CSV',
        description:
          'Drop your modified spreadsheet or new supplier price/stock feed into Updated (New) CSV and set your severe price drop alert threshold (default 20%).',
      },
      {
        title: 'Inspect Red & Amber Regressions',
        description:
          'Review critical price crashes, zeroed-out stock, active-to-draft status flips, and missing SKUs in the preview table.',
      },
      {
        title: 'Download the Diff Audit CSV',
        description:
          'Export the full Row-by-Row Diff Audit CSV for team sign-off or fix broken rows before running your Shopify import.',
      },
    ],
    technicalNotes: [
      'Primary matching uses trimmed Variant SKU (or SKU), automatically falling back to Handle + Option1 Value + Option2 Value (+ Option3 Value) when SKUs are blank.',
      'Auxiliary Shopify multi-image rows (where SKU, options, price, and inventory are blank) are ignored so gallery images never overwrite variant diffs.',
      'Multi-location inventory CSVs sharing the same SKU across different Location values are automatically disambiguated by location name.',
      'All parsing, delimiter auto-detection (comma, semicolon, tab, pipe), and diff arithmetic run 100% locally in browser memory.',
    ],
    faqs: [
      {
        question: 'Can this diff both Shopify Product CSVs and Shopify Inventory CSVs?',
        answer:
          'Yes. It detects Variant SKU or SKU, Variant Price or Price, Variant Inventory Qty or On hand / Available, and Status columns across both export formats.',
      },
      {
        question: 'What happens if some of my variants do not have SKUs assigned yet?',
        answer:
          'Any row without a Variant SKU automatically falls back to a composite key of Handle + Option1 Value + Option2 Value so variants are still compared accurately.',
      },
      {
        question: 'Does Shopify let me roll back a bad CSV import?',
        answer:
          'No. Shopify does not provide a native undo button once an import overwrites prices, statuses, or inventory. Always keep your baseline CSV export or use StockGuard’s immutable pre-sync snapshots with 1-Click Rollback.',
      },
      {
        question: 'Why does the tool flag Status changing from active to draft?',
        answer:
          'A single accidental cell fill changing Status from active to draft or archived immediately removes those products from your storefront and breaks active ad URLs with 404 errors.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums',
      'r/ecommerce',
      'Shopify Operations Slack Communities',
    ],
    searchTriggers: [
      'compare two shopify csv files',
      'accidentally overwrote shopify prices csv import',
      'undo shopify csv import',
      'shopify csv diff before import',
    ],
    threadArchetype:
      'Merchant asking how to verify what changed between yesterday’s Shopify export and a VA/supplier-edited CSV before importing.',
    replyTemplate:
      'Before hitting import in Shopify (since Shopify doesn’t have a native undo), always diff the before/after CSVs keyed by Variant SKU (with Handle + Option fallback for SKU-less rows). You can paste both files into this browser-only diff checker: https://tomphere.github.io/shopify-inventory-tools/tools/shopify-product-csv-diff-viewer/ — it flags severe price drops, active->draft flips, zeroed stock, and disappeared SKUs locally without uploading your catalog. If you do recurring supplier syncs, StockGuard also has a free $0 Sandbox that previews every feed delta and blocks >20% wipeouts automatically.',
  },
};

/* -------------------------------------------------------------------------- */
/* Tool 7: Matrixify to Shopify Native CSV Mapper                             */
/* -------------------------------------------------------------------------- */

const MATRIXIFY_STRIP_EXACT = new Set([
  'id',
  'variant_id',
  'command',
  'variant_command',
  'image_command',
  'tags_command',
  'published_scope',
  'template_suffix',
  'custom_collections',
  'smart_collections',
  'image_attachment',
  'variant_position',
]);

function isUnsupportedMatrixifyHeader(header: string): boolean {
  const norm = normalizeHeader(header);
  if (MATRIXIFY_STRIP_EXACT.has(norm)) return true;
  if (
    norm.startsWith('metafield_') ||
    norm.startsWith('variant_metafield_') ||
    norm.startsWith('product_metafield_') ||
    norm.startsWith('inventory_committed_') ||
    norm.startsWith('inventory_incoming_') ||
    norm.startsWith('inventory_unavailable_') ||
    norm.startsWith('inventory_safety_stock_')
  ) {
    return true;
  }
  return false;
}

function extractLocationColumns(
  headers: string[],
): { header: string; location: string; kind: 'available' | 'on_hand' | 'adjust' }[] {
  const result: { header: string; location: string; kind: 'available' | 'on_hand' | 'adjust' }[] = [];
  for (const h of headers) {
    const trimmed = h.trim();
    const availMatch = trimmed.match(/^Inventory\s+Available\s*:\s*(.+)$/i);
    if (availMatch) {
      result.push({ header: h, location: availMatch[1].trim(), kind: 'available' });
      continue;
    }
    const onHandMatch = trimmed.match(/^Inventory\s+On\s+Hand\s*:\s*(.+)$/i);
    if (onHandMatch) {
      result.push({ header: h, location: onHandMatch[1].trim(), kind: 'on_hand' });
      continue;
    }
    const adjustMatch = trimmed.match(/^Inventory\s+Available\s+Adjust\s*:\s*(.+)$/i);
    if (adjustMatch) {
      result.push({ header: h, location: adjustMatch[1].trim(), kind: 'adjust' });
    }
  }
  return result;
}

function convertWeightToGrams(weightRaw: string, unitRaw: string, gramsRaw: string): string {
  if (gramsRaw !== '') {
    const g = parseNumberSafe(gramsRaw);
    if (g.value !== null && g.value >= 0) return String(Math.round(g.value));
  }
  if (weightRaw === '') return '';
  const w = parseNumberSafe(weightRaw);
  if (w.value === null || w.value < 0) return '';
  const unit = unitRaw.trim().toLowerCase();
  let multiplier = 1;
  if (unit === 'kg' || unit === 'kilograms' || unit === 'kilogram') multiplier = 1000;
  else if (unit === 'lb' || unit === 'lbs' || unit === 'pound' || unit === 'pounds') multiplier = 453.59237;
  else if (unit === 'oz' || unit === 'ounce' || unit === 'ounces') multiplier = 28.349523125;
  return String(Math.round(w.value * multiplier));
}

function normalizeShopifyStatus(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === 'active' || lower === 'draft' || lower === 'archived') return lower;
  return '';
}

function runMatrixifyMapper(values: Record<string, string | number>): ToolRunResult {
  const matrixifyCsv = asString(values.matrixifyCsv);
  const targetMode =
    asString(values.targetMode) === 'shopify_product' ? 'shopify_product' : 'shopify_inventory';
  const defaultLocation = asString(values.defaultLocation).trim() || 'Main Warehouse';

  const inventoryHeaders = [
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
  ];

  const productHeaders = [
    'Handle',
    'Title',
    'Body (HTML)',
    'Vendor',
    'Type',
    'Tags',
    'Published',
    'Option1 Name',
    'Option1 Value',
    'Option2 Name',
    'Option2 Value',
    'Option3 Name',
    'Option3 Value',
    'Variant SKU',
    'Variant Grams',
    'Variant Inventory Tracker',
    'Variant Inventory Qty',
    'Variant Inventory Policy',
    'Variant Fulfillment Service',
    'Variant Price',
    'Variant Compare At Price',
    'Variant Requires Shipping',
    'Variant Taxable',
    'Variant Barcode',
    'Image Src',
    'Variant Image',
    'Variant Weight Unit',
    'Cost per item',
    'Status',
  ];

  const outputHeaders = targetMode === 'shopify_inventory' ? inventoryHeaders : productHeaders;

  const stockGuardHook: ToolRunResult['stockGuardHook'] = {
    riskBadge: 'Zero-Write Migration Guard',
    headline: 'Skip Fragile CSV Conversions With Real-Time Multi-Location Sync',
    body: 'Converting Matrixify exports manually risks dropping metafields or overwriting multi-location stock. StockGuard tests every sync in the $0 Sandbox Plan Forever and supports Multi-Location Move Restock plus Zero-Write Uninstall.',
    featureHighlight:
      '$0 Sandbox Plan Forever · Multi-Location Move Restock · 1-Click Rollback · Starter $19 / Growth $39 / Pro $79/mo',
  };

  if (!matrixifyCsv.trim()) {
    return makeEmptyCsvResult({
      headline: 'Paste a Matrixify Export CSV to Convert to Native Shopify Format',
      summary:
        'Provide a Matrixify Products CSV to strip unsupported ID, Command, and Metafield columns and remap into Native Shopify Inventory or Product headers.',
      metricLabels: ['Source Rows', 'Columns Stripped', 'Output Rows', 'Command Risks'],
      itemKey: 'MATRIXIFY-EMPTY',
      issueText: 'Matrixify CSV input is empty.',
      impactText: 'No columns or rows available to map into Native Shopify CSV headers.',
      fixText: 'Paste a Matrixify CSV export or load the sample Matrixify dataset.',
      filename:
        targetMode === 'shopify_inventory'
          ? 'shopify-native-inventory.csv'
          : 'shopify-native-products.csv',
      buttonLabel:
        targetMode === 'shopify_inventory'
          ? 'Download Native Inventory CSV'
          : 'Download Native Product CSV',
      csvHeaders: outputHeaders,
      tableTitle: `Mapped ${targetMode === 'shopify_inventory' ? 'Native Inventory' : 'Native Product'} Preview`,
      stockGuardHook,
    });
  }

  const parsed = parseCsv(matrixifyCsv);
  if (parsed.rows.length === 0) {
    return makeEmptyCsvResult({
      headline: 'Matrixify CSV Has Headers Only (0 Data Rows)',
      summary: 'Detected header columns, but no product or variant rows to convert.',
      metricLabels: ['Source Rows', 'Columns Stripped', 'Output Rows', 'Command Risks'],
      itemKey: 'MATRIXIFY-NO-ROWS',
      issueText: 'Matrixify CSV contains zero data rows.',
      impactText: 'Cannot generate native Shopify import rows from an empty export.',
      fixText: 'Ensure your Matrixify export contains at least one product row.',
      filename:
        targetMode === 'shopify_inventory'
          ? 'shopify-native-inventory.csv'
          : 'shopify-native-products.csv',
      buttonLabel:
        targetMode === 'shopify_inventory'
          ? 'Download Native Inventory CSV'
          : 'Download Native Product CSV',
      csvHeaders: outputHeaders,
      tableTitle: `Mapped ${targetMode === 'shopify_inventory' ? 'Native Inventory' : 'Native Product'} Preview`,
      stockGuardHook,
    });
  }

  const headers = parsed.headers;
  const locationCols = extractLocationColumns(headers);
  const availOrOnHandCols = locationCols.filter((c) => c.kind === 'available' || c.kind === 'on_hand');
  const adjustCols = locationCols.filter((c) => c.kind === 'adjust');

  const strippedColumns = headers.filter(
    (h) =>
      isUnsupportedMatrixifyHeader(h) ||
      (targetMode === 'shopify_product' &&
        locationCols.some((lc) => lc.header === h)),
  );
  const metafieldCols = headers.filter((h) => {
    const n = normalizeHeader(h);
    return n.startsWith('metafield_') || n.startsWith('variant_metafield_') || n.startsWith('product_metafield_');
  });

  const issues: DiagnosticIssue[] = [];
  let commandRiskCount = 0;
  let excludedDeleteRows = 0;

  if (metafieldCols.length > 0) {
    issues.push({
      severity: 'warning',
      itemKey: 'MATRIXIFY-METAFIELDS',
      scope: 'Unsupported Columns Stripped',
      issue: `Stripped ${metafieldCols.length} Matrixify Metafield column(s): ${metafieldCols.slice(0, 3).join(', ')}${metafieldCols.length > 3 ? '...' : ''}`,
      impact: 'Native Shopify CSV imports do not accept Metafield columns and will fail with Unknown Header errors.',
      fixApplied: 'Removed Metafield columns from native CSV; manage metafields separately via Admin or API.',
    });
  }

  const nonMetaStripped = strippedColumns.filter((c) => !metafieldCols.includes(c));
  if (nonMetaStripped.length > 0) {
    const hasCriticalMatrixifyCol = nonMetaStripped.some((c) =>
      ['id', 'command', 'variant_command', 'variant_id'].includes(normalizeHeader(c)),
    );
    issues.push({
      severity: hasCriticalMatrixifyCol ? 'warning' : 'info',
      itemKey: 'MATRIXIFY-SYSTEM-COLS',
      scope: 'Matrixify Headers Removed',
      issue: `Stripped ${nonMetaStripped.length} Matrixify-only column(s): ${nonMetaStripped.join(', ')}`,
      impact: 'Native Shopify CSV rejects Matrixify system columns (ID, Command, Variant Command, location columns in Product CSV).',
      fixApplied: `Mapped remaining fields cleanly into ${targetMode === 'shopify_inventory' ? 'Native Inventory' : 'Native Product'} CSV headers.`,
    });
  }

  if (adjustCols.length > 0) {
    commandRiskCount++;
    issues.push({
      severity: 'critical',
      itemKey: 'MATRIXIFY-DELTA-ADJUST',
      scope: 'Relative Stock Column',
      issue: `Found relative adjustment column(s): ${adjustCols.map((c) => c.header).join(', ')}`,
      impact: 'Native Shopify CSV expects absolute stock counts, not relative (+/-) deltas.',
      fixApplied: 'Excluded relative adjustment columns; verify absolute stock quantities before importing.',
    });
  }

  if (targetMode === 'shopify_product' && availOrOnHandCols.length > 1) {
    issues.push({
      severity: 'warning',
      itemKey: 'MATRIXIFY-MULTILOC-PRODUCT',
      scope: 'Multi-Location Limit',
      issue: `Detected ${availOrOnHandCols.length} location columns (${availOrOnHandCols.map((c) => c.location).join(', ')}) in Product CSV mode`,
      impact: 'Native Shopify Product CSV only supports a single Variant Inventory Qty column and rejects multi-location columns.',
      fixApplied: `Mapped "${defaultLocation}" (or summed fallback) to Variant Inventory Qty; switch to Native Shopify Inventory CSV mode to preserve every location.`,
    });
  }

  const outRows: Record<string, string | number>[] = [];

  // Track carried handle/title across Matrixify variant rows
  let lastHandle = '';
  const lastTitleByHandle = new Map<string, string>();

  parsed.rows.forEach((row, idx) => {
    const rawHandle = getExactCell(row, headers, ['Handle', 'Product Handle']);
    const handle = rawHandle || lastHandle;
    if (rawHandle) lastHandle = rawHandle;

    const rawTitle = getExactCell(row, headers, ['Title', 'Product Title']);
    if (handle && rawTitle && !lastTitleByHandle.has(handle)) {
      lastTitleByHandle.set(handle, rawTitle);
    }

    const command = getExactCell(row, headers, ['Command']).toUpperCase();
    const variantCommand = getExactCell(row, headers, ['Variant Command']).toUpperCase();
    const sku = getExactCell(row, headers, ['Variant SKU', 'SKU']);
    const rowKey = sku || handle || `Row-${idx + 2}`;

    if (command === 'DELETE' || variantCommand === 'DELETE') {
      commandRiskCount++;
      excludedDeleteRows++;
      issues.push({
        severity: 'critical',
        itemKey: rowKey,
        scope: 'Matrixify DELETE Command',
        issue: `Row carries ${variantCommand === 'DELETE' ? 'Variant Command = DELETE' : 'Command = DELETE'}`,
        impact: 'Native Shopify CSV has NO delete command—importing this row natively would re-create or overwrite instead of deleting.',
        fixApplied: 'Safely excluded DELETE row from the Native Shopify output CSV.',
      });
      return;
    }

    if (command === 'REPLACE') {
      commandRiskCount++;
      issues.push({
        severity: 'warning',
        itemKey: rowKey,
        scope: 'Matrixify REPLACE Command',
        issue: 'Row uses Matrixify Command = REPLACE',
        impact: 'Native Shopify CSV only performs full Handle replacement if you check "Overwrite existing products" in Admin.',
        fixApplied: 'Converted row to standard Native format; verify Admin overwrite setting before importing.',
      });
    }

    const opt1Name = getExactCell(row, headers, ['Option1 Name']);
    const opt1Val = getExactCell(row, headers, ['Option1 Value']);
    const opt2Name = getExactCell(row, headers, ['Option2 Name']);
    const opt2Val = getExactCell(row, headers, ['Option2 Value']);
    const opt3Name = getExactCell(row, headers, ['Option3 Name']);
    const opt3Val = getExactCell(row, headers, ['Option3 Value']);

    if (targetMode === 'shopify_inventory') {
      if (isImageOnlyRow(row, headers)) return;

      // Explode per location column if Inventory Available / On Hand columns exist
      const availableCols = availOrOnHandCols.filter((c) => c.kind === 'available');
      const fallbackOnHandCols = availOrOnHandCols.filter((c) => c.kind === 'on_hand');
      const colsToEmit = availableCols.length > 0 ? availableCols : fallbackOnHandCols;

      if (colsToEmit.length > 0) {
        let emittedForRow = false;
        for (const locCol of colsToEmit) {
          const cellVal = (row[locCol.header] ?? '').trim();
          if (cellVal === '') continue;
          const numCheck = parseNumberSafe(cellVal);
          if (numCheck.isNaLike || numCheck.isNegative) {
            issues.push({
              severity: 'warning',
              itemKey: `${rowKey} @ ${locCol.location}`,
              scope: 'Invalid Inventory Value',
              issue: `Invalid stock quantity "${cellVal}" in "${locCol.header}"`,
              impact: 'Shopify Inventory CSV requires non-negative integers for Available stock.',
              fixApplied: 'Clamped/flagged invalid stock cell for verification.',
            });
          }
          outRows.push({
            Handle: handle,
            Title: rawTitle || lastTitleByHandle.get(handle) || '',
            'Option1 Name': opt1Name,
            'Option1 Value': opt1Val,
            'Option2 Name': opt2Name,
            'Option2 Value': opt2Val,
            'Option3 Name': opt3Name,
            'Option3 Value': opt3Val,
            SKU: sku,
            Location: locCol.location,
            Available: numCheck.value !== null ? Math.max(0, Math.round(numCheck.value)) : 0,
          });
          emittedForRow = true;
        }
        if (!emittedForRow) {
          const fallbackQty = getExactCell(row, headers, ['Variant Inventory Qty', 'Available', 'Qty']);
          if (fallbackQty !== '') {
            const parsedQty = parseNumberSafe(fallbackQty);
            outRows.push({
              Handle: handle,
              Title: rawTitle || lastTitleByHandle.get(handle) || '',
              'Option1 Name': opt1Name,
              'Option1 Value': opt1Val,
              'Option2 Name': opt2Name,
              'Option2 Value': opt2Val,
              'Option3 Name': opt3Name,
              'Option3 Value': opt3Val,
              SKU: sku,
              Location: defaultLocation,
              Available: parsedQty.value !== null ? Math.max(0, Math.round(parsedQty.value)) : 0,
            });
          }
        }
      } else {
        const qtyRaw = getExactCell(row, headers, ['Variant Inventory Qty', 'Available', 'On hand', 'Qty']);
        const parsedQty = parseNumberSafe(qtyRaw);
        if (qtyRaw !== '' && (parsedQty.isNaLike || parsedQty.isNegative)) {
          issues.push({
            severity: 'warning',
            itemKey: rowKey,
            scope: 'Invalid Inventory Value',
            issue: `Non-numeric or negative inventory quantity "${qtyRaw}"`,
            impact: 'Shopify Inventory CSV rejects non-integer stock cells.',
            fixApplied: 'Converted to 0 in output and flagged row for verification.',
          });
        }
        outRows.push({
          Handle: handle,
          Title: rawTitle || lastTitleByHandle.get(handle) || '',
          'Option1 Name': opt1Name,
          'Option1 Value': opt1Val,
          'Option2 Name': opt2Name,
          'Option2 Value': opt2Val,
          'Option3 Name': opt3Name,
          'Option3 Value': opt3Val,
          SKU: sku,
          Location: getExactCell(row, headers, ['Location']) || defaultLocation,
          Available: parsedQty.value !== null ? Math.max(0, Math.round(parsedQty.value)) : '',
        });
      }
    } else {
      // shopify_product mode
      const bodyHtml = getExactCell(row, headers, ['Body (HTML)', 'Body HTML', 'Description']);
      const vendor = getExactCell(row, headers, ['Vendor']);
      const type = getExactCell(row, headers, ['Type', 'Product Type']);
      const tags = getExactCell(row, headers, ['Tags']);
      const published = getExactCell(row, headers, ['Published']);
      const price = getExactCell(row, headers, ['Variant Price', 'Price']);
      const compareAt = getExactCell(row, headers, ['Variant Compare At Price', 'Compare At Price']);
      const barcode = getExactCell(row, headers, ['Variant Barcode', 'Barcode']);
      const weightUnit = getExactCell(row, headers, ['Variant Weight Unit']).toLowerCase();
      const grams = convertWeightToGrams(
        getExactCell(row, headers, ['Variant Weight']),
        weightUnit,
        getExactCell(row, headers, ['Variant Grams']),
      );
      const costPerItem = getExactCell(row, headers, ['Cost per item', 'Variant Cost']);
      const status = normalizeShopifyStatus(getExactCell(row, headers, ['Status']));

      let variantQty = getExactCell(row, headers, ['Variant Inventory Qty']);
      if (variantQty === '' && availOrOnHandCols.length > 0) {
        const defaultCol =
          availOrOnHandCols.find(
            (c) => c.location.toLowerCase() === defaultLocation.toLowerCase() && c.kind === 'available',
          ) ??
          availOrOnHandCols.find(
            (c) => c.location.toLowerCase() === defaultLocation.toLowerCase(),
          );
        if (defaultCol) {
          variantQty = (row[defaultCol.header] ?? '').trim();
        } else {
          // Sum available location columns if defaultLocation wasn't found
          const availList = availOrOnHandCols.filter((c) => c.kind === 'available');
          const colsToSum = availList.length > 0 ? availList : availOrOnHandCols;
          let sum = 0;
          let hasNum = false;
          for (const lc of colsToSum) {
            const n = parseNumberSafe(row[lc.header]);
            if (n.value !== null) {
              sum += Math.max(0, n.value);
              hasNum = true;
            }
          }
          if (hasNum) variantQty = String(Math.round(sum));
        }
      }

      const tracker =
        getExactCell(row, headers, ['Variant Inventory Tracker']) ||
        (variantQty !== '' ? 'shopify' : '');

      outRows.push({
        Handle: handle,
        Title: rawTitle,
        'Body (HTML)': bodyHtml,
        Vendor: vendor,
        Type: type,
        Tags: tags,
        Published: published,
        'Option1 Name': opt1Name,
        'Option1 Value': opt1Val,
        'Option2 Name': opt2Name,
        'Option2 Value': opt2Val,
        'Option3 Name': opt3Name,
        'Option3 Value': opt3Val,
        'Variant SKU': sku,
        'Variant Grams': grams,
        'Variant Inventory Tracker': tracker,
        'Variant Inventory Qty': variantQty,
        'Variant Inventory Policy': getExactCell(row, headers, ['Variant Inventory Policy']) || (sku ? 'deny' : ''),
        'Variant Fulfillment Service':
          getExactCell(row, headers, ['Variant Fulfillment Service']) || (sku ? 'manual' : ''),
        'Variant Price': price,
        'Variant Compare At Price': compareAt,
        'Variant Requires Shipping': getExactCell(row, headers, ['Variant Requires Shipping']),
        'Variant Taxable': getExactCell(row, headers, ['Variant Taxable']),
        'Variant Barcode': barcode,
        'Image Src': getExactCell(row, headers, ['Image Src']),
        'Variant Image': getExactCell(row, headers, ['Variant Image']),
        'Variant Weight Unit': weightUnit || (grams ? 'g' : ''),
        'Cost per item': costPerItem,
        Status: status,
      });
    }
  });

  const riskLevel = computeRiskLevel(issues);

  const previewColumns =
    targetMode === 'shopify_inventory'
      ? ['Handle', 'Title', 'Option1 Value', 'Option2 Value', 'SKU', 'Location', 'Available']
      : [
          'Handle',
          'Title',
          'Option1 Value',
          'Variant SKU',
          'Variant Price',
          'Variant Inventory Qty',
          'Variant Grams',
          'Status',
        ];

  const tablePreview: TablePreview = {
    title:
      targetMode === 'shopify_inventory'
        ? 'Mapped Native Shopify Inventory CSV Preview'
        : 'Mapped Native Shopify Product CSV Preview',
    headers: previewColumns,
    rows: capPreviewRows(outRows).map((r) => previewColumns.map((c) => r[c] ?? '')),
  };

  const summaryMetrics: SummaryMetric[] = [
    {
      label: 'Source Rows',
      value: formatNumber(parsed.rows.length),
      subtext: `${headers.length} source columns`,
      tone: 'neutral',
    },
    {
      label: 'Columns Stripped',
      value: formatNumber(strippedColumns.length),
      subtext: `${metafieldCols.length} metafield cols`,
      tone: strippedColumns.length > 0 ? 'warning' : 'success',
    },
    {
      label: 'Native Output Rows',
      value: formatNumber(outRows.length),
      subtext: targetMode === 'shopify_inventory' ? 'Per-SKU Location rows' : 'Native Product rows',
      tone: outRows.length > 0 ? 'success' : 'warning',
    },
    {
      label: 'Command Risks',
      value: formatNumber(commandRiskCount),
      subtext: `${excludedDeleteRows} DELETE rows excluded`,
      tone: commandRiskCount > 0 ? 'danger' : 'success',
    },
  ];

  const headline =
    riskLevel === 'critical'
      ? `Converted ${outRows.length} Rows Safely — Blocked ${excludedDeleteRows} Dangerous DELETE/Delta Row(s)`
      : riskLevel === 'warning'
        ? `Mapped ${outRows.length} Native Shopify Rows (Stripped ${strippedColumns.length} Matrixify Columns)`
        : `Clean Conversion — ${outRows.length} Native Shopify Rows Ready to Import`;

  const summary = `Parsed ${parsed.rows.length} Matrixify row(s), stripped ${strippedColumns.length} unsupported Matrixify column(s), and generated ${outRows.length} ${
    targetMode === 'shopify_inventory' ? 'Native Shopify Inventory CSV' : 'Native Shopify Product CSV'
  } row(s).`;

  return {
    riskLevel,
    headline,
    summary,
    summaryMetrics,
    issues,
    tablePreview,
    downloadableCsv: {
      filename:
        targetMode === 'shopify_inventory'
          ? 'shopify-native-inventory.csv'
          : 'shopify-native-products.csv',
      buttonLabel:
        targetMode === 'shopify_inventory'
          ? 'Download Native Inventory CSV'
          : 'Download Native Product CSV',
      content: stringifyCsv(outputHeaders, outRows, { includeBom: false }),
      mimeType: 'text/csv;charset=utf-8;',
    },
    stockGuardHook,
  };
}

const tool7SampleMatrixifyCsv = [
  'ID,Handle,Command,Title,Body HTML,Vendor,Type,Status,Variant Command,Option1 Name,Option1 Value,Option2 Name,Option2 Value,Variant SKU,Variant Price,Variant Compare At Price,Variant Barcode,Variant Weight,Variant Weight Unit,Variant Inventory Qty,Inventory Available: Main Warehouse,Inventory Available: West Coast 3PL,Metafield: custom.fabric [single_line_text_field],Variant Metafield: erp.bin_location [single_line_text_field]',
  '8492019283,organic-linen-shirt,MERGE,Organic Linen Button-Down,<p>Breathable summer linen.</p>,Harbor Loom,Shirts,Active,MERGE,Size,Medium,Color,Sand,LIN-SND-M,78.00,98.00,019428371920,0.32,kg,62,42,20,100% Belgian Flax,BIN-A12',
  '8492019283,organic-linen-shirt,MERGE,,,,,Active,MERGE,Size,Large,Color,Sand,LIN-SND-L,78.00,98.00,019428371937,0.35,kg,25,25,0,100% Belgian Flax,BIN-A14',
  '8492019284,canvas-utility-apron,REPLACE,Canvas Utility Apron,<p>Heavy waxed canvas.</p>,Harbor Loom,Accessories,active,MERGE,Color,Charcoal,,,APR-CHR-OS,54.00,,019428372101,420,g,18,18,0,16oz Waxed Canvas,BIN-C03',
  '8492019285,discontinued-straw-hat,MERGE,Summer Straw Hat,<p>End of season.</p>,Harbor Loom,Hats,archived,DELETE,Size,One Size,,,HAT-STR-OS,36.00,,019428372999,180,g,0,0,0,,BIN-Z99',
].join('\n');

const matrixifyMapperTool: ToolDefinition = {
  slug: 'matrixify-to-shopify-native-csv-mapper',
  category: 'csv-rescue',
  shortName: 'Matrixify → Native Mapper',
  title: 'Matrixify to Shopify Native CSV Mapper — Convert & Strip Unsupported Headers',
  seoTitle: 'Free Matrixify to Shopify Native CSV Mapper & Converter | StockGuard',
  metaDescription:
    'Convert Matrixify Excel/CSV exports into clean Native Shopify Product or Inventory CSVs. Strips ID, Command, and Metafield headers and unpivots multi-location columns.',
  h1: 'Matrixify to Shopify Native CSV Mapper',
  subtitle:
    'Trying to import a Matrixify export directly into Shopify Admin? Strip ID, Command, and Metafield headers, convert Body HTML and weights, and unpivot multi-location inventory cleanly.',
  badge: 'Format Converter',
  inputs: [
    {
      id: 'matrixifyCsv',
      label: 'Matrixify Export CSV',
      type: 'csv',
      placeholder: 'Paste a Matrixify Products CSV export (with ID, Command, Inventory Available: <Location>, Metafield: ...)...',
      helperText: 'Supports Matrixify Products exports with multi-location columns and Metafields.',
      rows: 8,
    },
    {
      id: 'targetMode',
      label: 'Target Native Shopify CSV Format',
      type: 'select',
      defaultValue: 'shopify_inventory',
      options: [
        { value: 'shopify_inventory', label: 'Native Shopify Inventory CSV' },
        { value: 'shopify_product', label: 'Native Shopify Product CSV' },
      ],
      helperText:
        'Choose Inventory CSV to unpivot multi-location columns into Location rows, or Product CSV for catalog/price edits.',
    },
    {
      id: 'defaultLocation',
      label: 'Default Shopify Location Name',
      type: 'text',
      defaultValue: 'Main Warehouse',
      placeholder: 'Main Warehouse',
      helperText: 'Used when no "Inventory Available: <Location>" columns are present (or for single-location Product CSV fallback).',
    },
  ],
  sampleButtonLabel: 'Load Sample Matrixify Export CSV',
  sampleData: {
    matrixifyCsv: tool7SampleMatrixifyCsv,
    targetMode: 'shopify_inventory',
    defaultLocation: 'Main Warehouse',
  },
  run: runMatrixifyMapper,
  seo: {
    painPointHeadline: 'Why Matrixify Exports Fail Native Shopify CSV Imports Immediately',
    painPointParagraphs: [
      'Matrixify (formerly Excelify) uses an extended schema designed for its own bulk importer: columns like ID, Command, Variant Command, Body HTML, Variant Cost, Metafield: custom.*, and horizontal Inventory Available: Warehouse A columns. If you migrate stores, pause your Matrixify subscription, or hand a sheet to a team member who uploads it through Shopify Admin → Products → Import, Shopify immediately rejects the file with cryptic "Invalid CSV Header" errors.',
      'Even trickier than rejected headers are silent semantic mismatches. Matrixify stores multi-warehouse inventory horizontally across separate columns (Inventory Available: East Coast, Inventory Available: West Coast), whereas Native Shopify Inventory CSV expects one row per SKU per Location. Meanwhile, Matrixify rows marked Command = DELETE or Variant Command = DELETE would actually re-create or update products if flattened and uploaded natively.',
      'This mapper translates Matrixify conventions directly into Shopify’s strict native CSV expectations: stripping system and metafield columns, isolating DELETE/REPLACE risks, normalizing Body (HTML), Cost per item, Variant Grams, and lowercase Status, or unpivoting multi-location inventory into clean Location rows.',
    ],
    howToSteps: [
      {
        title: 'Paste Your Matrixify Export CSV',
        description:
          'Copy rows from your Matrixify CSV export (comma, semicolon, or tab-delimited) into the input box.',
      },
      {
        title: 'Select Inventory or Product CSV Mode',
        description:
          'Pick Native Shopify Inventory CSV to preserve multi-location stock columns as Location rows, or Native Shopify Product CSV for catalog fields.',
      },
      {
        title: 'Review Stripped Columns & DELETE Risks',
        description:
          'Check any Metafield columns stripped and verify that Matrixify DELETE rows were safely excluded before upload.',
      },
      {
        title: 'Download & Import Into Shopify Admin',
        description:
          'Export the UTF-8 (no BOM) native CSV and upload it straight into Shopify Admin → Inventory or Products.',
      },
    ],
    technicalNotes: [
      'In Native Shopify Inventory CSV mode, each "Inventory Available: <Location>" column is unpivoted into an explicit Location row mapped to SKU instead of Variant SKU.',
      'In Native Shopify Product CSV mode, "Body HTML" maps to "Body (HTML)", "Variant Cost" maps to "Cost per item", "Variant Weight" converts kg/lb/oz to integer "Variant Grams", and Status normalizes to lowercase.',
      'Rows with Command = DELETE or Variant Command = DELETE are flagged critical and excluded so native Shopify imports never resurrect deleted items.',
      'Output CSVs omit UTF-8 BOM bytes to prevent Shopify’s classic "Missing headers: Handle" import failure.',
    ],
    faqs: [
      {
        question: 'Why did Shopify say "Unknown header: Command" or "ID" when I uploaded my CSV?',
        answer:
          'Those columns belong to Matrixify’s extended schema. Shopify’s native CSV importer rejects ID, Command, Variant Command, and Metafield columns.',
      },
      {
        question: 'Which target mode should I choose for multi-warehouse inventory?',
        answer:
          'Choose Native Shopify Inventory CSV. Native Product CSV only accepts a single Variant Inventory Qty column, whereas Inventory CSV supports per-location rows.',
      },
      {
        question: 'What happens to my Matrixify Metafield columns?',
        answer:
          'Native Shopify CSV imports do not support importing Metafields, so they are stripped cleanly and listed in the warning diagnostics so you do not lose track of them.',
      },
      {
        question: 'Can I import the converted file right back into Shopify without Matrixify?',
        answer:
          'Yes—once you review any flagged DELETE or REPLACE commands, the output uses standard native Shopify Inventory or Product headers ready for Admin upload.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums',
      'Shopify Partner Slack',
      'r/ecommerce',
    ],
    searchTriggers: [
      'import matrixify csv into shopify natively',
      'shopify invalid header id command variant command',
      'convert matrixify export to shopify csv',
      'body html vs body (html) shopify csv',
    ],
    threadArchetype:
      'Merchant who exported from Matrixify (or got a Matrixify sheet from an agency) and keeps hitting "Invalid CSV header" in native Shopify Admin.',
    replyTemplate:
      'Matrixify adds columns like ID, Command, Variant Command, Body HTML (instead of Body (HTML)), and horizontal Inventory Available: <Location> headers that Shopify’s native importer rejects. If you run it through this free browser converter: https://tomphere.github.io/shopify-inventory-tools/tools/matrixify-to-shopify-native-csv-mapper/ — it strips the Matrixify-only columns, excludes DELETE rows, and unpivots multi-location columns into native Location rows. For automated multi-location stock sync without manual CSV conversions, StockGuard also includes a free $0 Sandbox.',
  },
};

/* -------------------------------------------------------------------------- */
/* Tool 8: Shopify Variant & Option Limit Checker                             */
/* -------------------------------------------------------------------------- */

function buildTool8SampleCsv(): string {
  const rows: string[] = [
    'Handle,Title,Option1 Name,Option1 Value,Option2 Name,Option2 Value,Option3 Name,Option3 Value,Option4 Name,Option4 Value,Variant SKU,Variant Price,Variant Inventory Qty',
  ];

  // Product 1: 102 variants (exceeds classic 100-variant CSV limit!)
  const sizes = ['US 6', 'US 7', 'US 8', 'US 9', 'US 10', 'US 11'];
  const colors = [
    'Chalk',
    'Obsidian',
    'Sage',
    'Cobalt',
    'Sandstone',
    'Crimson',
    'Slate',
    'Ochre',
    'Forest',
    'Espresso',
    'Lavender',
    'Graphite',
    'Coral',
    'Teal',
    'Ivory',
    'Navy',
    'Olive',
  ];
  let idx = 0;
  for (const color of colors) {
    for (const size of sizes) {
      const title = idx === 0 ? 'Aeroknit Custom Runner' : '';
      const sku = `SNK-${color.slice(0, 3).toUpperCase()}-${size.replace(/\s+/g, '')}`;
      rows.push(
        `mega-custom-sneaker,${title},Size,${size},Color,${color},Edition,Standard,,,${sku},128.00,15`,
      );
      idx++;
    }
  }

  // Product 2: 4 options (Option4 Name/Value)
  rows.push(
    'travel-duffel-pack,Weekender Travel Duffel,Size,45L,Color,Olive,Fabric,Ballistic Nylon,Strap Style,Padded Leather,DUF-45-OLV-LTH,189.00,22',
  );
  rows.push(
    'travel-duffel-pack,,Size,45L,Color,Olive,Fabric,Ballistic Nylon,Strap Style,Webbing Nylon,DUF-45-OLV-WEB,169.00,30',
  );

  // Product 3: Duplicate (Option1, Option2, Option3) combo + orphan row missing Option1 Value
  rows.push(
    'merino-ribbed-beanie,Merino Ribbed Beanie,Size,One Size,Color,Forest,,,,,BNE-FOR-01,34.00,45',
  );
  rows.push(
    'merino-ribbed-beanie,,Size,One Size,Color,Forest,,,,,BNE-FOR-02,34.00,12',
  );
  rows.push(
    'merino-ribbed-beanie,,Size,,Color,Charcoal,,,,,BNE-CHR-ORPHAN,34.00,19',
  );

  // Product 4: Blank Title on parent (first) Handle row
  rows.push(
    'ceramic-pour-over-set,,Color,Matte White,,,,,,,POUR-WHT-01,56.00,28',
  );
  rows.push(
    'ceramic-pour-over-set,,Color,Speckled Clay,,,,,,,POUR-CLY-02,58.00,14',
  );

  return rows.join('\n');
}

function runVariantOptionChecker(values: Record<string, string | number>): ToolRunResult {
  const productCsv = asString(values.productCsv);
  const variantCap = Math.round(asBoundNumber(values.variantCap, 100, 1, 5000));

  const baseAuditHeaders = [
    'Handle',
    'Title',
    'Option1 Name',
    'Option1 Value',
    'Option2 Name',
    'Option2 Value',
    'Option3 Name',
    'Option3 Value',
    'Variant SKU',
    'Variant Price',
    'Variant Inventory Qty',
    'Handle Variant Count',
    'Audit Status',
    'Issues Detected',
    'Fix Applied',
  ];

  const stockGuardHook: ToolRunResult['stockGuardHook'] = {
    riskBadge: 'Catalog Limit & Variant Safety',
    headline: 'Keep Complex Variants & Multi-Option Bundles Synced Without CSV Failures',
    body: 'Splitting 100+ variant SKUs or replacing Option4 workarounds with bundles creates inventory drift fast. StockGuard handles Shared-Component Bundle Sync and tests every update in the $0 Sandbox Plan Forever.',
    featureHighlight:
      'Shared-Component Bundle Sync · $0 Sandbox Plan Forever · 1-Click Rollback · Starter $19 / Growth $39 / Pro $79/mo',
  };

  if (!productCsv.trim()) {
    return makeEmptyCsvResult({
      headline: 'Paste a Shopify Product CSV to Audit Variant Caps & Option Limits',
      summary:
        'Check Handles against Shopify’s 100-variant (or custom) cap, the 3-option limit, duplicate option combinations, orphan rows missing Option1 Value, and blank parent Titles.',
      metricLabels: ['Products (Handles)', 'Over-Cap Handles', 'Option / Combo Errors', 'Total Rows Audited'],
      itemKey: 'VARIANT-CHECK-EMPTY',
      issueText: 'Product CSV input is empty.',
      impactText: 'Cannot inspect Handle groupings, option limits, or duplicate variants.',
      fixText: 'Paste your Shopify Product CSV or load the sample dataset.',
      filename: 'shopify-variant-audit-repaired.csv',
      buttonLabel: 'Download Repaired & Annotated CSV',
      csvHeaders: baseAuditHeaders,
      tableTitle: 'Variant & Option Audit Preview',
      stockGuardHook,
    });
  }

  const parsed = parseCsv(productCsv);
  if (parsed.rows.length === 0) {
    return makeEmptyCsvResult({
      headline: 'Product CSV Contains Headers Only (0 Data Rows)',
      summary: 'Detected header columns, but zero product or variant rows to audit.',
      metricLabels: ['Products (Handles)', 'Over-Cap Handles', 'Option / Combo Errors', 'Total Rows Audited'],
      itemKey: 'VARIANT-CHECK-NO-ROWS',
      issueText: 'Product CSV contains zero data rows.',
      impactText: 'No Handle groups found to validate.',
      fixText: 'Provide a Shopify Product CSV with at least one product row.',
      filename: 'shopify-variant-audit-repaired.csv',
      buttonLabel: 'Download Repaired & Annotated CSV',
      csvHeaders: baseAuditHeaders,
      tableTitle: 'Variant & Option Audit Preview',
      stockGuardHook,
    });
  }

  const headers = parsed.headers;
  const extraOptionCols = headers.filter((h) => /^option\s*([4-9]|[1-9]\d+)\s*(name|value)?$/i.test(h.trim()));

  interface IndexedRow {
    rowIndex: number;
    raw: Record<string, string>;
    handle: string;
    isImage: boolean;
  }

  const handleOrder: string[] = [];
  const groups = new Map<string, IndexedRow[]>();

  parsed.rows.forEach((row, idx) => {
    const handle = getExactCell(row, headers, ['Handle', 'Product Handle']);
    const groupKey = handle || `__MISSING_HANDLE_${idx + 1}`;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, []);
      handleOrder.push(groupKey);
    }
    groups.get(groupKey)!.push({
      rowIndex: idx,
      raw: row,
      handle,
      isImage: isImageOnlyRow(row, headers),
    });
  });

  const issues: DiagnosticIssue[] = [];
  const repairedRows: Record<string, string | number>[] = [];

  let overCapHandles = 0;
  let option4Violations = 0;
  let duplicateComboCount = 0;
  let orphanOption1Count = 0;
  let blankParentTitleCount = 0;

  if (extraOptionCols.length > 0) {
    // Check if any row actually has values in Option4+; if header exists with all blanks, emit warning
    const anyNonEmptyOpt4 = parsed.rows.some((r) =>
      extraOptionCols.some((c) => (r[c] ?? '').trim() !== ''),
    );
    if (!anyNonEmptyOpt4) {
      issues.push({
        severity: 'warning',
        itemKey: 'HEADER-OPTION4',
        scope: '3-Option Limit',
        issue: `Header contains unsupported option column(s): ${extraOptionCols.join(', ')}`,
        impact: 'Shopify Product CSV strictly allows Option1, Option2, and Option3; Option4 headers cause import failure.',
        fixApplied: 'Removed empty Option4+ columns from the repaired CSV.',
      });
    }
  }

  for (const groupKey of handleOrder) {
    const items = groups.get(groupKey)!;
    const isMissingHandle = groupKey.startsWith('__MISSING_HANDLE_');
    const displayHandle = isMissingHandle ? '(missing handle)' : groupKey;

    if (isMissingHandle) {
      issues.push({
        severity: 'critical',
        itemKey: `Row ${items[0].rowIndex + 2}`,
        scope: 'Missing Handle',
        issue: 'Product row has a blank Handle',
        impact: 'Shopify requires a URL Handle on every row to group variants into a product.',
        fixApplied: 'Assigned temporary handle placeholder in repaired CSV for review.',
      });
    }

    const variantItems = items.filter((it) => !it.isImage);
    const variantCount = variantItems.length;

    // 1. Check variantCap
    if (variantCount > variantCap) {
      overCapHandles++;
      issues.push({
        severity: 'critical',
        itemKey: displayHandle,
        scope: `Variant Cap (>${variantCap})`,
        issue: `Handle "${displayHandle}" has ${variantCount} variants, exceeding cap of ${variantCap}`,
        impact:
          'Standard Shopify CSV imports and legacy themes fail at 100 variants per product (only newer GraphQL/Plus 2,048-variant endpoints accept >100 variants).',
        fixApplied: `Annotated all ${variantCount} rows; split excess variants into a second Handle (e.g., "${displayHandle}-part-2") or adjust variantCap.`,
      });
    }

    // 2. Check blank Title on parent (first) Handle row
    const firstItem = items[0];
    const firstTitle = getExactCell(firstItem.raw, headers, ['Title', 'Product Title']);
    let repairedParentTitle = firstTitle;
    if (!firstTitle) {
      blankParentTitleCount++;
      const fallbackTitle = items
        .map((it) => getExactCell(it.raw, headers, ['Title', 'Product Title']))
        .find((t) => t !== '');
      repairedParentTitle = fallbackTitle || humanizeHandle(isMissingHandle ? 'untitled-product' : displayHandle);
      issues.push({
        severity: 'critical',
        itemKey: displayHandle,
        scope: 'Blank Parent Title',
        issue: `Parent (first) row for "${displayHandle}" has a blank Title`,
        impact: 'Shopify rejects the entire product group with "Title can’t be blank" if row 1 of a Handle lacks a Title.',
        fixApplied: fallbackTitle
          ? `Lifted Title "${repairedParentTitle}" onto the parent row.`
          : `Generated Title "${repairedParentTitle}" from Handle slug on the parent row.`,
      });
    }

    // 3. Per-row checks inside Handle: Option4+, orphan Option1 Value, duplicate (Option1, Option2, Option3)
    const seenCombos = new Map<string, string>();
    let handleUsedOpt4 = false;

    items.forEach((item, posInGroup) => {
      const row = item.raw;
      const sku = getExactCell(row, headers, ['Variant SKU', 'SKU']);
      const rowIssues: string[] = [];
      const rowFixes: string[] = [];
      let rowSeverity: 'CRITICAL' | 'WARNING' | 'OK' = 'OK';

      let title = getExactCell(row, headers, ['Title', 'Product Title']);
      if (posInGroup === 0 && !title) {
        title = repairedParentTitle;
        rowSeverity = 'CRITICAL';
        rowIssues.push('Blank Title on parent Handle row');
        rowFixes.push(`Populated Title "${repairedParentTitle}"`);
      }

      if (variantCount > variantCap && !item.isImage) {
        rowSeverity = 'CRITICAL';
        rowIssues.push(`Handle exceeds ${variantCap}-variant limit (${variantCount} variants)`);
        rowFixes.push('Split Handle or migrate to 2,048-variant API');
      }

      let opt1Name = getExactCell(row, headers, ['Option1 Name']);
      let opt1Val = getExactCell(row, headers, ['Option1 Value']);
      let opt2Name = getExactCell(row, headers, ['Option2 Name']);
      let opt2Val = getExactCell(row, headers, ['Option2 Value']);
      let opt3Name = getExactCell(row, headers, ['Option3 Name']);
      let opt3Val = getExactCell(row, headers, ['Option3 Value']);

      const opt4Name = getExactCell(row, headers, ['Option4 Name']);
      const opt4Val = getExactCell(row, headers, ['Option4 Value']);
      const extraNonEmpty = extraOptionCols
        .map((c) => (row[c] ?? '').trim())
        .filter((v) => v !== '');

      if (opt4Name || opt4Val || extraNonEmpty.length > 0) {
        option4Violations++;
        handleUsedOpt4 = true;
        rowSeverity = 'CRITICAL';
        const val4 = opt4Val || extraNonEmpty.join(' / ');
        rowIssues.push(`Exceeds 3-option limit (Option4: ${opt4Name || 'Option4'}=${val4 || 'set'})`);
        if (!opt3Val && val4) {
          opt3Name = opt3Name || opt4Name || 'Option3';
          opt3Val = val4;
          rowFixes.push(`Promoted Option4 ("${val4}") into Option3`);
        } else if (opt3Val && val4) {
          opt3Val = `${opt3Val} / ${val4}`;
          rowFixes.push(`Merged Option4 ("${val4}") into Option3 Value & stripped Option4`);
        } else {
          rowFixes.push('Stripped Option4 columns');
        }
      }

      if (!item.isImage) {
        // Orphan check: Option1 Value missing on variant row
        if (!opt1Val) {
          orphanOption1Count++;
          rowSeverity = 'CRITICAL';
          const repairedOpt1 =
            variantCount === 1 && !opt2Val && !opt3Val
              ? 'Default Title'
              : sku
                ? `Option-${sku}`
                : `Variant-${posInGroup + 1}`;
          opt1Name = opt1Name || 'Title';
          opt1Val = repairedOpt1;
          rowIssues.push('Orphan variant row missing Option1 Value');
          rowFixes.push(`Filled Option1 Value with "${repairedOpt1}"`);
          issues.push({
            severity: 'critical',
            itemKey: sku || `${displayHandle}#${posInGroup + 1}`,
            scope: 'Orphan Option1 Value',
            issue: `Variant row under "${displayHandle}" is missing Option1 Value`,
            impact: 'Shopify throws "Option1 Value can’t be blank" and skips or aborts the variant import.',
            fixApplied: `Auto-filled Option1 Value with "${repairedOpt1}" in repaired CSV.`,
          });
        }

        // Duplicate (Option1, Option2, Option3) combination check
        const comboKey = [
          opt1Val.trim().toLowerCase(),
          opt2Val.trim().toLowerCase(),
          opt3Val.trim().toLowerCase(),
        ].join('||');

        const existingSkuOrRow = seenCombos.get(comboKey);
        if (existingSkuOrRow !== undefined) {
          duplicateComboCount++;
          rowSeverity = 'CRITICAL';
          const comboLabel = [opt1Val, opt2Val, opt3Val].filter(Boolean).join(' / ');
          rowIssues.push(`Duplicate option combination "${comboLabel}" (collides with ${existingSkuOrRow})`);
          rowFixes.push('Deduplicate or differentiate Option1-3 Value before import');
          issues.push({
            severity: 'critical',
            itemKey: sku || `${displayHandle}#${posInGroup + 1}`,
            scope: 'Duplicate Variant Combo',
            issue: `Duplicate (${comboLabel}) under "${displayHandle}" collides with ${existingSkuOrRow}`,
            impact: 'Shopify aborts the product import with "The variant already exists".',
            fixApplied: 'Flagged colliding row in Repaired/Annotated CSV for merge or option differentiation.',
          });
        } else {
          seenCombos.set(comboKey, sku || `row ${item.rowIndex + 2}`);
        }
      } else {
        rowFixes.push('Preserved auxiliary product image row');
      }

      repairedRows.push({
        Handle: isMissingHandle ? `missing-handle-${item.rowIndex + 1}` : displayHandle,
        Title: title,
        'Option1 Name': opt1Name,
        'Option1 Value': opt1Val,
        'Option2 Name': opt2Name,
        'Option2 Value': opt2Val,
        'Option3 Name': opt3Name,
        'Option3 Value': opt3Val,
        'Variant SKU': sku,
        'Variant Price': getExactCell(row, headers, ['Variant Price', 'Price']),
        'Variant Inventory Qty': getExactCell(row, headers, ['Variant Inventory Qty', 'Qty', 'Available']),
        'Handle Variant Count': variantCount,
        'Audit Status': rowSeverity,
        'Issues Detected': rowIssues.length > 0 ? rowIssues.join('; ') : 'None',
        'Fix Applied': rowFixes.length > 0 ? rowFixes.join('; ') : 'Valid',
      });
    });

    if (handleUsedOpt4) {
      issues.push({
        severity: 'critical',
        itemKey: displayHandle,
        scope: '3-Option Limit Violation',
        issue: `Handle "${displayHandle}" uses Option4 columns beyond Shopify’s 3-option maximum`,
        impact: 'Shopify strictly enforces Option1, Option2, and Option3; any Option4 field breaks CSV import.',
        fixApplied: 'Consolidated Option4 values into Option3 and removed Option4 columns from repaired CSV.',
      });
    }
  }

  const riskLevel = computeRiskLevel(issues);
  const totalOptionComboErrors =
    option4Violations + duplicateComboCount + orphanOption1Count + blankParentTitleCount;

  // Put critical/flagged rows first in preview, while keeping full Handle order in CSV download!
  const previewCandidateRows = [
    ...repairedRows.filter((r) => r['Audit Status'] !== 'OK'),
    ...repairedRows.filter((r) => r['Audit Status'] === 'OK'),
  ];

  const previewCols = [
    'Handle',
    'Title',
    'Option1 Value',
    'Option2 Value',
    'Option3 Value',
    'Variant SKU',
    'Handle Variant Count',
    'Audit Status',
    'Fix Applied',
  ];

  const tablePreview: TablePreview = {
    title: 'Variant Limit & Option Compliance Preview',
    headers: previewCols,
    rows: capPreviewRows(previewCandidateRows).map((r) => previewCols.map((c) => r[c] ?? '')),
  };

  const summaryMetrics: SummaryMetric[] = [
    {
      label: 'Products (Handles)',
      value: formatNumber(handleOrder.length),
      subtext: `${parsed.rows.length} total CSV rows`,
      tone: 'neutral',
    },
    {
      label: 'Over-Cap Handles',
      value: formatNumber(overCapHandles),
      subtext: `Cap set at ${variantCap} variants`,
      tone: overCapHandles > 0 ? 'danger' : 'success',
    },
    {
      label: 'Option / Combo Errors',
      value: formatNumber(totalOptionComboErrors),
      subtext: `${duplicateComboCount} dups · ${orphanOption1Count} orphans · ${blankParentTitleCount} blank titles`,
      tone: totalOptionComboErrors > 0 ? 'danger' : 'success',
    },
    {
      label: 'Option4 Violations',
      value: formatNumber(option4Violations),
      subtext: 'Max 3 options allowed',
      tone: option4Violations > 0 ? 'danger' : 'success',
    },
  ];

  const headline =
    riskLevel === 'healthy'
      ? `All ${handleOrder.length} Products Pass Shopify’s ${variantCap}-Variant & 3-Option Limits`
      : `Detected ${issues.length} Catalog Structure Violation${issues.length === 1 ? '' : 's'} Across ${handleOrder.length} Product(s)`;

  const summary =
    riskLevel === 'healthy'
      ? `Audited ${parsed.rows.length} rows across ${handleOrder.length} Handle(s). Every product is within the ${variantCap}-variant cap, uses at most 3 options, has unique option combinations, and has valid parent Titles.`
      : `Audited ${parsed.rows.length} rows across ${handleOrder.length} Handle(s). Found ${overCapHandles} Handle(s) over the ${variantCap}-variant limit, ${option4Violations} Option4 row(s), ${duplicateComboCount} duplicate option combo(s), ${orphanOption1Count} orphan row(s) missing Option1 Value, and ${blankParentTitleCount} blank parent Title(s).`;

  return {
    riskLevel,
    headline,
    summary,
    summaryMetrics,
    issues,
    tablePreview,
    downloadableCsv: {
      filename: 'shopify-variant-audit-repaired.csv',
      buttonLabel: 'Download Repaired & Annotated CSV',
      content: stringifyCsv(baseAuditHeaders, repairedRows, { includeBom: false }),
      mimeType: 'text/csv;charset=utf-8;',
    },
    stockGuardHook,
  };
}

const variantOptionCheckerTool: ToolDefinition = {
  slug: 'shopify-variant-option-limit-checker',
  category: 'csv-rescue',
  shortName: 'Variant & Option Checker',
  title: 'Shopify Variant & Option Limit Checker — 100-Variant & 3-Option Validator',
  seoTitle: 'Free Shopify Variant & 3-Option Limit CSV Checker | StockGuard',
  metaDescription:
    'Audit Shopify Product CSVs for the 100-variant (or 2,048-variant) cap, 3-option limit (Option4 errors), duplicate option combos, orphan Option1 rows, and blank parent Titles.',
  h1: 'Shopify Variant & 3-Option Limit CSV Checker',
  subtitle:
    'Catch "Exceeds 100 variants", "Option4 not allowed", "Variant already exists", and "Title can’t be blank" errors before Shopify aborts your Product CSV import mid-batch.',
  badge: 'Catalog Structure Audit',
  inputs: [
    {
      id: 'productCsv',
      label: 'Shopify Product CSV',
      type: 'csv',
      placeholder: 'Paste your Shopify Product CSV (grouped by Handle with Option1-3 columns)...',
      helperText: 'Supports classic 100-variant CSV checks or higher GraphQL/Plus limits via Variant Cap.',
      rows: 8,
    },
    {
      id: 'variantCap',
      label: 'Max Variants Per Handle (Cap)',
      type: 'number',
      defaultValue: 100,
      helperText:
        'Classic Shopify CSV/theme limit is 100 variants per Handle (Shopify is rolling out up to 2,048 via new APIs).',
    },
  ],
  sampleButtonLabel: 'Load Sample 102-Variant & Option4 Faulty CSV',
  sampleData: {
    productCsv: buildTool8SampleCsv(),
    variantCap: 100,
  },
  run: runVariantOptionChecker,
  seo: {
    painPointHeadline: 'Why One Bad Option Row Can Abort a 10,000-Row Shopify Import Halfway Through',
    painPointParagraphs: [
      'Shopify’s Product CSV importer validates structural rules per Handle: classic CSV imports and many storefronts reject any product exceeding 100 variants (even as Shopify rolls out 2,048-variant support on newer APIs), strictly ban Option4 columns beyond the 3-option ceiling, and abort the product if two rows share the exact same Option1 + Option2 + Option3 combination.',
      'Even subtler failures come from blank parent Titles and orphan rows. In Shopify CSVs, only the very first row of a Handle is required to carry Title, while additional rows leave Title blank. Re-sorting a spreadsheet in Excel by SKU or Price breaks that Handle grouping—leaving row 1 of a Handle with a blank Title, or stranding a variant row without Option1 Value.',
      'This checker groups rows by Handle in exact CSV order, ignores pure multi-image rows so gallery images don’t skew variant counts, flags every structural blocker upfront, and exports a repaired and annotated CSV with parent Titles restored, Option4 consolidated, and duplicate combos pinpointed.',
    ],
    howToSteps: [
      {
        title: 'Paste Your Shopify Product CSV',
        description:
          'Drop your Product CSV export or supplier catalog build into the input box.',
      },
      {
        title: 'Set Your Variant Cap',
        description:
          'Keep the default 100-variant cap for standard Shopify CSV/theme compatibility, or raise it if your store is on the 2,048-variant rollout.',
      },
      {
        title: 'Review Structural Blockers by Handle',
        description:
          'Inspect over-cap products, Option4 violations, duplicate (Option1, Option2, Option3) tuples, orphan Option1 rows, and missing parent Titles.',
      },
      {
        title: 'Download the Repaired & Annotated CSV',
        description:
          'Export the cleaned sheet with auto-repaired Titles, Option4 consolidations, and row-by-row Audit Status flags.',
      },
    ],
    technicalNotes: [
      'Groups rows sequentially by Handle and preserves Shopify’s rule that row 1 of each Handle must carry a non-blank Title.',
      'Distinguishes auxiliary product image rows (Image Src present with blank SKU, options, price, and qty) from real variant rows so extra images do not inflate variant counts.',
      'Detects case-insensitive, whitespace-trimmed collisions across (Option1 Value, Option2 Value, Option3 Value) tuples under each Handle.',
      'Automatically strips Option4+ columns and merges Option4 values into Option3 in the repaired CSV so rows do not fail schema validation.',
    ],
    faqs: [
      {
        question: 'Does Shopify still have a 100-variant limit?',
        answer:
          'Shopify has begun rolling out support for up to 2,048 variants per product via modern GraphQL APIs, but standard Product CSV workflows, many apps, and older themes still enforce the classic 100-variant cap. You can configure the Variant Cap field to match your store.',
      },
      {
        question: 'Why did Shopify throw "The variant already exists" on my CSV?',
        answer:
          'That error happens when two rows sharing the same Handle have identical Option1 Value, Option2 Value, and Option3 Value (even if their Variant SKUs are different).',
      },
      {
        question: 'What is an orphan row missing Option1 Value?',
        answer:
          'If a row includes a Variant SKU or Variant Price under a Handle but leaves Option1 Value blank, Shopify cannot create a valid variant and rejects the row.',
      },
      {
        question: 'How does blank Title happen when sorting in Excel?',
        answer:
          'Shopify exports put Title only on the first row of each Handle. Sorting by SKU or Inventory Qty moves that first row elsewhere, leaving another variant at row 1 with a blank Title.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums',
      'r/dropship',
      'Shopify Theme & App Developer Discords',
    ],
    searchTriggers: [
      'shopify csv exceeded 100 variants limit',
      'option4 shopify csv error',
      'the variant already exists shopify csv import',
      'shopify csv title cant be blank after sorting',
    ],
    threadArchetype:
      'Merchant getting cryptic Shopify Product CSV import errors ("Title can’t be blank", "variant already exists", or 100-variant / 3-option failures) after editing in Excel.',
    replyTemplate:
      'That usually happens when Excel sorting moves the blank-Title variant row above the parent Handle row, two SKUs collide on the same (Option1, Option2, Option3) tuple, or a Handle crosses 100 variants / 3 options. You can paste your CSV into this free local validator: https://tomphere.github.io/shopify-inventory-tools/tools/shopify-variant-option-limit-checker/ — it groups by Handle, flags duplicates/Option4/orphans, and exports a repaired sheet right in your browser. If you end up splitting Option4 or >100-variant combos into separate items or bundles, StockGuard’s $0 Sandbox also helps keep shared component inventory synced cleanly.',
  },
};

/* -------------------------------------------------------------------------- */
/* Tool 9: Shopify Bulk Price & Compare-At Validator                          */
/* -------------------------------------------------------------------------- */

function runBulkPriceValidator(values: Record<string, string | number>): ToolRunResult {
  const priceCsv = asString(values.priceCsv);
  const minSafePrice = asBoundNumber(values.minSafePrice, 1, 0, 1000000);
  const maxDiscountPct = asBoundNumber(values.maxDiscountPct, 80, 1, 99.9);

  const defaultHeaders = [
    'Handle',
    'Title',
    'Variant SKU',
    'Option1 Value',
    'Variant Price',
    'Variant Compare At Price',
    'Calculated Discount %',
    'Audit Status',
    'Audit Action',
  ];

  const stockGuardHook: ToolRunResult['stockGuardHook'] = {
    riskBadge: 'Pricing & Margin Protection',
    headline: 'Don’t Let a Bulk CSV Typo Sell Your Best-Sellers for $0.00',
    body: 'Alongside catalog pricing audits, StockGuard protects your store from supplier CSV wipeouts with a 20% Zero-Out Circuit Breaker, $0 Sandbox Plan Forever dry-runs, and immutable 1-Click Rollback.',
    featureHighlight:
      '$0 Sandbox Plan Forever · 20% Zero-Out Circuit Breaker · 1-Click Rollback · Starter $19 / Growth $39 / Pro $79/mo',
  };

  if (!priceCsv.trim()) {
    return makeEmptyCsvResult({
      headline: 'Paste a Shopify Pricing CSV to Validate Prices & Compare-At Margins',
      summary:
        'Detect inverted Price > Compare At errors, $0.00 giveaway traps, negative prices, and extreme discount typos before pushing bulk price changes live.',
      metricLabels: ['Variants Audited', 'Critical Price Traps', 'Inverted Compare-At', 'Extreme Discounts'],
      itemKey: 'PRICE-CSV-EMPTY',
      issueText: 'Price CSV input is empty.',
      impactText: 'Cannot audit Variant Price and Variant Compare At Price safety without CSV data.',
      fixText: 'Paste your Shopify CSV or load the sample faulty pricing sheet.',
      filename: 'shopify-safe-corrected-prices.csv',
      buttonLabel: 'Download Safe Corrected CSV',
      csvHeaders: defaultHeaders,
      tableTitle: 'Bulk Price & Compare-At Audit Preview',
      stockGuardHook,
    });
  }

  const parsed = parseCsv(priceCsv);
  if (parsed.rows.length === 0) {
    return makeEmptyCsvResult({
      headline: 'Pricing CSV Has Headers Only (0 Data Rows)',
      summary: 'Header columns detected, but no variant rows to validate.',
      metricLabels: ['Variants Audited', 'Critical Price Traps', 'Inverted Compare-At', 'Extreme Discounts'],
      itemKey: 'PRICE-CSV-NO-ROWS',
      issueText: 'Pricing CSV contains zero data rows.',
      impactText: 'No prices found to audit.',
      fixText: 'Upload a CSV containing product or variant pricing rows.',
      filename: 'shopify-safe-corrected-prices.csv',
      buttonLabel: 'Download Safe Corrected CSV',
      csvHeaders: defaultHeaders,
      tableTitle: 'Bulk Price & Compare-At Audit Preview',
      stockGuardHook,
    });
  }

  const headers = parsed.headers;
  const priceCol = findExactColumn(headers, ['Variant Price', 'Price', 'Unit Price', 'Sale Price']);
  const compareCol = findExactColumn(headers, [
    'Variant Compare At Price',
    'Compare At Price',
    'Compare Price',
    'MSRP',
  ]);

  if (!priceCol) {
    return {
      riskLevel: 'critical',
      headline: 'Missing "Variant Price" or "Price" Column in Uploaded CSV',
      summary: `Could not locate a price column among detected headers (${headers.join(', ')}).`,
      summaryMetrics: [
        { label: 'Variants Audited', value: '0', subtext: 'No price column', tone: 'warning' },
        { label: 'Critical Price Traps', value: '1', subtext: 'Schema error', tone: 'danger' },
        { label: 'Inverted Compare-At', value: '0', subtext: 'Not evaluated', tone: 'neutral' },
        { label: 'Extreme Discounts', value: '0', subtext: 'Not evaluated', tone: 'neutral' },
      ],
      issues: [
        {
          severity: 'critical',
          itemKey: 'MISSING-PRICE-COL',
          scope: 'CSV Schema',
          issue: 'Missing "Variant Price" (or "Price") header',
          impact: 'Cannot validate selling prices or discount margins without a Variant Price column.',
          fixApplied: 'Include a Variant Price column in your CSV export and re-run.',
        },
      ],
      tablePreview: {
        title: 'Bulk Price & Compare-At Audit Preview',
        headers: defaultHeaders,
        rows: [],
      },
      downloadableCsv: {
        filename: 'shopify-safe-corrected-prices.csv',
        buttonLabel: 'Download Safe Corrected CSV',
        content: stringifyCsv(defaultHeaders, [], { includeBom: false }),
        mimeType: 'text/csv;charset=utf-8;',
      },
      stockGuardHook,
    };
  }

  const extraInputCols = headers.filter(
    (h) =>
      ![
        'handle',
        'title',
        'variant_sku',
        'sku',
        'option1_value',
        normalizeHeader(priceCol),
        compareCol ? normalizeHeader(compareCol) : '',
      ].includes(normalizeHeader(h)),
  );
  const outHeaders = [
    'Handle',
    'Title',
    'Variant SKU',
    'Option1 Value',
    'Variant Price',
    'Variant Compare At Price',
    ...extraInputCols,
    'Calculated Discount %',
    'Audit Status',
    'Audit Action',
  ];

  const issues: DiagnosticIssue[] = [];
  const correctedRows: Record<string, string | number>[] = [];

  let variantsAudited = 0;
  let criticalTraps = 0;
  let invertedCount = 0;
  let extremeDiscountCount = 0;

  parsed.rows.forEach((row, idx) => {
    const handle = getExactCell(row, headers, ['Handle', 'Product Handle']);
    const title = getExactCell(row, headers, ['Title', 'Product Title']);
    const sku = getExactCell(row, headers, ['Variant SKU', 'SKU']);
    const opt1 = getExactCell(row, headers, ['Option1 Value']);
    const priceRaw = (row[priceCol] ?? '').trim();
    const compareRaw = compareCol ? (row[compareCol] ?? '').trim() : '';

    const itemKey = sku || [handle, opt1].filter(Boolean).join(' | ') || `Row-${idx + 2}`;

    const baseExtra: Record<string, string> = {};
    for (const col of extraInputCols) {
      baseExtra[col] = (row[col] ?? '').trim();
    }

    if (isImageOnlyRow(row, headers)) {
      correctedRows.push({
        Handle: handle,
        Title: title,
        'Variant SKU': sku,
        'Option1 Value': opt1,
        'Variant Price': '',
        'Variant Compare At Price': '',
        ...baseExtra,
        'Calculated Discount %': '—',
        'Audit Status': 'OK',
        'Audit Action': 'Auxiliary image row (skipped)',
      });
      return;
    }

    variantsAudited++;
    const priceRes = parseNumberSafe(priceRaw);
    const compareRes = compareRaw !== '' ? parseNumberSafe(compareRaw) : null;

    let outPrice = priceRaw;
    let outCompareAt = compareRaw;
    let discountStr = '—';
    let rowStatus: 'CRITICAL' | 'WARNING' | 'OK' = 'OK';
    const actions: string[] = [];

    // Malformed non-empty price
    if (priceRaw === '' || priceRes.isNaLike || priceRes.value === null) {
      criticalTraps++;
      rowStatus = 'CRITICAL';
      actions.push(`Missing/non-numeric Variant Price ("${priceRaw || 'blank'}")`);
      issues.push({
        severity: 'critical',
        itemKey,
        scope: 'Malformed Price',
        issue: `Variant Price is invalid or blank ("${priceRaw || 'empty'}")`,
        impact: 'Shopify rejects malformed prices or fails to publish variant checkout pricing.',
        fixApplied: 'Preserved cell and flagged CRITICAL for manual entry.',
      });
    } else {
      const price = priceRes.value;
      outPrice = price.toFixed(2);

      if (price < 0) {
        criticalTraps++;
        rowStatus = 'CRITICAL';
        actions.push(`Negative price (${formatCurrency(price)}) flagged`);
        issues.push({
          severity: 'critical',
          itemKey,
          scope: 'Negative Price',
          issue: `Negative Variant Price detected (${formatCurrency(price)})`,
          impact: 'Shopify rejects negative prices and corrupts accounting/tax calculations.',
          fixApplied: 'Flagged negative price in Safe Corrected CSV for correction.',
        });
      } else if (price === 0) {
        criticalTraps++;
        rowStatus = 'CRITICAL';
        actions.push('FLAGGED $0.00 Giveaway Trap (preserved for manual review)');
        issues.push({
          severity: 'critical',
          itemKey,
          scope: '$0.00 Giveaway Trap',
          issue: `Variant Price is $0.00${compareRes?.value ? ` (Compare At ${formatCurrency(compareRes.value)})` : ''}`,
          impact: 'Buyers can check out items for free ($0.00), draining inventory before you catch the error.',
          fixApplied: 'Preserved 0.00 and flagged as $0.00 Trap in Safe Corrected CSV.',
        });
      } else if (price < minSafePrice) {
        criticalTraps++;
        rowStatus = 'CRITICAL';
        actions.push(`FLAGGED below safe floor (${formatCurrency(price)} < ${formatCurrency(minSafePrice)})`);
        issues.push({
          severity: 'critical',
          itemKey,
          scope: 'Below Min Safe Price',
          issue: `Price ${formatCurrency(price)} is below minimum safe threshold (${formatCurrency(minSafePrice)})`,
          impact: 'Likely missing a digit or decimal shift ($0.49 instead of $49.00) causing severe loss per order.',
          fixApplied: 'Preserved and flagged price floor violation in Safe Corrected CSV.',
        });
      }
    }

    if (compareRaw !== '') {
      if (compareRes === null || compareRes.isNaLike || compareRes.value === null) {
        rowStatus = rowStatus === 'CRITICAL' ? 'CRITICAL' : 'WARNING';
        outCompareAt = '';
        actions.push(`Cleared non-numeric Compare At Price ("${compareRaw}")`);
        issues.push({
          severity: 'warning',
          itemKey,
          scope: 'Malformed Compare At',
          issue: `Non-numeric Compare At Price "${compareRaw}"`,
          impact: 'Shopify rejects non-numeric Compare At Price cells during CSV import.',
          fixApplied: 'Cleared invalid Compare At Price in Safe Corrected CSV.',
        });
      } else if (compareRes.value < 0) {
        criticalTraps++;
        rowStatus = 'CRITICAL';
        outCompareAt = '';
        actions.push(`Cleared negative Compare At Price (${formatCurrency(compareRes.value)})`);
        issues.push({
          severity: 'critical',
          itemKey,
          scope: 'Negative Compare At Price',
          issue: `Negative Compare At Price (${formatCurrency(compareRes.value)})`,
          impact: 'Invalid negative strikethrough price fails Shopify and Google Merchant Center validation.',
          fixApplied: 'Cleared negative Compare At Price to blank in Safe Corrected CSV.',
        });
      } else if (priceRes.value !== null && priceRes.value >= 0) {
        const price = priceRes.value;
        const compareAt = compareRes.value;

        if (price > compareAt) {
          invertedCount++;
          criticalTraps++;
          rowStatus = 'CRITICAL';
          outCompareAt = '';
          actions.push(
            `Cleared inverted Compare At (${formatCurrency(compareAt)} < Price ${formatCurrency(price)})`,
          );
          issues.push({
            severity: 'critical',
            itemKey,
            scope: 'Inverted Compare-At Pricing',
            issue: `Variant Price (${formatCurrency(price)}) > Compare At Price (${formatCurrency(compareAt)})`,
            impact: 'Breaks Shopify theme sale badges and triggers Google Shopping price mismatch disapprovals.',
            fixApplied: 'Cleared invalid Compare At Price to blank in Safe Corrected CSV.',
          });
        } else if (price === compareAt && compareAt > 0) {
          invertedCount++;
          if (rowStatus === 'OK') rowStatus = 'WARNING';
          outCompareAt = '';
          discountStr = '0.0%';
          actions.push(`Cleared redundant equal Compare At (${formatCurrency(compareAt)})`);
          issues.push({
            severity: 'warning',
            itemKey,
            scope: 'Equal Compare-At Price',
            issue: `Variant Price equals Compare At Price (${formatCurrency(price)})`,
            impact: 'Creates deceptive or broken "0% off" sale badges across storefronts and feeds.',
            fixApplied: 'Cleared redundant Compare At Price to blank in Safe Corrected CSV.',
          });
        } else if (compareAt > 0 && price < compareAt) {
          outCompareAt = compareAt.toFixed(2);
          const discPct = ((compareAt - price) / compareAt) * 100;
          discountStr = `${discPct.toFixed(1)}%`;

          if (discPct > maxDiscountPct && price > 0) {
            extremeDiscountCount++;
            if (rowStatus === 'OK') rowStatus = 'WARNING';
            actions.push(
              `Extreme discount ${discPct.toFixed(1)}% (> ${maxDiscountPct}% cap): ${formatCurrency(compareAt)} → ${formatCurrency(price)}`,
            );
            issues.push({
              severity: discPct >= 90 ? 'critical' : 'warning',
              itemKey,
              scope: 'Extreme Discount Typo',
              issue: `Discount is ${discPct.toFixed(1)}% off (${formatCurrency(compareAt)} → ${formatCurrency(price)}), exceeding ${maxDiscountPct}% max`,
              impact: 'High risk of a shifted decimal or transposed MSRP creating unsustainable margin loss.',
              fixApplied: 'Flagged extreme discount percentage in Safe Corrected CSV for sign-off.',
            });
          } else if (price === 0) {
            extremeDiscountCount++;
            discountStr = '100.0%';
          }
        }
      }
    }

    correctedRows.push({
      Handle: handle,
      Title: title,
      'Variant SKU': sku,
      'Option1 Value': opt1,
      'Variant Price': outPrice,
      'Variant Compare At Price': outCompareAt,
      ...baseExtra,
      'Calculated Discount %': discountStr,
      'Audit Status': rowStatus,
      'Audit Action': actions.length > 0 ? actions.join('; ') : 'Valid pricing',
    });
  });

  const riskLevel = computeRiskLevel(issues);
  const previewCols = [
    'Handle',
    'Variant SKU',
    'Variant Price',
    'Variant Compare At Price',
    'Calculated Discount %',
    'Audit Status',
    'Audit Action',
  ];

  const sortedPreviewRows = [
    ...correctedRows.filter((r) => r['Audit Status'] !== 'OK'),
    ...correctedRows.filter((r) => r['Audit Status'] === 'OK'),
  ];

  const tablePreview: TablePreview = {
    title: 'Bulk Price & Compare-At Audit Preview',
    headers: previewCols,
    rows: capPreviewRows(sortedPreviewRows).map((r) => previewCols.map((c) => r[c] ?? '')),
  };

  const summaryMetrics: SummaryMetric[] = [
    {
      label: 'Variants Audited',
      value: formatNumber(variantsAudited),
      subtext: `Min safe ${formatCurrency(minSafePrice)}`,
      tone: 'neutral',
    },
    {
      label: 'Critical Price Traps',
      value: formatNumber(criticalTraps),
      subtext: '$0 / negative / floor / inverted',
      tone: criticalTraps > 0 ? 'danger' : 'success',
    },
    {
      label: 'Invalid Compare-At',
      value: formatNumber(invertedCount),
      subtext: 'Auto-cleared in output CSV',
      tone: invertedCount > 0 ? 'warning' : 'success',
    },
    {
      label: 'Extreme Discounts',
      value: formatNumber(extremeDiscountCount),
      subtext: `Threshold > ${maxDiscountPct}% off`,
      tone: extremeDiscountCount > 0 ? 'warning' : 'success',
    },
  ];

  const headline =
    riskLevel === 'healthy'
      ? `All ${variantsAudited} Variant Prices Passed Margin & Compare-At Checks`
      : `Caught ${issues.length} Pricing Risk${issues.length === 1 ? '' : 's'} Across ${variantsAudited} Variant(s)`;

  const summary =
    riskLevel === 'healthy'
      ? `Audited ${variantsAudited} variant pricing rows. Zero $0.00 traps, negative values, inverted Compare At prices, or discounts over ${maxDiscountPct}% were detected.`
      : `Audited ${variantsAudited} variant rows. Flagged ${criticalTraps} critical pricing error(s), cleared ${invertedCount} invalid Compare At price(s) where Price >= Compare At, and caught ${extremeDiscountCount} extreme discount(s) over ${maxDiscountPct}%.`;

  return {
    riskLevel,
    headline,
    summary,
    summaryMetrics,
    issues,
    tablePreview,
    downloadableCsv: {
      filename: 'shopify-safe-corrected-prices.csv',
      buttonLabel: 'Download Safe Corrected CSV',
      content: stringifyCsv(outHeaders, correctedRows, { includeBom: false }),
      mimeType: 'text/csv;charset=utf-8;',
    },
    stockGuardHook,
  };
}

const tool9SamplePriceCsv = [
  'Handle,Title,Variant SKU,Option1 Value,Variant Price,Variant Compare At Price',
  'leather-chelsea-boot,Leather Chelsea Boot,BOOT-BRN-9,US 9,145.00,120.00',
  'cashmere-crewneck,Cashmere Crewneck Sweater,SWT-OAT-M,Medium,0.00,165.00',
  'silk-sleep-mask,Mulberry Silk Sleep Mask,MSK-SLK-OS,One Size,0.45,38.00',
  'canvas-tote-mini,Mini Canvas Tote,TOT-MIN-BLK,Black,-12.00,32.00',
  'titanium-travel-tumbler,Titanium Travel Tumbler,TMB-TIT-20,20oz,14.99,149.99',
  'cotton-polo-shirt,Pique Cotton Polo,PLO-NVY-L,Large,48.00,48.00',
  'linen-throw-blanket,Washed Linen Throw Blanket,THW-SAG-OS,One Size,68.00,95.00',
  'brass-desk-lamp,Solid Brass Desk Lamp,LMP-BRS-OS,One Size,125.00,',
].join('\n');

const bulkPriceValidatorTool: ToolDefinition = {
  slug: 'shopify-bulk-price-compare-at-validator',
  category: 'csv-rescue',
  shortName: 'Price & Compare-At Validator',
  title: 'Shopify Bulk Price & Compare-At Validator — Block $0 Traps & Inverted Sales',
  seoTitle: 'Free Shopify Bulk Price & Compare-At CSV Validator | StockGuard',
  metaDescription:
    'Validate Variant Price vs Variant Compare At Price in your Shopify CSV before importing. Catch $0.00 giveaway errors, negative prices, inverted Compare-At prices, and >80% discount typos.',
  h1: 'Shopify Bulk Price & Compare-At CSV Validator',
  subtitle:
    'Audit thousands of Shopify prices in milliseconds before hitting Import. Automatically clear broken Price >= Compare At cells and trap accidental $0.00 or 90%-off decimal typos.',
  badge: 'Pricing & Margin Guard',
  inputs: [
    {
      id: 'priceCsv',
      label: 'Shopify Product / Price CSV',
      type: 'csv',
      placeholder: 'Paste your Shopify CSV containing Variant Price and Variant Compare At Price columns...',
      helperText: 'Supports $, commas, and standard Shopify Product CSV headers.',
      rows: 8,
    },
    {
      id: 'minSafePrice',
      label: 'Minimum Safe Price ($)',
      type: 'number',
      defaultValue: 1,
      helperText: 'Flag any selling price strictly below this floor (plus all $0.00 and negative prices).',
    },
    {
      id: 'maxDiscountPct',
      label: 'Max Allowed Discount (%)',
      type: 'number',
      defaultValue: 80,
      helperText: 'Flag Compare-At markdowns exceeding this percentage off as likely decimal-shift typos.',
    },
  ],
  sampleButtonLabel: 'Load Sample Faulty Pricing CSV',
  sampleData: {
    priceCsv: tool9SamplePriceCsv,
    minSafePrice: 1,
    maxDiscountPct: 80,
  },
  run: runBulkPriceValidator,
  seo: {
    painPointHeadline: 'How One Missing Decimal or Inverted Compare-At Column Can Wipe Out a Month of Profit',
    painPointParagraphs: [
      'Bulk price updates in Excel are notorious for two silent disasters. First, clearing a formula or pasting blank supplier rows can turn Variant Price into $0.00 or $0.49 instead of $49.00—allowing bargain hunters and automated bots to wipe out your warehouse at $0.00 within minutes of import.',
      'Second, merchants frequently swap Variant Price and Variant Compare At Price during seasonal sales—or raise Variant Price without clearing an outdated Variant Compare At Price. When Price >= Compare At Price, Shopify themes display broken sale badges, conversion rates drop, and Google Merchant Center suspends product feeds for misleading pricing.',
      'This validator inspects every variant row locally, flags $0.00 giveaways, sub-floor prices, negative numbers, and extreme discount percentages, and generates a Safe Corrected CSV that strips invalid Compare At cells while preserving and flagging $0.00 traps so nothing dangerous slips into production.',
    ],
    howToSteps: [
      {
        title: 'Paste Your Shopify Pricing CSV',
        description:
          'Export your products from Shopify Admin and paste the CSV (with Variant Price and Variant Compare At Price) after making your edits.',
      },
      {
        title: 'Set Your Minimum Price & Max Discount Cap',
        description:
          'Define your lowest legitimate item price (default $1.00) and maximum expected markdown (default 80% off).',
      },
      {
        title: 'Review Critical Traps & Warnings',
        description:
          'Spot $0.00 cells, inverted Price > Compare At pairs, negative figures, and decimal-shift discounts immediately.',
      },
      {
        title: 'Download the Safe Corrected CSV',
        description:
          'Export the cleaned CSV—invalid Compare At cells are cleared automatically, and $0.00 traps are clearly flagged for manual correction.',
      },
    ],
    technicalNotes: [
      'Strictly distinguishes Variant Price from Variant Compare At Price by exact normalized header lookup so missing price columns never misread Compare At Price.',
      'Automatically clears Variant Compare At Price to blank whenever Variant Price >= Variant Compare At Price or when Compare At is negative.',
      'Preserves $0.00 and sub-minimum prices in the exported sheet while marking Audit Status = CRITICAL so you explicitly verify or fix the price instead of importing a guess.',
      'Skips pure auxiliary image gallery rows while validating all SKU and variant pricing lines.',
    ],
    faqs: [
      {
        question: 'Why does the Safe Corrected CSV preserve $0.00 prices instead of deleting them?',
        answer:
          'Guessing a price automatically could set the wrong selling price on your store. Preserving and flagging $0.00 rows ensures you fill in the real price before importing.',
      },
      {
        question: 'What happens in Shopify when Variant Price is higher than Variant Compare At Price?',
        answer:
          'Shopify ignores the sale badge or displays a confusing crossed-out price lower than the current price, and channels like Google Shopping or Meta Catalog reject the listing.',
      },
      {
        question: 'Why should equal Price and Compare At Price also be cleared?',
        answer:
          'Setting Compare At Price equal to Variant Price represents a 0% discount. Clearing it keeps your catalog clean and avoids unnecessary sale UI states.',
      },
      {
        question: 'Does this work with multi-currency symbols like $1,249.00?',
        answer:
          'Yes. Currency prefixes and thousands separators are parsed cleanly so $1,249.00 is never misinterpreted as $1.24.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums',
      'r/PPC (Google Shopping feed troubleshooting)',
      'r/ecommerce',
    ],
    searchTriggers: [
      'shopify csv price greater than compare at price',
      'accidentally uploaded $0 prices shopify csv',
      'bulk check compare at price shopify csv',
      'shopify sale badge not showing compare at price',
    ],
    threadArchetype:
      'Merchant running a flash sale or seasonal repricing asking how to verify Compare At prices and ensure no $0.00 typos slipped into their Shopify CSV.',
    replyTemplate:
      'Two quick things to sanity-check before uploading a pricing CSV: (1) any row where Variant Price >= Variant Compare At Price should have Compare At cleared so themes/Google Shopping don’t break, and (2) scan for $0.00 or >80%-off decimal typos. This free browser-only validator checks both in one click: https://tomphere.github.io/shopify-inventory-tools/tools/shopify-bulk-price-compare-at-validator/ and exports a sheet with invalid Compare-At values cleared and $0 traps flagged. If you also sync supplier feeds, StockGuard has a free $0 Sandbox that previews deltas and blocks >20% wipeouts before they touch your store.',
  },
};

/* -------------------------------------------------------------------------- */
/* Tool 10: Shopify Unmapped Supplier SKU Matcher                             */
/* -------------------------------------------------------------------------- */

interface StoreSkuEntry {
  index: number;
  rawSku: string;
  normSku: string;
  handle: string;
  title: string;
  option1: string;
  qty: string;
}

interface SupplierSkuEntry {
  index: number;
  rawSku: string;
  normSku: string;
  productName: string;
  qty: string;
  cost: string;
}

function runSupplierSkuMatcher(values: Record<string, string | number>): ToolRunResult {
  const storeCsv = asString(values.storeCsv);
  const supplierCsv = asString(values.supplierCsv);

  const onboardingHeaders = [
    'Match Classification',
    'Severity',
    'Shopify SKU',
    'Supplier SKU',
    'Normalized Key',
    'Shopify Title / Handle',
    'Supplier Product Name',
    'Store Qty',
    'Supplier Qty',
    'Supplier Cost',
    'Recommended Action',
  ];

  const stockGuardHook: ToolRunResult['stockGuardHook'] = {
    riskBadge: 'SKU Alias & Feed Safety',
    headline: 'Stop Dropship & 3PL Feeds From Silently Dropping Misformatted SKUs',
    body: 'Formatting drift like SKU-001 vs SKU001 breaks automated warehouse syncs every day. StockGuard previews unmapped SKUs in the $0 Sandbox Plan Forever and blocks supplier wipeouts with its 20% Zero-Out Circuit Breaker.',
    featureHighlight:
      '$0 Sandbox Plan Forever · 20% Zero-Out Circuit Breaker · 1-Click Rollback · Starter $19 / Growth $39 / Pro $79/mo',
  };

  if (!storeCsv.trim() || !supplierCsv.trim()) {
    const missingDesc =
      !storeCsv.trim() && !supplierCsv.trim()
        ? 'Both Shopify Store CSV and Supplier Feed CSV are empty.'
        : !storeCsv.trim()
          ? 'Shopify Store CSV is empty.'
          : 'Supplier Feed CSV is empty.';

    return makeEmptyCsvResult({
      headline: 'Paste Both Your Shopify Store CSV & Supplier Feed CSV to Reconcile SKUs',
      summary: `${missingDesc} Provide both files to detect Exact Matches, Formatting Mismatches (e.g., SKU-001 vs SKU001), Unmapped New Supplier SKUs, and Orphaned Store SKUs.`,
      metricLabels: ['Exact Matches', 'Formatting Mismatches', 'Unmapped Supplier SKUs', 'Orphaned Store SKUs'],
      itemKey: 'SKU-MATCH-EMPTY',
      issueText: missingDesc,
      impactText: 'Cannot match or classify store vs. supplier SKUs without both CSV inputs.',
      fixText: 'Paste both CSVs or load the sample store & supplier mismatch feeds.',
      filename: 'shopify-unmapped-mismatched-sku-onboarding.csv',
      buttonLabel: 'Download SKU Onboarding CSV',
      csvHeaders: onboardingHeaders,
      tableTitle: 'Supplier vs. Shopify SKU Reconciliation Preview',
      stockGuardHook,
    });
  }

  const parsedStore = parseCsv(storeCsv);
  const parsedSupplier = parseCsv(supplierCsv);

  if (parsedStore.rows.length === 0 || parsedSupplier.rows.length === 0) {
    return makeEmptyCsvResult({
      headline: 'One or Both CSVs Contain Headers Only (0 Data Rows)',
      summary: `Store rows: ${parsedStore.rows.length}, Supplier rows: ${parsedSupplier.rows.length}. Both CSVs must contain at least one SKU row.`,
      metricLabels: ['Exact Matches', 'Formatting Mismatches', 'Unmapped Supplier SKUs', 'Orphaned Store SKUs'],
      itemKey: 'SKU-MATCH-NO-ROWS',
      issueText: 'One or both CSVs have zero data rows.',
      impactText: 'SKU reconciliation requires data rows in both Shopify and supplier feeds.',
      fixText: 'Verify both CSV exports contain product rows and run again.',
      filename: 'shopify-unmapped-mismatched-sku-onboarding.csv',
      buttonLabel: 'Download SKU Onboarding CSV',
      csvHeaders: onboardingHeaders,
      tableTitle: 'Supplier vs. Shopify SKU Reconciliation Preview',
      stockGuardHook,
    });
  }

  const storeHeaders = parsedStore.headers;
  const supplierHeaders = parsedSupplier.headers;

  const storeEntries: StoreSkuEntry[] = [];
  const storeMissingSkuRows: number[] = [];

  parsedStore.rows.forEach((row, idx) => {
    if (isImageOnlyRow(row, storeHeaders)) return;
    const rawSku = getFlexibleCell(
      row,
      storeHeaders,
      ['Variant SKU', 'SKU', 'Shopify SKU'],
      ['sku'],
    );
    const handle = getExactCell(row, storeHeaders, ['Handle', 'Product Handle']);
    const title = getExactCell(row, storeHeaders, ['Title', 'Product Title']);
    const option1 = getExactCell(row, storeHeaders, ['Option1 Value']);
    const qty = getExactCell(row, storeHeaders, [
      'Variant Inventory Qty',
      'On hand',
      'Available',
      'Qty',
    ]);

    if (!rawSku) {
      storeMissingSkuRows.push(idx + 2);
      return;
    }

    storeEntries.push({
      index: storeEntries.length,
      rawSku: rawSku.trim(),
      normSku: normalizeSkuKey(rawSku),
      handle,
      title,
      option1,
      qty,
    });
  });

  const supplierEntries: SupplierSkuEntry[] = [];
  const supplierMissingSkuRows: number[] = [];

  parsedSupplier.rows.forEach((row, idx) => {
    const rawSku = getFlexibleCell(
      row,
      supplierHeaders,
      ['Supplier SKU', 'Vendor SKU', 'Variant SKU', 'SKU', 'Item SKU', 'Part Number', 'Part #'],
      ['sku', 'part_number', 'item_code'],
    );
    const productName = getFlexibleCell(
      row,
      supplierHeaders,
      ['Product Name', 'Title', 'Item Name', 'Description'],
      ['name', 'title', 'description'],
    );
    const qty = getFlexibleCell(
      row,
      supplierHeaders,
      ['Qty', 'Quantity', 'Available', 'Stock', 'On Hand', 'Inventory'],
      ['qty', 'quantity', 'stock', 'available'],
    );
    const cost = getFlexibleCell(
      row,
      supplierHeaders,
      ['Cost', 'Unit Cost', 'Wholesale Price', 'Price'],
      ['cost', 'price'],
    );

    if (!rawSku) {
      supplierMissingSkuRows.push(idx + 2);
      return;
    }

    supplierEntries.push({
      index: supplierEntries.length,
      rawSku: rawSku.trim(),
      normSku: normalizeSkuKey(rawSku),
      productName,
      qty,
      cost,
    });
  });

  const storeByExact = new Map<string, StoreSkuEntry[]>();
  const storeByNorm = new Map<string, StoreSkuEntry[]>();

  for (const s of storeEntries) {
    const exactList = storeByExact.get(s.rawSku) ?? [];
    exactList.push(s);
    storeByExact.set(s.rawSku, exactList);

    if (s.normSku) {
      const normList = storeByNorm.get(s.normSku) ?? [];
      normList.push(s);
      storeByNorm.set(s.normSku, normList);
    }
  }

  const matchedStoreIndices = new Set<number>();
  const issues: DiagnosticIssue[] = [];
  const auditRows: { rank: number; row: Record<string, string | number> }[] = [];

  if (storeMissingSkuRows.length > 0) {
    issues.push({
      severity: 'warning',
      itemKey: `Store Rows (${storeMissingSkuRows.length})`,
      scope: 'Missing Store SKU',
      issue: `${storeMissingSkuRows.length} Shopify variant row(s) have blank Variant SKU (rows: ${storeMissingSkuRows.slice(0, 5).join(', ')})`,
      impact: 'Variants without a SKU cannot match any supplier or 3PL inventory feed.',
      fixApplied: 'Assign canonical SKUs in Shopify Admin so inventory sync can track them.',
    });
  }

  if (supplierMissingSkuRows.length > 0) {
    issues.push({
      severity: 'warning',
      itemKey: `Supplier Rows (${supplierMissingSkuRows.length})`,
      scope: 'Missing Supplier SKU',
      issue: `${supplierMissingSkuRows.length} supplier feed row(s) have blank SKU`,
      impact: 'Rows lacking a supplier SKU cannot be mapped or onboarded automatically.',
      fixApplied: 'Request valid SKUs from supplier before onboarding.',
    });
  }

  let exactMatches = 0;
  let formattingMismatches = 0;
  let unmappedSupplierCount = 0;
  let orphanedStoreCount = 0;

  for (const sup of supplierEntries) {
    const exactList = storeByExact.get(sup.rawSku);
    if (exactList && exactList.length > 0) {
      exactMatches++;
      for (const st of exactList) matchedStoreIndices.add(st.index);
      const primary = exactList[0];
      const titleLabel = [primary.title || primary.handle, primary.option1].filter(Boolean).join(' — ');
      auditRows.push({
        rank: 4,
        row: {
          'Match Classification': 'Exact Match',
          Severity: 'OK',
          'Shopify SKU': primary.rawSku,
          'Supplier SKU': sup.rawSku,
          'Normalized Key': sup.normSku,
          'Shopify Title / Handle': titleLabel || '—',
          'Supplier Product Name': sup.productName || '—',
          'Store Qty': primary.qty || '—',
          'Supplier Qty': sup.qty || '—',
          'Supplier Cost': sup.cost || '—',
          'Recommended Action': 'Exact SKU match — ready for automated inventory sync.',
        },
      });
      continue;
    }

    const normList = sup.normSku ? storeByNorm.get(sup.normSku) : undefined;
    if (normList && normList.length > 0) {
      formattingMismatches++;
      for (const st of normList) matchedStoreIndices.add(st.index);
      const primary = normList[0];
      const storeSkusStr = Array.from(new Set(normList.map((n) => n.rawSku))).join(', ');
      const titleLabel = [primary.title || primary.handle, primary.option1].filter(Boolean).join(' — ');
      const isAmbiguous = normList.length > 1;

      issues.push({
        severity: 'critical',
        itemKey: `${sup.rawSku} ↔ ${storeSkusStr}`,
        scope: 'Formatting Mismatch',
        issue: isAmbiguous
          ? `Supplier SKU "${sup.rawSku}" fuzzy-matches MULTIPLE Shopify SKUs (${storeSkusStr}) via normalized key "${sup.normSku}"`
          : `Formatting mismatch: Supplier "${sup.rawSku}" vs Shopify "${primary.rawSku}" (both normalize to "${sup.normSku}")`,
        impact:
          'Exact-match sync tools and 3PL connectors silently fail to update stock for this variant, risking overselling or stale zero stock.',
        fixApplied: `Standardize Shopify SKU to "${sup.rawSku}" (or configure SKU alias) in Onboarding CSV.`,
      });

      auditRows.push({
        rank: 1,
        row: {
          'Match Classification': 'Formatting Mismatch',
          Severity: 'CRITICAL',
          'Shopify SKU': storeSkusStr,
          'Supplier SKU': sup.rawSku,
          'Normalized Key': sup.normSku,
          'Shopify Title / Handle': titleLabel || '—',
          'Supplier Product Name': sup.productName || '—',
          'Store Qty': primary.qty || '—',
          'Supplier Qty': sup.qty || '—',
          'Supplier Cost': sup.cost || '—',
          'Recommended Action': `Align Shopify Variant SKU "${storeSkusStr}" to match supplier "${sup.rawSku}" (punctuation/case/leading-zero drift).`,
        },
      });
      continue;
    }

    // Unmapped new supplier SKU
    unmappedSupplierCount++;
    issues.push({
      severity: 'warning',
      itemKey: sup.rawSku,
      scope: 'Unmapped New Supplier SKU',
      issue: `Supplier SKU "${sup.rawSku}" (${sup.productName || 'unnamed'}) has no matching SKU in Shopify`,
      impact: 'Incoming supplier stock is ignored until this item is onboarded as a new Shopify product or mapped to an existing variant.',
      fixApplied: 'Added to Unmapped Onboarding CSV for catalog creation or alias mapping.',
    });

    auditRows.push({
      rank: 2,
      row: {
        'Match Classification': 'Unmapped New Supplier SKU',
        Severity: 'WARNING',
        'Shopify SKU': '(missing in store)',
        'Supplier SKU': sup.rawSku,
        'Normalized Key': sup.normSku,
        'Shopify Title / Handle': '—',
        'Supplier Product Name': sup.productName || '—',
        'Store Qty': '—',
        'Supplier Qty': sup.qty || '—',
        'Supplier Cost': sup.cost || '—',
        'Recommended Action': 'Create new Shopify product/variant or map to existing internal SKU.',
      },
    });
  }

  // Check Orphaned Store SKUs missing from supplier feed
  for (const st of storeEntries) {
    if (matchedStoreIndices.has(st.index)) continue;
    orphanedStoreCount++;
    const titleLabel = [st.title || st.handle, st.option1].filter(Boolean).join(' — ');
    issues.push({
      severity: 'warning',
      itemKey: st.rawSku,
      scope: 'Orphaned Store SKU',
      issue: `Shopify SKU "${st.rawSku}" (${titleLabel || 'untitled'}) is missing from supplier feed`,
      impact:
        'If this is a dropshipped/3PL SKU, Shopify will keep selling stale store inventory even though the supplier stopped reporting stock.',
      fixApplied: 'Flagged as Orphaned Store SKU in Onboarding CSV to confirm discontinuation or archive.',
    });

    auditRows.push({
      rank: 3,
      row: {
        'Match Classification': 'Orphaned Store SKU',
        Severity: 'WARNING',
        'Shopify SKU': st.rawSku,
        'Supplier SKU': '(missing in feed)',
        'Normalized Key': st.normSku,
        'Shopify Title / Handle': titleLabel || '—',
        'Supplier Product Name': '—',
        'Store Qty': st.qty || '—',
        'Supplier Qty': '—',
        'Supplier Cost': '—',
        'Recommended Action': 'Verify if discontinued/out-of-stock by supplier; archive or zero safety stock.',
      },
    });
  }

  auditRows.sort((a, b) => a.rank - b.rank);
  const finalRows = auditRows.map((a) => a.row);
  const riskLevel = computeRiskLevel(issues);

  const previewRows =
    riskLevel === 'healthy' ? finalRows : finalRows.filter((r) => r['Match Classification'] !== 'Exact Match');

  const previewCols = [
    'Match Classification',
    'Shopify SKU',
    'Supplier SKU',
    'Normalized Key',
    'Store Qty',
    'Supplier Qty',
    'Recommended Action',
  ];

  const tablePreview: TablePreview = {
    title: 'Supplier vs. Shopify SKU Reconciliation Preview',
    headers: previewCols,
    rows: capPreviewRows(previewRows).map((r) => previewCols.map((c) => r[c] ?? '')),
  };

  const summaryMetrics: SummaryMetric[] = [
    {
      label: 'Exact Matches',
      value: formatNumber(exactMatches),
      subtext: 'Ready for direct sync',
      tone: exactMatches > 0 ? 'success' : 'neutral',
    },
    {
      label: 'Formatting Mismatches',
      value: formatNumber(formattingMismatches),
      subtext: 'Hyphen / case / leading-zero drift',
      tone: formattingMismatches > 0 ? 'danger' : 'success',
    },
    {
      label: 'Unmapped Supplier SKUs',
      value: formatNumber(unmappedSupplierCount),
      subtext: 'New items not in Shopify',
      tone: unmappedSupplierCount > 0 ? 'warning' : 'success',
    },
    {
      label: 'Orphaned Store SKUs',
      value: formatNumber(orphanedStoreCount),
      subtext: 'Missing from supplier feed',
      tone: orphanedStoreCount > 0 ? 'warning' : 'success',
    },
  ];

  const headline =
    riskLevel === 'healthy'
      ? `100% Exact SKU Match — All ${exactMatches} Store & Supplier SKUs Aligned`
      : `Found ${formattingMismatches} Formatting Mismatch(es), ${unmappedSupplierCount} Unmapped Supplier & ${orphanedStoreCount} Orphaned Store SKUs`;

  const summary =
    riskLevel === 'healthy'
      ? `Reconciled ${storeEntries.length} Shopify SKUs against ${supplierEntries.length} supplier SKUs with zero formatting drift, unmapped rows, or orphaned variants.`
      : `Reconciled ${storeEntries.length} Shopify SKUs against ${supplierEntries.length} supplier SKUs: ${exactMatches} exact match(es), ${formattingMismatches} formatting mismatch(es) (punctuation, case, or leading-zero drift), ${unmappedSupplierCount} unmapped supplier SKU(s), and ${orphanedStoreCount} orphaned store SKU(s).`;

  return {
    riskLevel,
    headline,
    summary,
    summaryMetrics,
    issues,
    tablePreview,
    downloadableCsv: {
      filename: 'shopify-unmapped-mismatched-sku-onboarding.csv',
      buttonLabel: 'Download Onboarding & Reconciliation CSV',
      content: stringifyCsv(onboardingHeaders, finalRows, { includeBom: false }),
      mimeType: 'text/csv;charset=utf-8;',
    },
    stockGuardHook,
  };
}

const tool10SampleStoreCsv = [
  'Handle,Title,Option1 Value,Variant SKU,Variant Inventory Qty',
  'essential-tee-white,Essential Crew Tee,Small,TEE-WHT-S,48',
  'heritage-cap-black,Heritage Twill Cap,One Size,CAP-BLK-OS,92',
  'merino-beanie-gray,Merino Rib Beanie,One Size,SKU001,34',
  'stainless-bottle-32,Insulated Steel Bottle,32oz,88421,17',
  'heavyweight-hoodie,Fleece Pullover Hoodie,Large,hd_nvy_l,29',
  'cashmere-scarf-red,Cashmere Winter Scarf,One Size,SCARF-RED-OS,11',
  'thermal-gloves-gray,Thermal Knit Gloves,Large,GLOVE-GRY-L,6',
].join('\n');

const tool10SampleSupplierCsv = [
  'Supplier SKU,Product Name,Qty,Cost',
  'TEE-WHT-S,Essential Crew Tee - White Small,120,7.50',
  'CAP-BLK-OS,Heritage Twill Cap Black,210,5.20',
  'SKU-001,Merino Rib Beanie - Heather Gray,85,9.00',
  '0088421,Insulated Steel Bottle 32oz,0,11.40',
  'HD-NVY-L,Fleece Pullover Hoodie Navy Large,64,18.25',
  'JKT-OLV-M,Field Waxed Jacket Olive Medium,40,42.00',
  'BELT-BRN-34,Full-Grain Leather Belt 34,55,14.80',
].join('\n');

const supplierSkuMatcherTool: ToolDefinition = {
  slug: 'shopify-unmapped-supplier-sku-matcher',
  category: 'csv-rescue',
  shortName: 'Supplier SKU Matcher',
  title: 'Shopify Unmapped & Mismatched Supplier SKU Matcher — Catch SKU-001 vs SKU001',
  seoTitle: 'Free Shopify Supplier SKU Matcher & Fuzzy Onboarding Tool | StockGuard',
  metaDescription:
    'Match Shopify Store SKUs against supplier or 3PL feeds. Detect formatting mismatches (SKU-001 vs SKU001, stripped leading zeros), unmapped supplier items, and orphaned store SKUs.',
  h1: 'Shopify Unmapped & Mismatched Supplier SKU Matcher',
  subtitle:
    'Reconcile your Shopify export against any 3PL or vendor CSV. Catch hidden hyphen, underscore, casing, and Excel-stripped leading-zero mismatches before inventory syncs silently fail.',
  badge: 'SKU Reconciliation',
  inputs: [
    {
      id: 'storeCsv',
      label: 'Shopify Store Product / Inventory CSV',
      type: 'csv',
      placeholder: 'Paste your Shopify CSV containing Variant SKU or SKU...',
      helperText: 'Supports Variant SKU or SKU along with Handle, Title, and inventory counts.',
      rows: 7,
    },
    {
      id: 'supplierCsv',
      label: 'Supplier / 3PL Inventory Feed CSV',
      type: 'csv',
      placeholder: 'Paste your vendor/3PL CSV (SKU, Supplier SKU, Part Number, Qty, Cost)...',
      helperText: 'Auto-normalizes uppercase, spaces, hyphens, underscores, and leading zeros.',
      rows: 7,
    },
  ],
  sampleButtonLabel: 'Load Sample Store & Supplier Mismatch CSVs',
  sampleData: {
    storeCsv: tool10SampleStoreCsv,
    supplierCsv: tool10SampleSupplierCsv,
  },
  run: runSupplierSkuMatcher,
  seo: {
    painPointHeadline: 'Why "SKU-001" vs "SKU001" Quietly Breaks 3PL Inventory Syncs Every Day',
    painPointParagraphs: [
      'Most Shopify inventory connectors, CSV VLOOKUP workflows, and ERP bridges require an exact character-for-character SKU match. Yet in real operations, suppliers send "SKU-001" while Shopify holds "SKU001", Excel strips leading zeros from "0088421" into "88421" on save, or a warehouse uses underscores ("hd_nvy_l") where Shopify uses hyphens ("HD-NVY-L").',
      'The most dangerous part isn’t an error message—it’s silence. When an automated stock feed updates 0 units on "0088421" because your Shopify store expects "88421", the zero-stock update is silently skipped. Your store keeps displaying 17 units available and taking paid orders for an item your supplier completely ran out of weeks ago.',
      'This reconciliation engine performs both strict Exact Matching and deterministic Normalized Fuzzy Matching (uppercasing and stripping spaces, hyphens, underscores, and leading zeros) to split every catalog line into Exact Matches, Formatting Mismatches, Unmapped New Supplier SKUs, and Orphaned Store SKUs—then builds a prioritized Onboarding & Fix CSV.',
    ],
    howToSteps: [
      {
        title: 'Paste Your Shopify Store CSV',
        description:
          'Export your Products or Inventory CSV from Shopify Admin and paste it into the Shopify Store CSV input.',
      },
      {
        title: 'Paste Your Supplier or 3PL Feed CSV',
        description:
          'Drop your vendor stock sheet or 3PL warehouse CSV (supporting SKU, Supplier SKU, Vendor SKU, or Part Number columns).',
      },
      {
        title: 'Audit Formatting Mismatches & Orphans',
        description:
          'Review critical SKU-001 vs SKU001 or leading-zero mismatches first, then inspect new unmapped supplier items and orphaned store SKUs.',
      },
      {
        title: 'Download the Onboarding & Reconciliation CSV',
        description:
          'Export the sorted action sheet to standardize mismatched Shopify SKUs, onboard missing products, or freeze orphaned listings.',
      },
    ],
    technicalNotes: [
      'Fuzzy normalization uppercases the SKU, removes spaces, hyphens (-), and underscores (_), and strips leading zeros while preserving internal digits.',
      'Distinguishes strict Exact Matches (trimmed raw equality) from Formatting Mismatches (different raw formatting that normalizes to the same canonical key).',
      'Flags multi-SKU normalized collisions as critical ambiguities so you never map one supplier SKU onto two different store variants accidentally.',
      'Ignores auxiliary Shopify gallery image rows with blank SKUs so product images are never reported as missing-SKU errors.',
    ],
    faqs: [
      {
        question: 'Why did Excel turning "0088421" into "88421" break my Shopify sync?',
        answer:
          'Opening a CSV directly in Excel strips leading zeros from numeric SKUs unless formatted as Text. Inventory tools comparing string equality fail to match "88421" with "0088421" unless normalized.',
      },
      {
        question: 'What is an Orphaned Store SKU and why is it risky?',
        answer:
          'An Orphaned Store SKU exists in Shopify but is absent from your supplier’s latest stock sheet. If the supplier dropped a discontinued SKU instead of sending qty 0, Shopify can oversell stale stock.',
      },
      {
        question: 'Can this detect case differences like "hd_nvy_l" vs "HD-NVY-L"?',
        answer:
          'Yes. Any difference in letter casing, spaces, hyphens, underscores, or leading zeros is surfaced as a Formatting Mismatch with both raw SKUs side by side.',
      },
      {
        question: 'Does this upload my supplier costs or catalog to a server?',
        answer:
          'No. All CSV parsing and SKU matching happen deterministically inside your browser tab with zero network transmission.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums',
      'r/dropship',
      '3PL & Inventory Operations Communities',
    ],
    searchTriggers: [
      'supplier sku doesnt match shopify sku hyphens',
      'excel removed leading zeros shopify sku csv',
      'find unmapped supplier skus shopify csv',
      'reconcile 3pl inventory feed with shopify skus',
    ],
    threadArchetype:
      'Merchant struggling to reconcile a wholesaler/3PL CSV against Shopify because of hyphens, casing, stripped leading zeros, or dropped SKUs.',
    replyTemplate:
      'Before running a VLOOKUP or upload, normalize both sides (uppercase + strip hyphens/underscores/spaces + leading zeros) so formatting drift like SKU-001 vs SKU001 or Excel-stripped zeros (0088421 vs 88421) doesn’t silently drop updates—and also check for orphaned store SKUs missing from the feed. You can run both CSVs through this free browser-only matcher: https://tomphere.github.io/shopify-inventory-tools/tools/shopify-unmapped-supplier-sku-matcher/ to get an instant onboarding & mismatch CSV. If you want automated protection against dropped supplier feeds and zero-out wipeouts, StockGuard has a $0 Sandbox Plan Forever to test syncs safely.',
  },
};

/* -------------------------------------------------------------------------- */
/* Exported Tool Registry Slice                                               */
/* -------------------------------------------------------------------------- */

export const csvRescueToolsB: ToolDefinition[] = [
  productCsvDiffTool,
  matrixifyMapperTool,
  variantOptionCheckerTool,
  bulkPriceValidatorTool,
  supplierSkuMatcherTool,
];
