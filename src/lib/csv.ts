export type CsvDelimiter = ',' | ';' | '\t' | '|';

export interface ParsedCsv {
  headers: string[];
  rows: Record<string, string>[];
  rawRows: string[][];
  delimiter: CsvDelimiter;
  hadBom: boolean;
}

export interface MojibakeRepairResult {
  repaired: string;
  replacements: number;
  patterns: string[];
  hasReplacementChar: boolean;
}

export interface SafeNumberResult {
  value: number | null;
  isNaLike: boolean;
  rawTrimmed: string;
  isNegative: boolean;
}

const MOJIBAKE_MAP: [string, string][] = [
  ['Ã©', 'é'],
  ['Ã¨', 'è'],
  ['Ãª', 'ê'],
  ['Ã«', 'ë'],
  ['Ã¡', 'á'],
  ['Ã ', 'à'],
  ['Ã¢', 'â'],
  ['Ã¤', 'ä'],
  ['Ã£', 'ã'],
  ['Ã³', 'ó'],
  ['Ã²', 'ò'],
  ['Ã´', 'ô'],
  ['Ã¶', 'ö'],
  ['Ãº', 'ú'],
  ['Ã¹', 'ù'],
  ['Ã»', 'û'],
  ['Ã¼', 'ü'],
  ['Ã±', 'ñ'],
  ['Ã§', 'ç'],
  ['Ã‰', 'É'],
  ['Ã–', 'Ö'],
  ['Ãœ', 'Ü'],
  ['ÃŸ', 'ß'],
  ['â€™', '’'],
  ['â€˜', '‘'],
  ['â€œ', '“'],
  ['â€\u009d', '”'],
  ['â€\x9d', '”'],
  ['â€”', '—'],
  ['â€“', '–'],
  ['â€¦', '…'],
  ['â€¢', '•'],
  ['Â£', '£'],
  ['â‚¬', '€'],
  ['Â©', '©'],
  ['Â®', '®'],
  ['â„¢', '™'],
  ['Â°', '°'],
  ['Â½', '½'],
  ['Â¼', '¼'],
  ['Â ', ' '],
  ['Â', ''],
];

const NA_LIKE_TOKENS = new Set([
  '',
  'na',
  'n/a',
  '#n/a',
  '#na',
  'n.a.',
  'null',
  'nil',
  'none',
  'nan',
  'undefined',
  '-',
  '--',
  '---',
  'tbd',
  'oos',
  'out of stock',
  'call',
  'backorder',
  'discontinued',
  'not stocked',
  'untracked',
]);

export function stripBom(raw: string): { text: string; hadBom: boolean } {
  if (!raw) return { text: '', hadBom: false };
  if (raw.charCodeAt(0) === 0xfeff) {
    return { text: raw.slice(1), hadBom: true };
  }
  if (raw.startsWith('ï»¿')) {
    return { text: raw.slice(3), hadBom: true };
  }
  return { text: raw, hadBom: false };
}

export function repairMojibake(raw: string): MojibakeRepairResult {
  if (!raw) {
    return { repaired: '', replacements: 0, patterns: [], hasReplacementChar: false };
  }
  let text = raw;
  let replacements = 0;
  const patterns: string[] = [];

  for (const [bad, good] of MOJIBAKE_MAP) {
    if (text.includes(bad)) {
      const parts = text.split(bad);
      const count = parts.length - 1;
      if (count > 0) {
        replacements += count;
        patterns.push(`${bad} → ${good || '(removed)'} (${count}x)`);
        text = parts.join(good);
      }
    }
  }

  const hasReplacementChar = text.includes('\uFFFD');
  return { repaired: text, replacements, patterns, hasReplacementChar };
}

export function detectDelimiter(raw: string): CsvDelimiter {
  const { text } = stripBom(raw);
  const sampleLines = text
    .split(/\r\n|\n|\r/)
    .filter((l) => l.trim().length > 0)
    .slice(0, 8);

  if (sampleLines.length === 0) return ',';

  const candidates: CsvDelimiter[] = [',', ';', '\t', '|'];
  const counts: Record<CsvDelimiter, number[]> = {
    ',': [],
    ';': [],
    '\t': [],
    '|': [],
  };

  for (const line of sampleLines) {
    let inQuotes = false;
    const lineCount: Record<CsvDelimiter, number> = { ',': 0, ';': 0, '\t': 0, '|': 0 };
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (!inQuotes && (ch === ',' || ch === ';' || ch === '\t' || ch === '|')) {
        lineCount[ch]++;
      }
    }
    for (const c of candidates) {
      counts[c].push(lineCount[c]);
    }
  }

  let bestDelimiter: CsvDelimiter = ',';
  let bestScore = -1;

  for (const c of candidates) {
    const arr = counts[c];
    const total = arr.reduce((a, b) => a + b, 0);
    if (total === 0) continue;
    const first = arr[0];
    const consistentRows = arr.filter((v) => v === first && v > 0).length;
    const score = consistentRows * 1000 + total;
    if (score > bestScore) {
      bestScore = score;
      bestDelimiter = c;
    }
  }

  return bestDelimiter;
}

