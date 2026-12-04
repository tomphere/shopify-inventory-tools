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