export function parseCsv(raw: string, explicitDelimiter?: CsvDelimiter): ParsedCsv {
  const { text, hadBom } = stripBom(raw || '');
  const trimmed = text.trim();
  const delimiter = explicitDelimiter ?? detectDelimiter(text);

  if (!trimmed) {
    return { headers: [], rows: [], rawRows: [], delimiter, hadBom };
  }

  const rawRows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else {
      if (ch === '"') {
        if (currentField.length === 0) {
          inQuotes = true;
        } else {
          currentField += ch;
        }
      } else if (ch === delimiter) {
        currentRow.push(currentField);
        currentField = '';
      } else if (ch === '\r') {
        if (text[i + 1] === '\n') {
          i++;
        }
        currentRow.push(currentField);
        if (currentRow.some((cell) => cell.trim() !== '')) {
          rawRows.push(currentRow);
        }
        currentRow = [];
        currentField = '';
      } else if (ch === '\n') {
        currentRow.push(currentField);
        if (currentRow.some((cell) => cell.trim() !== '')) {
          rawRows.push(currentRow);
        }
        currentRow = [];
        currentField = '';
      } else {
        currentField += ch;
      }
    }
  }

  // Push trailing field/row
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.some((cell) => cell.trim() !== '')) {
      rawRows.push(currentRow);
    }
  }

  if (rawRows.length === 0) {
    return { headers: [], rows: [], rawRows: [], delimiter, hadBom };
  }

  const rawHeaders = rawRows[0].map((h, idx) => {
    const clean = h.trim();
    return clean || `Column_${idx + 1}`;
  });

  // Deduplicate identical header names if any exist
  const headerCounts = new Map<string, number>();
  const headers = rawHeaders.map((h) => {
    const seen = headerCounts.get(h) ?? 0;
    headerCounts.set(h, seen + 1);
    return seen === 0 ? h : `${h}_${seen + 1}`;
  });

  const rows: Record<string, string>[] = [];
  for (let r = 1; r < rawRows.length; r++) {
    const cells = rawRows[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = (cells[c] ?? '').trim();
    }
    rows.push(obj);
  }

  return { headers, rows, rawRows, delimiter, hadBom };
}

export function escapeCsvCell(value: string | number | undefined | null, delimiter = ','): string {
  if (value === undefined || value === null) return '';
  const str = String(value);
  if (
    str.includes(delimiter) ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r')
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function stringifyCsv(
  headers: string[],
  rows: Record<string, string | number | undefined | null>[],
  opts?: { includeBom?: boolean; delimiter?: CsvDelimiter },
): string {
  const delimiter = opts?.delimiter ?? ',';
  const headerLine = headers.map((h) => escapeCsvCell(h, delimiter)).join(delimiter);
  const bodyLines = rows.map((row) =>
    headers.map((h) => escapeCsvCell(row[h], delimiter)).join(delimiter),
  );
  const csvBody = [headerLine, ...bodyLines].join('\n');
  return opts?.includeBom ? `\uFEFF${csvBody}` : csvBody;
}

export function normalizeHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[\s\-./:]+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
}

export function findColumn(headers: string[], candidates: string[]): string | undefined {
  const normalizedCandidates = candidates.map(normalizeHeader);
  for (const cand of normalizedCandidates) {
    const exact = headers.find((h) => normalizeHeader(h) === cand);
    if (exact) return exact;
  }
  for (const cand of normalizedCandidates) {
    const partial = headers.find((h) => normalizeHeader(h).includes(cand));
    if (partial) return partial;
  }
  return undefined;
}

export function getCell(
  row: Record<string, string>,
  headers: string[],
  candidates: string[],
): string {
  const col = findColumn(headers, candidates);
  if (!col) return '';
  return (row[col] ?? '').trim();
}

export function parseNumberSafe(val: string | number | undefined | null): SafeNumberResult {
  if (typeof val === 'number') {
    if (Number.isNaN(val) || !Number.isFinite(val)) {
      return { value: null, isNaLike: true, rawTrimmed: String(val), isNegative: false };
    }
    return {
      value: val,
      isNaLike: false,
      rawTrimmed: String(val),
      isNegative: val < 0,
    };
  }

  const rawTrimmed = (val ?? '').trim();
  const lower = rawTrimmed.toLowerCase();

  if (NA_LIKE_TOKENS.has(lower)) {
    return { value: null, isNaLike: true, rawTrimmed, isNegative: false };
  }

  // Strip currency signs, thousands commas, trailing percent
  const cleaned = rawTrimmed
    .replace(/^[$€£¥]/, '')
    .replace(/,/g, '')
    .replace(/%$/, '')
    .trim();

  if (!cleaned || !/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(cleaned)) {
    return { value: null, isNaLike: true, rawTrimmed, isNegative: false };
  }

  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    return { value: null, isNaLike: true, rawTrimmed, isNegative: false };
  }

  return {
    value: num,
    isNaLike: false,
    rawTrimmed,
    isNegative: num < 0,
  };
}

export function isFormulaInjection(val: string): boolean {
  const trimmed = val.trimStart();
  if (!trimmed) return false;
  const first = trimmed[0];
  if (first === '=' || first === '@') return true;
  if ((first === '+' || first === '-') && !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    return true;
  }
  return false;
}

export function formatCurrency(amount: number): string {
  const abs = Math.abs(amount);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: abs >= 1000 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return amount < 0 ? `-$${formatted}` : `$${formatted}`;
}

export function formatNumber(val: number, decimals = 0): string {
  return val.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export type NativeInputFormat =
  | 'shopify_products'
  | 'shopify_inventory'
  | 'excel_sheets_tsv'
  | 'semicolon_csv'
  | 'generic_csv';

export interface DetectedDataFormat {
  format: NativeInputFormat;
  label: string;
}

const SHOPIFY_VARIANT_CONTENT_HEADERS = [
  'Title',
  'Variant SKU',
  'SKU',
  'Option1 Value',
  'Option2 Value',
  'Option3 Value',
  'Variant Price',
  'Price',
  'Variant Compare At Price',
  'Variant Inventory Qty',
  'Available',
  'On hand',
  'Variant Barcode',
  'Barcode',
  'Cost per item',
  'Variant Grams',
];

/**
 * Shopify's native products_export.csv includes extra rows per product solely for
 * gallery images (Handle + Image Src / Image Position, while Title, SKU, Option1 Value,
 * Price, Cost per item, and Inventory Qty are all blank). Skipping these rows prevents
 * false "missing SKU" / "$0 price" / zero-stock errors when merchants drag raw exports.
 */
export function isShopifyExtraImageNoiseRow(
  row: Record<string, string>,
  headers: string[],
): boolean {
  const handleCol = findColumn(headers, ['Handle', 'Product Handle']);
  const imageCol = findColumn(headers, ['Image Src', 'Image Position', 'Image Alt Text']);
  if (!handleCol || !imageCol) return false;

  const hasImageSignal =
    Boolean(getCell(row, headers, ['Image Src'])) ||
    Boolean(getCell(row, headers, ['Image Position'])) ||
    Boolean(getCell(row, headers, ['Image Alt Text']));
  if (!hasImageSignal) return false;

  for (const candidate of SHOPIFY_VARIANT_CONTENT_HEADERS) {
    const col = findColumn(headers, [candidate]);
    if (col && (row[col] ?? '').trim() !== '') {
      return false;
    }
  }

  return true;
}

export function filterShopifyImageNoiseRows(parsed: ParsedCsv): {
  rows: Record<string, string>[];
  skippedNoiseRows: number;
} {
  if (parsed.rows.length === 0) {
    return { rows: [], skippedNoiseRows: 0 };
  }
  const kept: Record<string, string>[] = [];
  let skippedNoiseRows = 0;

  for (const row of parsed.rows) {
    if (isShopifyExtraImageNoiseRow(row, parsed.headers)) {
      skippedNoiseRows++;
    } else {
      kept.push(row);
    }
  }

  return { rows: kept, skippedNoiseRows };
}

export function detectNativeExportFormat(parsed: ParsedCsv): DetectedDataFormat {
  const normSet = new Set(parsed.headers.map(normalizeHeader));

  const hasShopifyProductCols =
    normSet.has('handle') &&
    (normSet.has('variant_sku') ||
      normSet.has('variant_price') ||
      normSet.has('image_src') ||
      normSet.has('cost_per_item') ||
      normSet.has('option1_value'));

  const hasShopifyInventoryCols =
    normSet.has('handle') &&
    (normSet.has('on_hand') ||
      (normSet.has('available') && (normSet.has('location') || normSet.has('committed'))));

  if (parsed.delimiter === '\t') {
    if (hasShopifyProductCols) {
      return { format: 'excel_sheets_tsv', label: 'Excel / Google Sheets Paste (Shopify Product Columns)' };
    }
    if (hasShopifyInventoryCols) {
      return { format: 'excel_sheets_tsv', label: 'Excel / Google Sheets Paste (Shopify Inventory Columns)' };
    }
    return { format: 'excel_sheets_tsv', label: 'Excel / Google Sheets TSV Paste' };
  }

  if (hasShopifyProductCols) {
    return { format: 'shopify_products', label: 'Native Shopify products_export.csv' };
  }

  if (hasShopifyInventoryCols) {
    return { format: 'shopify_inventory', label: 'Native Shopify inventory_export.csv' };
  }

  if (parsed.delimiter === ';') {
    return { format: 'semicolon_csv', label: 'European Semicolon-Delimited CSV' };
  }

  return { format: 'generic_csv', label: 'Standard CSV' };
}
