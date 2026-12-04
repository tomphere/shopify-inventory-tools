import type {
  DiagnosticIssue,
  SummaryMetric,
  TablePreview,
  ToolDefinition,
  ToolRunResult,
} from '@/lib/types';
import {
  formatCurrency,
  formatNumber,
  getCell,
  parseCsv,
  parseNumberSafe,
  stringifyCsv,
} from '@/lib/csv';
import { SITE_URL } from '@/lib/constants';

const MAX_PREVIEW_ROWS = 50;
const MAX_DIAGNOSTIC_ISSUES = 200;

type WeightUnit = 'g' | 'kg' | 'lb' | 'oz';

const GRAMS_PER_UNIT: Record<WeightUnit, number> = {
  g: 1,
  kg: 1000,
  lb: 453.59237,
  oz: 28.349523125,
};

const WEIGHT_UNIT_ALIASES: Record<string, WeightUnit> = {
  g: 'g',
  gm: 'g',
  gms: 'g',
  gr: 'g',
  gram: 'g',
  grams: 'g',
  gramme: 'g',
  grammes: 'g',
  kg: 'kg',
  kgs: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  kilogramme: 'kg',
  kilogrammes: 'kg',
  lb: 'lb',
  lbs: 'lb',
  pound: 'lb',
  pounds: 'lb',
  lbm: 'lb',
  '#': 'lb',
  oz: 'oz',
  ozs: 'oz',
  ounce: 'oz',
  ounces: 'oz',
};

const IMAGE_EXTENSION_REGEX = /\.(jpe?g|png|gif|webp|avif|svg|bmp|tiff?|heic)$/i;
const SCIENTIFIC_NOTATION_REGEX = /^[+-]?\d+(?:[.,]\d+)?[eE][+-]?\d+$/;

function deriveRiskLevel(issues: DiagnosticIssue[]): 'critical' | 'warning' | 'healthy' {
  if (issues.some((i) => i.severity === 'critical')) return 'critical';
  if (issues.some((i) => i.severity === 'warning')) return 'warning';
  return 'healthy';
}

function capIssues(issues: DiagnosticIssue[]): DiagnosticIssue[] {
  if (issues.length <= MAX_DIAGNOSTIC_ISSUES) return issues;
  const kept = issues.slice(0, MAX_DIAGNOSTIC_ISSUES);
  kept.push({
    severity: 'info',
    itemKey: 'TRUNCATED',
    issue: `Showing first ${MAX_DIAGNOSTIC_ISSUES} diagnostics (${issues.length} total detected).`,
    impact: 'All rows were still audited and repaired in the downloadable CSV output.',
    fixApplied: 'Download the repaired CSV to review every row.',
  });
  return kept;
}

function buildEmptyCsvResult(args: {
  toolLabel: string;
  headers: string[];
  filename: string;
  buttonLabel: string;
  metricLabels: [string, string, string, string];
  stockGuardHook: ToolRunResult['stockGuardHook'];
  secondaryDownload?: ToolRunResult['secondaryDownload'];
}): ToolRunResult {
  return {
    riskLevel: 'warning',
    headline: `No CSV data rows found for ${args.toolLabel}`,
    summary:
      'Paste a Shopify CSV export with a header row and at least one product or variant row, or click the sample button to inspect real-world catalog errors.',
    summaryMetrics: [
      { label: args.metricLabels[0], value: '0', tone: 'neutral' },
      { label: args.metricLabels[1], value: '0', tone: 'neutral' },
      { label: args.metricLabels[2], value: '0', tone: 'neutral' },
      { label: args.metricLabels[3], value: '0', tone: 'neutral' },
    ],
    issues: [
      {
        severity: 'warning',
        itemKey: 'CSV_INPUT',
        issue: 'No product or inventory rows were parsed from the CSV input.',
        impact: 'Validation and cleanup cannot run without at least one data row under the header.',
        fixApplied: 'Paste a Shopify CSV export or load the built-in sample dataset.',
      },
    ],
    tablePreview: {
      title: `${args.toolLabel} Preview`,
      headers: args.headers,
      rows: [],
    },
    downloadableCsv: {
      filename: args.filename,
      buttonLabel: args.buttonLabel,
      content: stringifyCsv(args.headers, []),
      mimeType: 'text/csv;charset=utf-8',
    },
    ...(args.secondaryDownload ? { secondaryDownload: args.secondaryDownload } : {}),
    stockGuardHook: args.stockGuardHook,
  };
}

/**
 * Computes the exact GS1 Modulo-10 check digit over payload digits (excluding the check digit).
 * Sum from right-to-left: odd positions * 3 + even positions * 1; checkDigit = (10 - (sum % 10)) % 10.
 */
export function computeGs1CheckDigit(payloadDigits: string): number {
  let sum = 0;
  for (let i = 0; i < payloadDigits.length; i++) {
    const digit = Number(payloadDigits[payloadDigits.length - 1 - i]);
    const weight = i % 2 === 0 ? 3 : 1;
    sum += digit * weight;
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * Computes deterministic 32-bit FNV-1a lowercase 8-character hex checksum over UTF-8 bytes.
 */
export function fnv1a32Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function getGs1FormatName(length: number): string {
  switch (length) {
    case 8:
      return 'EAN-8 (GTIN-8)';
    case 12:
      return 'UPC-A (GTIN-12)';
    case 13:
      return 'EAN-13 (GTIN-13)';
    case 14:
      return 'GTIN-14';
    default:
      return `${length}-digit`;
  }
}

function stripDiacriticsAndTransliterate(input: string): string {
  return input
    .replace(/ß/g, 'ss')
    .replace(/ẞ/g, 'SS')
    .replace(/æ/g, 'ae')
    .replace(/Æ/g, 'AE')
    .replace(/œ/g, 'oe')
    .replace(/Œ/g, 'OE')
    .replace(/ø/g, 'o')
    .replace(/Ø/g, 'O')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function sanitizeAlnumUpper(input: string): string {
  return stripDiacriticsAndTransliterate(input)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function normalizeWeightUnit(rawUnit: string): WeightUnit | null {
  if (!rawUnit) return null;
  const cleaned = rawUnit
    .trim()
    .toLowerCase()
    .replace(/\.+$/g, '')
    .replace(/\s+/g, '');
  return WEIGHT_UNIT_ALIASES[cleaned] ?? null;
}

function formatConvertedWeight(value: number, targetUnit: WeightUnit): number {
  if (value <= 0) return 0;
  if (targetUnit === 'g') {
    if (value < 1) return Number(value.toFixed(2));
    return Math.round(value);
  }
  const rounded3 = Number(value.toFixed(3));
  if (rounded3 === 0) return Number(value.toFixed(4));
  return rounded3;
}

function parseShippingFlag(raw: string): boolean {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return true;
  return !['false', '0', 'no', 'n', 'digital'].includes(normalized);
}

function parseWeightAndOptionalEmbeddedUnit(rawWeight: string): {
  value: number | null;
  embeddedUnit: WeightUnit | null;
  isNegative: boolean;
} {
  const numRes = parseNumberSafe(rawWeight);
  if (!numRes.isNaLike && numRes.value !== null) {
    return { value: numRes.value, embeddedUnit: null, isNegative: numRes.isNegative };
  }
  const match = rawWeight.trim().match(/^([+-]?\d+(?:\.\d+)?)\s*([a-zA-Z#.]+)$/);
  if (match) {
    const val = Number(match[1]);
    const unit = normalizeWeightUnit(match[2]);
    if (Number.isFinite(val) && unit) {
      return { value: val, embeddedUnit: unit, isNegative: val < 0 };
    }
  }
  return { value: null, embeddedUnit: null, isNegative: false };
}

function trimSlugAtWordBoundary(slug: string, maxLen: number): string {
  if (slug.length <= maxLen) return slug;
  const slice = slug.slice(0, maxLen);
  if (slug[maxLen] === '-') {
    return slice.replace(/-+$/g, '');
  }
  const lastHyphen = slice.lastIndexOf('-');
  if (lastHyphen > 0) {
    return slice.slice(0, lastHyphen).replace(/-+$/g, '');
  }
  return slice.replace(/-+$/g, '');
}

function cleanSeoSlugBase(rawHandle: string, title: string, maxLen: number): {
  slug: string;
  reasons: string[];
} {
  const reasons: string[] = [];
  const trimmedHandle = rawHandle.trim();
  const source = trimmedHandle || title.trim();

  if (!trimmedHandle) {
    reasons.push('Generated missing handle from Title');
  }

  const transliterated = stripDiacriticsAndTransliterate(source);
  if (transliterated !== source) {
    reasons.push('Normalized diacritics/accents');
  }

  const lower = transliterated.toLowerCase();
  if (lower !== transliterated) {
    reasons.push('Converted uppercase characters to lowercase');
  }

  if (/[_\s]/.test(lower) || /[^a-z0-9-]/.test(lower)) {
    reasons.push('Replaced underscores/special characters with hyphens');
  }

  let slug = lower
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (/--/.test(lower.replace(/[^a-z0-9-]/g, '-'))) {
    reasons.push('Collapsed repeated hyphens');
  }

  let strippedClone = false;
  while (slug.length > 0) {
    const stripped = slug.replace(/(?:-copy(?:-\d+)?|-(\d+)-\1)$/, '');
    if (stripped === slug || !stripped) break;
    slug = stripped.replace(/-+$/g, '');
    strippedClone = true;
  }
  if (strippedClone) {
    reasons.push('Stripped duplicate Shopify clone suffix (-copy / -1-1)');
  }

  if (!slug) {
    slug = 'product';
    reasons.push('Assigned fallback handle for non-alphanumeric input');
  }

  if (slug.length > maxLen) {
    slug = trimSlugAtWordBoundary(slug, maxLen) || slug.slice(0, maxLen);
    reasons.push(`Trimmed cleanly to <= ${maxLen} characters at word boundary`);
  }

  return { slug, reasons };
}

function inspectImageUrl(
  rawUrl: string,
  fieldLabel: 'Image Src' | 'Variant Image',
  autoRepair: boolean,
): {
  outputUrl: string;
  issues: Omit<DiagnosticIssue, 'itemKey' | 'scope'>[];
  statusTags: string[];
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { outputUrl: '', issues: [], statusTags: [] };
  }

  const issues: Omit<DiagnosticIssue, 'itemKey' | 'scope'>[] = [];
  const statusTags: string[] = [];
  let candidate = trimmed;

  // Reject local Windows/Unix file paths or file:// URIs immediately
  if (/^[a-zA-Z]:[\\/]/.test(candidate) || /^file:\/\//i.test(candidate)) {
    issues.push({
      severity: 'critical',
      issue: `${fieldLabel} points to a local computer path ("${trimmed}").`,
      impact: 'Shopify servers cannot access your hard drive; image import will fail completely.',
      fixApplied: 'Upload the image to Shopify Files or an HTTPS CDN and replace the path.',
    });
    return { outputUrl: candidate, issues, statusTags: ['Local file path'] };
  }

  if (candidate.startsWith('//')) {
    issues.push({
      severity: 'warning',
      issue: `${fieldLabel} uses a protocol-relative URL ("${trimmed}").`,
      impact: 'Shopify CSV importer requires an explicit https:// scheme.',
      fixApplied: autoRepair ? 'Prepended https: scheme.' : 'Audit only: prepend https:.',
    });
    statusTags.push('Missing scheme');
    if (autoRepair) candidate = `https:${candidate}`;
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    issues.push({
      severity: 'critical',
      issue: `${fieldLabel} is a relative path or lacks http(s):// ("${trimmed}").`,
      impact: 'Shopify rejects relative image URLs during CSV product imports.',
      fixApplied: 'Provide a full public https:// image URL.',
    });
    return { outputUrl: candidate, issues, statusTags: ['Missing protocol'] };
  }

  if (/^http:\/\//i.test(candidate)) {
    issues.push({
      severity: 'warning',
      issue: `${fieldLabel} uses insecure http:// instead of https://.`,
      impact: 'Triggers browser mixed-content warnings and blocks Google Shopping / Meta feeds.',
      fixApplied: autoRepair
        ? 'Upgraded http:// to https://.'
        : 'Audit only: upgrade http:// to https://.',
    });
    statusTags.push('HTTP->HTTPS');
    if (autoRepair) {
      candidate = candidate.replace(/^http:\/\//i, 'https://');
    }
  }

  if (/\s/.test(candidate)) {
    issues.push({
      severity: 'warning',
      issue: `${fieldLabel} contains unencoded whitespace characters.`,
      impact: 'Raw spaces break Shopify CSV image downloads and cause 400/404 CDN errors.',
      fixApplied: autoRepair
        ? 'Percent-encoded spaces as %20.'
        : 'Audit only: replace spaces with %20.',
    });
    statusTags.push('Encoded spaces');
    if (autoRepair) {
      candidate = candidate.replace(/ /g, '%20');
    }
  }

  // Google Drive HTML viewer links -> direct uc?export=view&id=<ID>
  const driveFileMatch = candidate.match(
    /^https?:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)(?:\/[^?#]*)?(?:\?[^#]*)?(?:#.*)?$/i,
  );
  const driveOpenMatch = candidate.match(
    /^https?:\/\/drive\.google\.com\/open\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i,
  );
  const driveId = driveFileMatch?.[1] ?? driveOpenMatch?.[1];
  if (driveId) {
    const directDriveUrl = `https://drive.google.com/uc?export=view&id=${driveId}`;
    issues.push({
      severity: 'critical',
      issue: `${fieldLabel} is a Google Drive HTML share viewer URL, not a raw image file.`,
      impact: 'Shopify CSV import downloads an HTML webpage and fails with "Image failed to download".',
      fixApplied: autoRepair
        ? `Converted to direct binary URL: ${directDriveUrl}`
        : `Audit only: convert to ${directDriveUrl}`,
    });
    statusTags.push('Google Drive share link');
    if (autoRepair) {
      candidate = directDriveUrl;
    }
    return { outputUrl: candidate, issues, statusTags };
  }

  // Parse URL safely (encode spaces temporarily for URL syntax check even in audit mode)
  const parseTarget = candidate.replace(/ /g, '%20');
  let parsed: URL;
  try {
    parsed = new URL(parseTarget);
  } catch {
    issues.push({
      severity: 'critical',
      issue: `${fieldLabel} has malformed URL syntax ("${trimmed}").`,
      impact: 'Shopify and marketplace feed crawlers cannot resolve malformed URLs.',
      fixApplied: 'Replace with a valid RFC-3986 https:// image URL.',
    });
    return { outputUrl: candidate, issues, statusTags: ['Malformed URL'] };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    issues.push({
      severity: 'critical',
      issue: `${fieldLabel} uses unsupported protocol "${parsed.protocol}".`,
      impact: 'Shopify only downloads images over public HTTPS/HTTP.',
      fixApplied: 'Host image on a standard HTTPS CDN URL.',
    });
    return { outputUrl: candidate, issues, statusTags: ['Invalid protocol'] };
  }

  const host = parsed.hostname.toLowerCase();
  const isPrivateOrLocal =
    !host ||
    !host.includes('.') ||
    host.startsWith('.') ||
    host.endsWith('.') ||
    host === 'localhost' ||
    host.startsWith('127.') ||
    host.startsWith('192.168.') ||
    host.startsWith('10.');

  if (isPrivateOrLocal) {
    issues.push({
      severity: 'critical',
      issue: `${fieldLabel} points to an invalid or non-public hostname ("${host || 'empty'}").`,
      impact: 'External Shopify image servers cannot reach localhost, private IPs, or dotless hosts.',
      fixApplied: 'Replace with a publicly resolvable domain or Shopify CDN URL.',
    });
    return { outputUrl: candidate, issues, statusTags: ['Invalid host'] };
  }

  // Dropbox dl=0 HTML wrapper check
  if (host === 'dropbox.com' || host === 'www.dropbox.com') {
    const dlParam = parsed.searchParams.get('dl');
    const rawParam = parsed.searchParams.get('raw');
    if (dlParam === '0' || (!dlParam && rawParam !== '1')) {
      issues.push({
        severity: 'critical',
        issue: `${fieldLabel} is a Dropbox preview link (dl=0) instead of a raw download link (dl=1).`,
        impact: 'Dropbox dl=0 serves an HTML wrapper page, causing Shopify image import failure.',
        fixApplied: autoRepair
          ? 'Rewrote Dropbox query parameter to dl=1 for direct image bytes.'
          : 'Audit only: change dl=0 to dl=1.',
      });
      statusTags.push('Dropbox dl=0->dl=1');
      if (autoRepair) {
        parsed.searchParams.set('dl', '1');
        candidate = parsed.toString();
      }
    }
  }

  const isDirectDrive =
    host === 'drive.google.com' &&
    parsed.pathname === '/uc' &&
    Boolean(parsed.searchParams.get('id'));
  const isDropboxDirect =
    (host === 'dropbox.com' || host === 'www.dropbox.com') &&
    (parsed.searchParams.get('dl') === '1' || parsed.searchParams.get('raw') === '1');

  if (!isDirectDrive && !isDropboxDirect && !IMAGE_EXTENSION_REGEX.test(parsed.pathname)) {
    issues.push({
      severity: 'warning',
      issue: `${fieldLabel} URL path ("${parsed.pathname || '/'}") lacks an image file extension.`,
      impact: 'Links without .jpg, .png, .webp, .gif, or .avif often point to HTML landing pages.',
      fixApplied: 'Verify endpoint serves binary image/* content or link directly to the image file.',
    });
    statusTags.push('Missing extension');
  }

  return { outputUrl: candidate, issues, statusTags };
}

// ============================================================================
// TOOL 27: GTIN / UPC / EAN Check Digit Validator
// ============================================================================
const gtinUpcEanValidator: ToolDefinition = {
  slug: 'gtin-upc-ean-check-digit-validator',
  category: 'catalog-compliance',
  shortName: 'GTIN / UPC / EAN Validator',
  title: 'Shopify GTIN / UPC / EAN-13 Check Digit Validator & Excel Repair',
  seoTitle: 'Free Shopify UPC / EAN / GTIN Check Digit Validator & CSV Fixer | StockGuard',
  metaDescription:
    'Batch-validate GS1 UPC-A, EAN-8, EAN-13, and GTIN-14 check digits in Shopify CSVs. Catch Excel scientific notation truncation, restore stripped leading zeros, and export clean barcodes.',
  h1: 'Shopify GTIN, UPC & EAN Check Digit Validator',
  subtitle:
    'Audit thousands of Shopify Variant Barcodes locally: catch Excel scientific notation (8.90E+12), restore stripped leading zeros on 11-digit UPCs, and fix Modulo-10 check digits.',
  badge: 'GS1 Mod-10 + Excel Repair',
  sampleButtonLabel: 'Load Sample Faulty Barcode CSV',
  inputs: [
    {
      id: 'barcodeCsv',
      label: 'Shopify Product Barcode CSV',
      type: 'csv',
      rows: 8,
      placeholder: 'Handle,SKU,Title,Variant Barcode\nclassic-mug,SG-MUG-01,Classic Mug,036000291452',
      helperText:
        'Required columns: Handle, SKU (or Variant SKU), Title, Variant Barcode. Delimiters auto-detected.',
    },
    {
      id: 'autoFixCheckDigit',
      label: 'Repair Mode',
      type: 'select',
      defaultValue: 'yes',
      options: [
        { value: 'yes', label: 'Auto-pad 11-digit UPC & repair invalid check digits' },
        { value: 'validate_only', label: 'Audit only (keep original strings)' },
      ],
    },
  ],
  sampleData: {
    barcodeCsv: [
      'Handle,SKU,Title,Variant Barcode',
      'organic-cotton-tee-blk,SG-APP-BLK-M,Organic Cotton Tee - Black,036000291452',
      'bamboo-travel-mug,SG-DRI-MUG-12,Bamboo Travel Mug,36000291452',
      'ceramic-pour-over,SG-DRI-POU-01,Ceramic Pour-Over Dripper,4006381333931',
      'merino-crew-socks,SG-APP-SCK-L,Merino Wool Crew Socks,5901234123450',
      'insulated-flask-32oz,SG-DRI-FLK-32,Insulated Steel Flask 32oz,8.90123E+12',
      'canvas-weekender-bag,SG-BAG-WKD-01,Canvas Weekender Bag,012345 678900',
      'linen-apron-olive,SG-HOM-APR-OLV,Washed Linen Apron,',
      'leather-card-holder,SG-ACC-CRD-BRN,Leather Card Holder,UPC-99182-X',
    ].join('\n'),
    autoFixCheckDigit: 'yes',
  },
  run(values) {
    const rawCsv = String(values.barcodeCsv ?? '');
    const autoFix = String(values.autoFixCheckDigit ?? 'yes') !== 'validate_only';
    const parsed = parseCsv(rawCsv);
    const outHeaders = [
      'Handle',
      'SKU',
      'Title',
      'Variant Barcode',
      'GTIN Format',
      'Validation Status',
    ];

    if (parsed.rows.length === 0) {
      return buildEmptyCsvResult({
        toolLabel: 'GTIN / UPC / EAN Validator',
        headers: outHeaders,
        filename: 'shopify-validated-barcodes.csv',
        buttonLabel: 'Download Validated Barcode CSV',
        metricLabels: [
          'Barcodes Audited',
          'Valid GS1 Barcodes',
          'Auto-Repaired',
          'Critical Failures',
        ],
        stockGuardHook: {
          riskBadge: 'Catalog & Feed Protection',
          headline: 'Don’t let a bad CSV upload corrupt SKUs, barcodes, or stock counts',
          body: 'Opening Shopify exports in Excel quietly mangles barcodes and strips zeros. Pair clean GTIN data with StockGuard’s $0 Sandbox dry-run previews and 20% Zero-Out Circuit Breaker.',
          featureHighlight:
            'Free $0 Sandbox Plan Forever · 1-Click Rollback · Starter $19 / Growth $39 / Pro $79/mo',
        },
      });
    }

    const issues: DiagnosticIssue[] = [];
    const outputRows: Record<string, string>[] = [];
    const previewRows: (string | number)[][] = [];
    const seenBarcodes = new Map<string, string>();

    let validCount = 0;
    let repairedCount = 0;
    let repairableCount = 0;
    let criticalCount = 0;

    for (let idx = 0; idx < parsed.rows.length; idx++) {
      const row = parsed.rows[idx];
      const handle = getCell(row, parsed.headers, ['Handle', 'Product Handle']);
      const sku = getCell(row, parsed.headers, ['SKU', 'Variant SKU']);
      const title = getCell(row, parsed.headers, ['Title', 'Product Title']);
      const rawBarcode = getCell(row, parsed.headers, [
        'Variant Barcode',
        'Barcode',
        'GTIN',
        'UPC',
        'EAN',
      ]);
      const itemKey = sku || handle || `Row ${idx + 2}`;

      let finalBarcode = rawBarcode;
      let formatLabel = 'Unassigned';
      let statusLabel = 'Valid';

      if (!rawBarcode) {
        statusLabel = 'Missing Barcode';
        issues.push({
          severity: 'warning',
          itemKey,
          scope: handle || undefined,
          issue: 'Variant Barcode is blank.',
          impact:
            'Google Merchant Center, Amazon, and POS barcode scanners reject or downgrade listings missing GTINs.',
          fixApplied: 'Assign a registered GS1 UPC/EAN or set identifier_exists=false in feeds.',
        });
      } else if (SCIENTIFIC_NOTATION_REGEX.test(rawBarcode)) {
        statusLabel = 'Excel Scientific Notation (Truncated)';
        formatLabel = 'Corrupted';
        criticalCount++;
        issues.push({
          severity: 'critical',
          itemKey,
          scope: handle || undefined,
          issue: `Irreversible Excel scientific notation truncation detected ("${rawBarcode}").`,
          impact:
            'Excel rounded the barcode to 6 significant digits and permanently destroyed the trailing digits; POS scans and Google Shopping GTIN checks will fail.',
          fixApplied:
            'Kept original string; re-export authentic GTINs from GS1/ERP and format Excel columns as Text (@).',
        });
      } else {
        const stripped = rawBarcode.replace(/\s+/g, '');
        const hadWhitespace = stripped !== rawBarcode;

        if (!/^\d+$/.test(stripped)) {
          statusLabel = 'Non-Numeric Characters';
          formatLabel = 'Invalid';
          criticalCount++;
          issues.push({
            severity: 'critical',
            itemKey,
            scope: handle || undefined,
            issue: `Barcode "${rawBarcode}" contains non-numeric characters.`,
            impact: 'GS1 GTINs must contain digits 0-9 only; hyphens/letters fail feed validation.',
            fixApplied: 'Replace with digits-only UPC-A, EAN-8, EAN-13, or GTIN-14.',
          });
        } else if (stripped.length === 11) {
          const padded = `0${stripped}`;
          const expected = computeGs1CheckDigit(padded.slice(0, 11));
          const actual = Number(padded[11]);
          formatLabel = 'UPC-A (12)';

          if (expected === actual) {
            statusLabel = autoRepairStatus('Padded Leading 0', autoFix);
            repairableCount++;
            if (autoFix) {
              finalBarcode = padded;
              repairedCount++;
            }
            issues.push({
              severity: 'warning',
              itemKey,
              scope: handle || undefined,
              issue: `11-digit barcode "${rawBarcode}" had its leading zero stripped by Excel.`,
              impact:
                '11-digit UPCs are rejected by Shopify POS and Google Shopping unless restored to 12-digit UPC-A.',
              fixApplied: autoFix
                ? `Restored leading zero: ${padded} (GS1 Mod-10 check digit ${expected} verified).`
                : `Audit only: pad leading zero to ${padded}.`,
            });
          } else {
            const repaired = `${padded.slice(0, 11)}${expected}`;
            criticalCount++;
            repairableCount++;
            statusLabel = autoFix ? 'Padded 0 + Repaired Check Digit' : 'Stripped 0 + Bad Check';
            if (autoFix) {
              finalBarcode = repaired;
              repairedCount++;
            }
            issues.push({
              severity: 'critical',
              itemKey,
              scope: handle || undefined,
              issue: `11-digit barcode "${rawBarcode}" is missing a leading zero AND fails Mod-10 check digit (got ${actual}, expected ${expected}).`,
              impact: 'Will fail GS1 validation across all sales channels and barcode scanners.',
              fixApplied: autoFix
                ? `Restored leading zero and corrected check digit to ${repaired}.`
                : `Audit only: expected ${repaired}.`,
            });
          }
        } else if ([8, 12, 13, 14].includes(stripped.length)) {
          formatLabel = getGs1FormatName(stripped.length);
          const expected = computeGs1CheckDigit(stripped.slice(0, -1));
          const actual = Number(stripped.slice(-1));

          if (expected === actual) {
            validCount++;
            if (hadWhitespace) {
              statusLabel = autoFix ? 'Whitespace Stripped (Valid)' : 'Contains Whitespace';
              repairableCount++;
              if (autoFix) {
                finalBarcode = stripped;
                repairedCount++;
              }
              issues.push({
                severity: 'warning',
                itemKey,
                scope: handle || undefined,
                issue: `Valid ${formatLabel} contains internal whitespace ("${rawBarcode}").`,
                impact: 'Spaces inside Variant Barcode break strict feed matchers and scanners.',
                fixApplied: autoFix
                  ? `Stripped whitespace to ${stripped}.`
                  : `Audit only: strip spaces to ${stripped}.`,
              });
            }
          } else {
            const repaired = `${stripped.slice(0, -1)}${expected}`;
            criticalCount++;
            repairableCount++;
            statusLabel = autoFix ? 'Check Digit Repaired' : 'Invalid Check Digit';
            if (autoFix) {
              finalBarcode = repaired;
              repairedCount++;
            }
            issues.push({
              severity: 'critical',
              itemKey,
              scope: handle || undefined,
              issue: `Invalid GS1 Mod-10 check digit on ${formatLabel} "${rawBarcode}" (got ${actual}, expected ${expected}).`,
              impact:
                'Google Shopping disapproves products with invalid GTIN check digits and POS scanners cannot decode them.',
              fixApplied: autoFix
                ? `${hadWhitespace ? 'Stripped whitespace and r' : 'R'}epaired check digit to ${repaired}.`
                : `Audit only: expected check digit ${expected} (${repaired}).`,
            });
          }
        } else {
          formatLabel = getGs1FormatName(stripped.length);
          statusLabel = 'Unsupported Length';
          criticalCount++;
          issues.push({
            severity: 'critical',
            itemKey,
            scope: handle || undefined,
            issue: `Barcode "${rawBarcode}" has ${stripped.length} digits (valid GS1 lengths are 8, 12, 13, or 14).`,
            impact: 'Non-standard barcode lengths fail GTIN compliance on Amazon, Meta, and Google.',
            fixApplied: 'Verify supplier GTIN or switch to a compliant 8/12/13/14-digit code.',
          });
        }

        // Duplicate barcode check across SKUs using normalized candidate
        const dedupeKey = /^\d+$/.test(finalBarcode) ? finalBarcode : stripped;
        if (dedupeKey && !SCIENTIFIC_NOTATION_REGEX.test(rawBarcode)) {
          const priorOwner = seenBarcodes.get(dedupeKey);
          if (priorOwner && priorOwner !== itemKey) {
            issues.push({
              severity: 'warning',
              itemKey,
              scope: handle || undefined,
              issue: `Duplicate GTIN "${dedupeKey}" is already assigned to "${priorOwner}".`,
              impact:
                'Shared barcodes cause Shopify POS scan collisions and Google Merchant Center duplicate-GTIN penalties.',
              fixApplied: 'Assign a unique GS1 barcode per distinct SKU variant.',
            });
          } else if (!priorOwner) {
            seenBarcodes.set(dedupeKey, itemKey);
          }
        }
      }

      outputRows.push({
        Handle: handle,
        SKU: sku,
        Title: title,
        'Variant Barcode': finalBarcode,
        'GTIN Format': formatLabel,
        'Validation Status': statusLabel,
      });

      if (previewRows.length < MAX_PREVIEW_ROWS) {
        previewRows.push([
          itemKey,
          rawBarcode || '(blank)',
          finalBarcode || '(blank)',
          formatLabel,
          statusLabel,
        ]);
      }
    }

    const totalRows = parsed.rows.length;
    const riskLevel = deriveRiskLevel(issues);
    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'Barcodes Audited',
        value: formatNumber(totalRows),
        subtext: `${formatNumber(seenBarcodes.size)} unique GTINs`,
        tone: 'neutral',
      },
      {
        label: 'Valid GS1 Barcodes',
        value: formatNumber(validCount),
        subtext: 'Passed Mod-10 without changes',
        tone: validCount === totalRows ? 'success' : 'neutral',
      },
      {
        label: autoFix ? 'Auto-Repaired' : 'Repairable Issues',
        value: formatNumber(autoFix ? repairedCount : repairableCount),
        subtext: autoFix ? 'Padded UPCs & fixed check digits' : 'Switch to auto-fix to repair',
        tone: (autoFix ? repairedCount : repairableCount) > 0 ? 'warning' : 'success',
      },
      {
        label: 'Critical Failures',
        value: formatNumber(criticalCount),
        subtext: 'Scientific notation, bad lengths, or bad check digits',
        tone: criticalCount > 0 ? 'danger' : 'success',
      },
    ];

    const headline =
      riskLevel === 'healthy'
        ? `All ${formatNumber(totalRows)} barcodes pass GS1 Modulo-10 validation`
        : `${formatNumber(issues.length)} barcode compliance issue${issues.length === 1 ? '' : 's'} detected across ${formatNumber(totalRows)} rows`;

    const summary =
      riskLevel === 'healthy'
        ? 'Every Variant Barcode conforms to GS1 length (8/12/13/14) and Modulo-10 check digit rules.'
        : autoFix
          ? `Audited ${formatNumber(totalRows)} rows: repaired ${formatNumber(repairedCount)} recoverable UPC/check-digit issues and flagged ${formatNumber(criticalCount)} critical GS1/Excel errors.`
          : `Audit-only mode found ${formatNumber(criticalCount)} critical failures and ${formatNumber(issues.length)} total warnings without altering your original strings.`;

    return {
      riskLevel,
      headline,
      summary,
      summaryMetrics,
      issues: capIssues(issues),
      tablePreview: {
        title: 'GS1 Barcode Audit & Repair Preview',
        headers: ['SKU / Key', 'Original Barcode', 'Repaired Barcode', 'Format', 'Status'],
        rows: previewRows,
      },
      downloadableCsv: {
        filename: 'shopify-validated-barcodes.csv',
        buttonLabel: 'Download Validated Barcode CSV',
        content: stringifyCsv(outHeaders, outputRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook: {
        riskBadge: 'Zero-Corruption Sync Guardrails',
        headline: 'Protect inventory syncs from Excel & supplier CSV disasters',
        body: 'Just like Excel silently corrupts UPC barcodes into 8.90E+12, malformed supplier CSVs silently wipe out Shopify stock levels. StockGuard runs every import in a $0 Sandbox first, blocks >20% wipeouts with its Zero-Out Circuit Breaker, and supports 1-Click Rollback.',
        featureHighlight:
          'Free $0 Sandbox Plan Forever · 20% Zero-Out Circuit Breaker · Starter $19 / Growth $39 / Pro $79/mo',
      },
    };
  },
  seo: {
    painPointHeadline: 'Why Excel Silently Breaks Shopify Barcodes and Triggers Google Shopping Disapprovals',
    painPointParagraphs: [
      'When Shopify merchants open a product CSV in Microsoft Excel or Google Sheets to update prices or inventory, spreadsheets automatically interpret 12-digit UPCs and 13-digit EANs as floating-point numbers. That single double-click strips leading zeros from 11-digit UPC-A codes and rounds 13-digit EANs into irreversible scientific notation like 8.90123E+12—destroying the last 6 digits forever.',
      'Even a single invalid check digit causes cascading operational failures. Google Merchant Center flags products with "Invalid value [gtin]", Amazon blocks catalog ingestion, and Shopify POS scanners either refuse to scan or match the wrong variant during peak retail checkout.',
      'This free browser-based validator executes the official GS1 Modulo-10 check digit calculation right inside your browser with zero server uploads. It isolates corrupted scientific notation before import, automatically restores stripped leading zeros on 11-digit UPC-A codes, repairs miscalculated check digits, and exports a clean Shopify-ready CSV.',
    ],
    howToSteps: [
      {
        title: 'Export Your Shopify Products CSV',
        description:
          'In Shopify Admin, export Products (or just Handle, SKU, Title, and Variant Barcode columns) without opening and re-saving in Excel if possible.',
      },
      {
        title: 'Paste or Load Your Barcode CSV',
        description:
          'Paste your CSV into the input box above. Delimiters (comma, semicolon, tab, pipe) and UTF-8 BOMs are detected automatically.',
      },
      {
        title: 'Choose Auto-Repair or Audit-Only Mode',
        description:
          'Use Auto-pad & repair to restore stripped leading zeros on 11-digit UPCs and fix invalid Mod-10 check digits, or Audit-only to inspect strings unmodified.',
      },
      {
        title: 'Review Critical Errors & Export Clean CSV',
        description:
          'Re-source any rows flagged for Excel scientific notation (8.90E+12) from your ERP/GS1 portal, then download your validated CSV for Shopify import.',
      },
    ],
    technicalNotes: [
      'Implements the official GS1 Modulo-10 algorithm: summing digits from right to left (excluding check digit) with alternating weights 3 (odd positions) and 1 (even positions), then computing (10 - (sum % 10)) % 10.',
      'Supports all four standard GS1 GTIN lengths accepted by Shopify and Google Shopping: EAN-8 (8), UPC-A (12), EAN-13 (13), and GTIN-14 (14).',
      'Scientific notation values (e.g., 8.90123E+12) cannot be mathematically reversed because spreadsheet software permanently discarded the least-significant digits on save.',
      'All parsing and check-digit calculations execute 100% client-side in your browser; proprietary supplier catalogs never leave your device.',
    ],
    faqs: [
      {
        question: 'Can this tool recover a barcode already turned into 8.90123E+12 by Excel?',
        answer:
          'No software can recover digits that Excel permanently rounded away when saving a CSV. Our validator flags every scientific-notation cell as Critical so you do not accidentally upload zeroes, letting you re-pull those exact SKUs from your ERP, supplier sheet, or GS1 Data Hub.',
      },
      {
        question: 'Why do so many of my UPC barcodes have 11 digits instead of 12?',
        answer:
          'Many North American UPC-A codes begin with 0. Spreadsheet programs drop leading zeros on numeric cells, turning 036000291452 into 36000291452. When Auto-Repair is enabled, we pad the leading 0 and verify that the resulting 12-digit code passes the GS1 Mod-10 check.',
      },
      {
        question: 'Which barcode formats does Shopify accept in Variant Barcode?',
        answer:
          'Shopify accepts ISBNs and GS1 GTINs including UPC-A (12 digits), EAN-13 (13 digits), EAN-8 (8 digits), and GTIN-14 (14 digits). Google Merchant Center and Meta Commerce require valid GS1 check digits for branded goods.',
      },
      {
        question: 'How do I prevent Excel from corrupting barcodes in the future?',
        answer:
          'Never double-click a Shopify CSV to open it in Excel. Instead, use Data -> From Text/CSV and explicitly set the Variant Barcode column type to Text, or automate catalog and inventory updates through StockGuard ($0 Sandbox) so CSV corruption never reaches your live store.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums',
      'r/GoogleShopping',
      'Shopify POS & Retail Ops Groups',
    ],
    searchTriggers: [
      'Google Merchant Center invalid GTIN Shopify',
      'Excel turned my Shopify barcodes into E+12',
      'UPC leading zero missing Shopify CSV',
      'Shopify barcode check digit validator bulk',
    ],
    threadArchetype:
      'Merchant opened a Shopify CSV in Excel, re-imported it, and now Google Shopping / POS scanners reject hundreds of UPCs.',
    replyTemplate: [
      'That usually happens because Excel strips leading zeros from 12-digit UPC-A codes (leaving 11 digits) or rounds 13-digit EANs into scientific notation like `8.90E+12`.',
      '',
      `You can paste your exported CSV into this free browser-only checker to instantly detect truncated scientific notation, restore stripped leading zeros, and verify GS1 Mod-10 check digits: ${SITE_URL}/tools/gtin-upc-ean-check-digit-validator/`,
      '',
      'Going forward, always import CSVs via Excel "Data -> From Text/CSV" with the Barcode column set to Text (and if you automate inventory feeds, StockGuard has a $0 Sandbox mode that previews risky CSV syncs before anything touches live Shopify data).',
    ].join('\n'),
  },
};

function autoRepairStatus(label: string, autoFix: boolean): string {
  return autoFix ? label : `Audit Only (${label} Needed)`;
}

// ============================================================================
// TOOL 28: Shopify SKU Naming Convention Generator
// ============================================================================
const skuNamingConventionGenerator: ToolDefinition = {
  slug: 'shopify-sku-naming-convention-generator',
  category: 'catalog-compliance',
  shortName: 'SKU Naming Generator',
  title: 'Shopify SKU Naming Convention Generator & Duplicate Standardizer',
  seoTitle: 'Free Shopify SKU Naming Convention Generator & Bulk Cleanup Tool | StockGuard',
  metaDescription:
    'Generate deterministic, human-readable Shopify SKUs (PREFIX-CAT3-OPT1-OPT2) with zero duplicates. Flag missing, messy, or colliding SKUs and export a ready-to-import CSV.',
  h1: 'Shopify SKU Naming Convention Generator',
  subtitle:
    'Transform messy, missing, or duplicate variant SKUs into clean uppercase alphanumeric codes (PREFIX-CAT3-OPT1-OPT2) with guaranteed 100% uniqueness.',
  badge: 'Deterministic SKU Builder',
  sampleButtonLabel: 'Load Sample Messy Catalog CSV',
  inputs: [
    {
      id: 'catalogCsv',
      label: 'Shopify Catalog CSV',
      type: 'csv',
      rows: 8,
      placeholder:
        'Handle,Title,Category,Option1 Value,Option2 Value,Current SKU\nhoodie,Fleece Hoodie,Apparel,Black,Large,hoodie blk l',
      helperText:
        'Columns: Handle, Title, Category, Option1 Value, Option2 Value, Current SKU.',
    },
    {
      id: 'brandPrefix',
      label: 'Brand Prefix',
      type: 'text',
      defaultValue: 'SG',
      placeholder: 'SG',
      helperText: 'Short uppercase brand code (2–6 alphanumeric characters, e.g. SG or ACME).',
    },
    {
      id: 'separator',
      label: 'Segment Separator',
      type: 'select',
      defaultValue: '-',
      options: [
        { value: '-', label: 'Hyphen (-)' },
        { value: '_', label: 'Underscore (_)' },
      ],
    },
  ],
  sampleData: {
    catalogCsv: [
      'Handle,Title,Category,Option1 Value,Option2 Value,Current SKU',
      'eco-water-bottle,Eco Insulated Water Bottle,Drinkware,Matte Black,20oz,bottle black 20oz',
      'eco-water-bottle,Eco Insulated Water Bottle,Drinkware,Matte Black,32oz,',
      'classic-cotton-tee,Classic Cotton Tee,Apparel,Heather Gray,Large,TEE-001',
      'vneck-cotton-tee,V-Neck Cotton Tee,Apparel,Heather Gray,Large,TEE-001',
      'ceramic-camp-mug,Ceramic Camp Mug,Drinkware,Default Title,,mug!@#1',
      'trail-running-cap,Trail Running Cap,Accessories,Forest Green,One Size,SG-ACC-FORESTGREEN-ONESIZE',
    ].join('\n'),
    brandPrefix: 'SG',
    separator: '-',
  },
  run(values) {
    const rawCsv = String(values.catalogCsv ?? '');
    const rawPrefix = String(values.brandPrefix ?? 'SG');
    const sep = String(values.separator ?? '-') === '_' ? '_' : '-';
    const prefix = sanitizeAlnumUpper(rawPrefix) || 'SG';
    const parsed = parseCsv(rawCsv);

    const outHeaders = [
      'Handle',
      'Title',
      'Category',
      'Option1 Value',
      'Option2 Value',
      'Variant SKU',
      'Previous SKU',
      'SKU Status',
    ];

    if (parsed.rows.length === 0) {
      return buildEmptyCsvResult({
        toolLabel: 'SKU Naming Convention Generator',
        headers: outHeaders,
        filename: 'shopify-standardized-skus.csv',
        buttonLabel: 'Download Standardized SKU CSV',
        metricLabels: [
          'Variants Processed',
          'Missing / Messy SKUs',
          'Collisions Resolved',
          'Unique Output SKUs',
        ],
        stockGuardHook: {
          riskBadge: 'Bundle & Multi-Location Ready',
          headline: 'Clean SKUs are step one before syncing bundles or 3PL warehouses',
          body: 'Duplicate or blank SKUs break shared-component bundle sync and multi-location transfers. Once standardized, connect StockGuard ($0 Sandbox forever) to keep bundles and warehouses synced in real time.',
          featureHighlight:
            'Shared-Component Bundle Sync · Multi-Location Move Restock · $0 Sandbox Forever',
        },
      });
    }

    // Track existing SKU counts first to detect duplicate Current SKUs
    const existingSkuCounts = new Map<string, number>();
    for (const row of parsed.rows) {
      const curr = getCell(row, parsed.headers, ['Current SKU', 'Variant SKU', 'SKU']);
      if (curr) {
        const key = curr.toUpperCase();
        existingSkuCounts.set(key, (existingSkuCounts.get(key) ?? 0) + 1);
      }
    }

    const usedGeneratedSkus = new Set<string>();
    const issues: DiagnosticIssue[] = [];
    const outputRows: Record<string, string>[] = [];
    const previewRows: (string | number)[][] = [];

    let missingOrMessyCount = 0;
    let duplicateCurrentCount = 0;
    let collisionResolvedCount = 0;
    let changedCount = 0;

    for (let idx = 0; idx < parsed.rows.length; idx++) {
      const row = parsed.rows[idx];
      const handle = getCell(row, parsed.headers, ['Handle', 'Product Handle']);
      const title = getCell(row, parsed.headers, ['Title', 'Product Title']);
      const category = getCell(row, parsed.headers, [
        'Category',
        'Product Category',
        'Type',
        'Product Type',
      ]);
      const opt1Raw = getCell(row, parsed.headers, ['Option1 Value', 'Option1']);
      const opt2Raw = getCell(row, parsed.headers, ['Option2 Value', 'Option2']);
      const currentSku = getCell(row, parsed.headers, ['Current SKU', 'Variant SKU', 'SKU']);

      const catSource = sanitizeAlnumUpper(category) || sanitizeAlnumUpper(title || handle);
      const cat3 = (catSource || 'GEN').slice(0, 3);

      const opt1Clean =
        opt1Raw.trim().toLowerCase() === 'default title' ? 'STD' : sanitizeAlnumUpper(opt1Raw);
      const opt2Clean =
        opt2Raw.trim().toLowerCase() === 'default title' ? '' : sanitizeAlnumUpper(opt2Raw);

      const segments = [prefix, cat3];
      if (opt1Clean) {
        segments.push(opt1Clean);
      } else if (!opt2Clean) {
        segments.push('STD');
      }
      if (opt2Clean) {
        segments.push(opt2Clean);
      }

      const baseSku = segments.join(sep);
      let finalSku = baseSku;
      let hadCollision = false;

      if (usedGeneratedSkus.has(finalSku)) {
        hadCollision = true;
        collisionResolvedCount++;
        let counter = 2;
        while (usedGeneratedSkus.has(`${baseSku}${sep}${String(counter).padStart(2, '0')}`)) {
          counter++;
        }
        finalSku = `${baseSku}${sep}${String(counter).padStart(2, '0')}`;
      }
      usedGeneratedSkus.add(finalSku);

      const rowScope = handle || title || `Row ${idx + 2}`;
      const statusNotes: string[] = [];

      if (!currentSku) {
        missingOrMessyCount++;
        statusNotes.push('Missing SKU Generated');
        issues.push({
          severity: 'warning',
          itemKey: finalSku,
          scope: rowScope,
          issue: 'Variant has a blank Current SKU.',
          impact:
            '3PL pick-and-pack scanners, accounting exports, and bundle apps cannot identify blank SKUs.',
          fixApplied: `Generated deterministic SKU "${finalSku}".`,
        });
      } else {
        const isDuplicateCurrent = (existingSkuCounts.get(currentSku.toUpperCase()) ?? 0) > 1;
        const isMessyCurrent = !/^[A-Z0-9_-]+$/.test(currentSku);

        if (isDuplicateCurrent) {
          duplicateCurrentCount++;
          statusNotes.push('Duplicate Source SKU');
          issues.push({
            severity: 'critical',
            itemKey: currentSku,
            scope: rowScope,
            issue: `Current SKU "${currentSku}" is duplicated across multiple variants.`,
            impact:
              'Duplicate SKUs cause inventory sync tools to overwrite the wrong product and warehouse teams to ship wrong items.',
            fixApplied: `Assigned unique SKU "${finalSku}".`,
          });
        }

        if (isMessyCurrent) {
          missingOrMessyCount++;
          statusNotes.push('Messy Format Cleaned');
          issues.push({
            severity: 'warning',
            itemKey: currentSku,
            scope: rowScope,
            issue: `Current SKU "${currentSku}" contains spaces, lowercase letters, or special characters.`,
            impact:
              'Special characters and spaces break barcode label templates, ERP connectors, and URL queries.',
            fixApplied: `Standardized to "${finalSku}".`,
          });
        }
      }

      if (hadCollision) {
        statusNotes.push('Collision Disambiguated');
        issues.push({
          severity: 'info',
          itemKey: finalSku,
          scope: rowScope,
          issue: `Base code "${baseSku}" matched an earlier variant.`,
          impact: 'Without a counter suffix, two distinct products would share an identical SKU.',
          fixApplied: `Appended deterministic counter to guarantee uniqueness ("${finalSku}").`,
        });
      }

      if (currentSku !== finalSku) {
        changedCount++;
      }

      const statusLabel =
        statusNotes.length > 0
          ? statusNotes.join(' · ')
          : currentSku === finalSku
            ? 'Already Compliant'
            : 'Standardized';

      outputRows.push({
        Handle: handle,
        Title: title,
        Category: category,
        'Option1 Value': opt1Raw,
        'Option2 Value': opt2Raw,
        'Variant SKU': finalSku,
        'Previous SKU': currentSku,
        'SKU Status': statusLabel,
      });

      if (previewRows.length < MAX_PREVIEW_ROWS) {
        previewRows.push([
          title || handle || `Row ${idx + 2}`,
          currentSku || '(blank)',
          finalSku,
          statusLabel,
        ]);
      }
    }

    const riskLevel = deriveRiskLevel(issues);
    const totalRows = parsed.rows.length;

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'Variants Processed',
        value: formatNumber(totalRows),
        subtext: `${formatNumber(changedCount)} SKUs updated`,
        tone: 'neutral',
      },
      {
        label: 'Duplicate Source SKUs',
        value: formatNumber(duplicateCurrentCount),
        subtext: 'Colliding SKUs in input CSV',
        tone: duplicateCurrentCount > 0 ? 'danger' : 'success',
      },
      {
        label: 'Missing / Messy SKUs',
        value: formatNumber(missingOrMessyCount),
        subtext: 'Blanks, spaces, or invalid symbols',
        tone: missingOrMessyCount > 0 ? 'warning' : 'success',
      },
      {
        label: 'Unique Output SKUs',
        value: formatNumber(usedGeneratedSkus.size),
        subtext: `${formatNumber(collisionResolvedCount)} pattern collisions numbered`,
        tone: 'success',
      },
    ];

    const headline =
      riskLevel === 'healthy'
        ? `All ${formatNumber(totalRows)} SKUs are unique and compliant`
        : `Standardized ${formatNumber(totalRows)} variants into 100% unique ${prefix}${sep}CAT3 SKUs`;

    const summary =
      riskLevel === 'healthy'
        ? `Zero blank, messy, or duplicate SKUs found across ${formatNumber(totalRows)} variants.`
        : `Detected ${formatNumber(duplicateCurrentCount)} duplicate source SKUs and ${formatNumber(missingOrMessyCount)} missing/messy SKUs; generated ${formatNumber(usedGeneratedSkus.size)} conflict-free codes.`;

    return {
      riskLevel,
      headline,
      summary,
      summaryMetrics,
      issues: capIssues(issues),
      tablePreview: {
        title: 'Standardized SKU Mapping Preview',
        headers: ['Product', 'Previous SKU', 'Generated SKU', 'Audit Status'],
        rows: previewRows,
      },
      downloadableCsv: {
        filename: 'shopify-standardized-skus.csv',
        buttonLabel: 'Download Standardized SKU CSV',
        content: stringifyCsv(outHeaders, outputRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook: {
        riskBadge: 'Bundle & Warehouse Sync',
        headline: 'Turn clean SKUs into real-time bundle & multi-location inventory control',
        body: 'Standardized SKUs let you map parent bundles to component SKUs cleanly. StockGuard syncs shared-component bundle stock in real time, adjusts Multi-Location Move Restock, and guards against bad CSVs with a $0 Sandbox Plan Forever.',
        featureHighlight:
          'Shared-Component Bundle Sync · Multi-Location Move Restock · Starter $19 / Growth $39 / Pro $79/mo',
      },
    };
  },
  seo: {
    painPointHeadline: 'Why Missing and Duplicate Shopify SKUs Break Fulfillment, Bundles, and 3PL Syncs',
    painPointParagraphs: [
      'Early-stage Shopify stores frequently start with blank SKUs, supplier-specific part numbers, or ad-hoc codes containing spaces, slashes, and lowercase text. As soon as you add a second warehouse, adopt a 3PL, or launch product bundles, inconsistent SKUs cause pickers to ship wrong variants and inventory sync connectors to update the wrong record.',
      'Even more dangerous are silent SKU collisions. When two products share an identical Current SKU—often created when a merchant duplicates a Shopify product and forgets to rename the variant SKU—inventory apps either crash or cross-contaminate stock counts between unrelated items.',
      'This generator applies a deterministic PREFIX-CAT3-OPT1-OPT2 taxonomy across your entire Shopify catalog in seconds. It strips special characters, converts every segment to uppercase alphanumeric characters, automatically appends collision counters (-02, -03) if two variants share attributes, and exports a clean import-ready CSV.',
    ],
    howToSteps: [
      {
        title: 'Export Your Variant Catalog',
        description:
          'Export your Shopify Products CSV containing Handle, Title, Category (or Product Type), Option1/Option2 Values, and Current SKU.',
      },
      {
        title: 'Set Your Brand Prefix & Separator',
        description:
          'Enter a short 2–4 character brand code (e.g., SG) and pick either hyphen (-) or underscore (_) separators to match your ERP or label printer.',
      },
      {
        title: 'Audit Duplicate & Messy Source SKUs',
        description:
          'Review flagged blank SKUs, duplicate SKUs, and special-character anomalies in the diagnostic report before changing live product data.',
      },
      {
        title: 'Download & Re-Import Clean Variant SKUs',
        description:
          'Download the standardized CSV (with Previous SKU preserved for warehouse cross-referencing) and import the updated Variant SKU column into Shopify.',
      },
    ],
    technicalNotes: [
      'Deterministic token construction follows PREFIX-CAT3-OPT1-OPT2: brand prefix + first 3 alphanumeric characters of Category (falling back to Title) + sanitized Option1 and Option2 values.',
      'Diacritics (é, ü, ñ) are transliterated to ASCII equivalents and all spaces, punctuation, and symbols are stripped before uppercasing.',
      'Global uniqueness is guaranteed using a collision counter (-02, -03, or _02, _03 matching your chosen separator) whenever two products produce the same base token.',
      'Shopify Default Title single-variant products automatically map Option1 to STD so codes remain compact and scannable on thermal warehouse labels.',
    ],
    faqs: [
      {
        question: 'Will changing SKUs break existing Shopify product URLs or order history?',
        answer:
          'No. Changing Variant SKU never modifies your product Handle or SEO URL. Historical orders retain the SKU snapshot from checkout time, though you should archive the Previous SKU column for accounting and 3PL warehouse mapping.',
      },
      {
        question: 'What happens if two different shirts share the same Category, Color, and Size?',
        answer:
          'Our uniqueness engine tracks every generated code in memory and automatically appends a sequential collision counter (-02, -03, etc.) to subsequent matches so two distinct variants never share a SKU.',
      },
      {
        question: 'Should I use hyphens (-) or underscores (_) in Shopify SKUs?',
        answer:
          'Hyphens (-) are generally preferred because they remain unambiguous when underlined in printed packing slips and scan cleanly across Code-128 barcode fonts, though underscores (_) work well if your ERP reserves hyphens for internal fields.',
      },
      {
        question: 'How long can a Shopify SKU be?',
        answer:
          'Shopify supports SKUs up to 255 characters, but keeping SKUs under 24–32 uppercase alphanumeric characters improves 4x6 thermal label readability and prevents truncation in third-party shipping software.',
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
      'best SKU naming convention Shopify',
      'Shopify duplicate SKU generator bulk',
      'how to standardize messy Shopify SKUs',
      '3PL requires unique SKUs Shopify export',
    ],
    threadArchetype:
      'Merchant is scaling to a 3PL or launching bundles and realizes half their catalog has missing, messy, or duplicate SKUs.',
    replyTemplate: [
      'Before hooking up a 3PL or bundle sync, the cleanest rule of thumb is a deterministic uppercase alphanumeric format like `BRAND-CAT3-OPT1-OPT2` (no spaces, slashes, or special symbols that choke barcode scanners).',
      '',
      `If you want to generate them in bulk from your Shopify CSV while auto-detecting duplicate source SKUs and resolving collisions with \`-02\`/\`-03\`, you can run it locally here: ${SITE_URL}/tools/shopify-sku-naming-convention-generator/`,
      '',
      'Once your SKUs are unique, you can also test bundle/component syncs risk-free using StockGuard’s $0 Sandbox plan before making any live store writes.',
    ].join('\n'),
  },
};

// ============================================================================
// TOOL 29: Shopify Shipping Weight Unit Converter & Reconciler
// ============================================================================
const shippingWeightUnitConverter: ToolDefinition = {
  slug: 'shopify-shipping-weight-unit-converter',
  category: 'catalog-compliance',
  shortName: 'Weight Unit Converter',
  title: 'Shopify Shipping Weight Unit Converter & Grams Reconciler',
  seoTitle: 'Free Shopify Shipping Weight Unit Converter & Variant Grams Fixer | StockGuard',
  metaDescription:
    'Normalize non-standard weight units (lbs, ounces, kgs -> lb/oz/kg/g), convert accurately between g/kg/lb/oz, reconcile Variant Grams discrepancies, and catch 0-weight shippable items.',
  h1: 'Shopify Shipping Weight Unit Converter & Reconciler',
  subtitle:
    'Standardize unit labels, convert catalog weights accurately to lb, oz, kg, or g, reconcile Variant Grams mismatches, and flag $0 shipping traps on shippable SKUs.',
  badge: 'Exact Avoirdupois Math',
  sampleButtonLabel: 'Load Sample Faulty Weight CSV',
  inputs: [
    {
      id: 'weightCsv',
      label: 'Shopify Variant Weight CSV',
      type: 'csv',
      rows: 8,
      placeholder:
        'Handle,SKU,Variant Grams,Variant Weight,Variant Weight Unit,Variant Requires Shipping\ncotton-tee,SG-TEE-01,227,0.5,lb,true',
      helperText:
        'Columns: Handle, SKU, Variant Grams, Variant Weight, Variant Weight Unit, Variant Requires Shipping.',
    },
    {
      id: 'targetUnit',
      label: 'Target Shopify Weight Unit',
      type: 'select',
      defaultValue: 'lb',
      options: [
        { value: 'lb', label: 'Pounds (lb)' },
        { value: 'oz', label: 'Ounces (oz)' },
        { value: 'kg', label: 'Kilograms (kg)' },
        { value: 'g', label: 'Grams (g)' },
      ],
    },
  ],
  sampleData: {
    weightCsv: [
      'Handle,SKU,Variant Grams,Variant Weight,Variant Weight Unit,Variant Requires Shipping',
      'steel-tumbler,SG-DRI-TMB-20,500,2,lbs,true',
      'espresso-beans-bag,SG-COF-ESP-01,340,12,ounces,true',
      'kettlebell-cast,SG-FIT-KTB-10,10000,10,kgs,true',
      'linen-tote,SG-BAG-LIN-01,250,250,grams,true',
      'ceramic-vase,SG-HOM-VAS-01,0,0,lb,true',
      'ebook-brewing-guide,SG-DIG-EBK-01,0,0,g,false',
      'mystery-candle,SG-HOM-CND-01,400,14,oz,TRUE',
    ].join('\n'),
    targetUnit: 'lb',
  },
  run(values) {
    const rawCsv = String(values.weightCsv ?? '');
    const requestedTarget = String(values.targetUnit ?? 'lb').toLowerCase();
    const targetUnit: WeightUnit =
      requestedTarget === 'oz' ||
      requestedTarget === 'kg' ||
      requestedTarget === 'g' ||
      requestedTarget === 'lb'
        ? requestedTarget
        : 'lb';

    const parsed = parseCsv(rawCsv);
    const outHeaders = [
      'Handle',
      'SKU',
      'Variant Grams',
      'Variant Weight',
      'Variant Weight Unit',
      'Variant Requires Shipping',
      'Weight Audit Status',
    ];

    if (parsed.rows.length === 0) {
      return buildEmptyCsvResult({
        toolLabel: 'Shipping Weight Unit Converter',
        headers: outHeaders,
        filename: `shopify-weights-${targetUnit}.csv`,
        buttonLabel: `Download Reconciled CSV (${targetUnit})`,
        metricLabels: [
          'Variants Audited',
          'Units Normalized',
          'Grams Mismatches Fixed',
          '0-Weight Shippable Alerts',
        ],
        stockGuardHook: {
          riskBadge: 'Catalog & Fulfillment Integrity',
          headline: 'Prevent silent checkout margin leaks & fulfillment sync surprises',
          body: 'Bad CSV edits don’t just break shipping weights—they wipe out inventory too. Guard your store with StockGuard’s $0 Sandbox Plan Forever, 20% Zero-Out Circuit Breaker, and 1-Click Rollback.',
          featureHighlight:
            'Free $0 Sandbox Plan Forever · 20% Zero-Out Circuit Breaker · Starter $19 / Growth $39 / Pro $79/mo',
        },
      });
    }

    const issues: DiagnosticIssue[] = [];
    const outputRows: Record<string, string | number>[] = [];
    const previewRows: (string | number)[][] = [];

    let normalizedUnitCount = 0;
    let gramsMismatchCount = 0;
    let zeroWeightShippableCount = 0;

    for (let idx = 0; idx < parsed.rows.length; idx++) {
      const row = parsed.rows[idx];
      const handle = getCell(row, parsed.headers, ['Handle', 'Product Handle']);
      const sku = getCell(row, parsed.headers, ['SKU', 'Variant SKU']);
      const rawGrams = getCell(row, parsed.headers, ['Variant Grams', 'Grams']);
      const rawWeight = getCell(row, parsed.headers, ['Variant Weight', 'Weight']);
      const rawUnit = getCell(row, parsed.headers, ['Variant Weight Unit', 'Weight Unit', 'Unit']);
      const rawRequiresShipping = getCell(row, parsed.headers, [
        'Variant Requires Shipping',
        'Requires Shipping',
      ]);

      const itemKey = sku || handle || `Row ${idx + 2}`;
      const requiresShipping = parseShippingFlag(rawRequiresShipping);

      const gramsParsed = parseNumberSafe(rawGrams);
      const weightParsed = parseWeightAndOptionalEmbeddedUnit(rawWeight);

      let sourceUnit = normalizeWeightUnit(rawUnit) ?? weightParsed.embeddedUnit;
      const hadNonStandardLabel =
        Boolean(rawUnit.trim()) &&
        sourceUnit !== null &&
        rawUnit.trim().toLowerCase() !== sourceUnit;
      const hadUnknownUnit = Boolean(rawUnit.trim()) && sourceUnit === null;

      if (hadUnknownUnit) {
        issues.push({
          severity: 'critical',
          itemKey,
          scope: handle || undefined,
          issue: `Unrecognized Variant Weight Unit "${rawUnit}".`,
          impact: 'Shopify CSV import rejects any unit other than g, kg, lb, or oz.',
          fixApplied:
            gramsParsed.value !== null && gramsParsed.value > 0
              ? `Fell back to Variant Grams (${gramsParsed.value}g) and converted to ${targetUnit}.`
              : 'Enter a valid Shopify unit (g, kg, lb, or oz).',
        });
      } else if (hadNonStandardLabel && sourceUnit) {
        normalizedUnitCount++;
        issues.push({
          severity: 'warning',
          itemKey,
          scope: handle || undefined,
          issue: `Non-standard weight unit label "${rawUnit}" (Shopify requires "${sourceUnit}").`,
          impact: 'Supplier CSV labels like "lbs", "ounces", or "kgs" fail Shopify validation.',
          fixApplied: `Normalized "${rawUnit}" -> "${sourceUnit}" and converted to ${targetUnit}.`,
        });
      }

      if (gramsParsed.isNegative || weightParsed.isNegative) {
        issues.push({
          severity: 'critical',
          itemKey,
          scope: handle || undefined,
          issue: 'Negative shipping weight detected.',
          impact: 'Carrier rate APIs (UPS/FedEx/USPS) reject negative weights at checkout.',
          fixApplied: 'Set weight to positive physical value or 0 for non-shippable digital SKUs.',
        });
      }

      let canonicalGrams = 0;
      const statusNotes: string[] = [];

      const validWeight =
        weightParsed.value !== null && weightParsed.value >= 0 ? weightParsed.value : null;
      const validGrams =
        gramsParsed.value !== null && gramsParsed.value >= 0 ? gramsParsed.value : null;

      if (validWeight !== null && validWeight > 0 && sourceUnit) {
        canonicalGrams = validWeight * GRAMS_PER_UNIT[sourceUnit];
        if (validGrams !== null) {
          const tolerance = Math.max(2, canonicalGrams * 0.02);
          if (Math.abs(validGrams - canonicalGrams) > tolerance) {
            gramsMismatchCount++;
            statusNotes.push('Reconciled Grams');
            const expectedGrams = Math.round(canonicalGrams);
            issues.push({
              severity: 'warning',
              itemKey,
              scope: handle || undefined,
              issue: `Variant Grams (${validGrams}g) does not match ${validWeight} ${sourceUnit} (${expectedGrams}g).`,
              impact:
                'Shopify uses Variant Grams for live carrier shipping calculations, causing rate undercharging or import conflicts.',
              fixApplied: `Updated Variant Grams from ${validGrams}g to ${expectedGrams}g.`,
            });
          }
        }
      } else if (validGrams !== null && validGrams > 0) {
        canonicalGrams = validGrams;
        if (!sourceUnit) {
          sourceUnit = 'g';
        }
        if (validWeight === null || validWeight === 0) {
          gramsMismatchCount++;
          statusNotes.push('Derived from Grams');
          issues.push({
            severity: 'warning',
            itemKey,
            scope: handle || undefined,
            issue: `Variant Weight was missing/0 while Variant Grams was ${validGrams}g.`,
            impact: 'Incomplete weight columns can overwrite accurate grams during partial CSV edits.',
            fixApplied: `Populated ${targetUnit} weight from ${validGrams}g.`,
          });
        }
      }

      if (canonicalGrams <= 0 && requiresShipping) {
        zeroWeightShippableCount++;
        statusNotes.push('0-Weight Shippable');
        issues.push({
          severity: 'critical',
          itemKey,
          scope: handle || undefined,
          issue: 'Shippable variant has 0 or missing weight.',
          impact:
            'Weight-based shipping tiers and carrier-calculated rates will quote $0.00 or fail at checkout, leaking shipping margin.',
          fixApplied:
            'Measure packaged product weight (including box/mailer) and update before import.',
        });
      }

      if (hadNonStandardLabel) statusNotes.push(`Unit ${rawUnit}->${targetUnit}`);
      else if (sourceUnit && sourceUnit !== targetUnit && canonicalGrams > 0) {
        statusNotes.push(`Converted ${sourceUnit}->${targetUnit}`);
      }

      const outGrams =
        canonicalGrams > 0 && canonicalGrams < 1
          ? Number(canonicalGrams.toFixed(2))
          : Math.round(canonicalGrams);
      const outWeight = formatConvertedWeight(
        canonicalGrams / GRAMS_PER_UNIT[targetUnit],
        targetUnit,
      );
      const statusText = statusNotes.length > 0 ? statusNotes.join(' · ') : 'Valid';

      outputRows.push({
        Handle: handle,
        SKU: sku,
        'Variant Grams': outGrams,
        'Variant Weight': outWeight,
        'Variant Weight Unit': targetUnit,
        'Variant Requires Shipping': requiresShipping ? 'true' : 'false',
        'Weight Audit Status': statusText,
      });

      if (previewRows.length < MAX_PREVIEW_ROWS) {
        previewRows.push([
          itemKey,
          `${rawWeight || '0'} ${rawUnit || '(none)'} (${rawGrams || '0'}g)`,
          `${outWeight} ${targetUnit} (${outGrams}g)`,
          requiresShipping ? 'Yes' : 'Digital',
          statusText,
        ]);
      }
    }

    const totalRows = parsed.rows.length;
    const riskLevel = deriveRiskLevel(issues);

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'Variants Audited',
        value: formatNumber(totalRows),
        subtext: `Target unit: ${targetUnit}`,
        tone: 'neutral',
      },
      {
        label: 'Units Normalized',
        value: formatNumber(normalizedUnitCount),
        subtext: 'Fixed lbs/ounces/kgs/grams labels',
        tone: normalizedUnitCount > 0 ? 'warning' : 'success',
      },
      {
        label: 'Grams Mismatches Fixed',
        value: formatNumber(gramsMismatchCount),
        subtext: 'Reconciled Variant Grams vs Weight',
        tone: gramsMismatchCount > 0 ? 'warning' : 'success',
      },
      {
        label: '0-Weight Shippable Alerts',
        value: formatNumber(zeroWeightShippableCount),
        subtext: 'Shipping margin leak risks',
        tone: zeroWeightShippableCount > 0 ? 'danger' : 'success',
      },
    ];

    const headline =
      riskLevel === 'healthy'
        ? `All ${formatNumber(totalRows)} weights converted cleanly to ${targetUnit}`
        : `${formatNumber(issues.length)} shipping weight issue${issues.length === 1 ? '' : 's'} flagged across ${formatNumber(totalRows)} variants`;

    const summary =
      riskLevel === 'healthy'
        ? `Variant Grams and Variant Weight are fully synchronized in ${targetUnit} with zero shippable 0-weight items.`
        : `Normalized ${formatNumber(normalizedUnitCount)} non-standard unit labels, reconciled ${formatNumber(gramsMismatchCount)} Variant Grams mismatches, and flagged ${formatNumber(zeroWeightShippableCount)} shippable SKUs with zero weight.`;

    return {
      riskLevel,
      headline,
      summary,
      summaryMetrics,
      issues: capIssues(issues),
      tablePreview: {
        title: `Reconciled Shipping Weights (${targetUnit})`,
        headers: ['SKU / Key', 'Original Weight', `Converted (${targetUnit})`, 'Shippable', 'Status'],
        rows: previewRows,
      },
      downloadableCsv: {
        filename: `shopify-weights-${targetUnit}.csv`,
        buttonLabel: `Download Reconciled CSV (${targetUnit})`,
        content: stringifyCsv(outHeaders, outputRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook: {
        riskBadge: 'Catalog & Inventory Safeguards',
        headline: 'Don’t stop at shipping weights—protect your live inventory from bad CSV imports',
        body: 'Just as a 0-weight SKU silently gives away free shipping, a blank stock cell silently zeroes out inventory. Test every supplier feed in StockGuard’s $0 Sandbox Plan Forever with the 20% Zero-Out Circuit Breaker.',
        featureHighlight:
          'Free $0 Sandbox Plan Forever · 20% Zero-Out Circuit Breaker · Starter $19 / Growth $39 / Pro $79/mo',
      },
    };
  },
  seo: {
    painPointHeadline: 'Why Unreconciled Variant Grams and Non-Standard Units Trigger $0 Shipping Rates',
    painPointParagraphs: [
      'Shopify stores product weights using two coupled fields in its CSV schema: Variant Grams (which powers carrier-calculated shipping rates at checkout) and Variant Weight + Variant Weight Unit (which controls how weights display in Shopify Admin). When suppliers send spreadsheets labeled "lbs", "ounces", or "kgs", or when merchants edit Variant Weight without recalculating Variant Grams, Shopify either rejects the CSV import or calculates shipping using stale gram values.',
      'Even costlier is the silent 0-weight trap. Physical products imported with 0 weight and Variant Requires Shipping set to true match your lowest $0–1lb shipping tier or cause USPS/UPS live rate APIs to return errors or $0.00 shipping quotes—eroding margin on every order.',
      'This converter normalizes all non-standard supplier labels to Shopify-accepted units (g, kg, lb, oz), applies exact international avoirdupois factors (453.59237g per lb, 28.349523125g per oz), reconciles discrepancies between Variant Grams and Variant Weight, and catches shippable 0-weight variants before upload.',
    ],
    howToSteps: [
      {
        title: 'Export Variant Weight Columns',
        description:
          'Include Handle, SKU, Variant Grams, Variant Weight, Variant Weight Unit, and Variant Requires Shipping in your Shopify or supplier CSV.',
      },
      {
        title: 'Select Your Target Store Unit',
        description:
          'Pick Pounds (lb), Ounces (oz), Kilograms (kg), or Grams (g) to unify your catalog for your primary fulfillment carrier.',
      },
      {
        title: 'Inspect Mismatches & 0-Weight Risks',
        description:
          'Review flagged Variant Grams discrepancies, invalid supplier unit labels, and shippable SKUs currently set to zero weight.',
      },
      {
        title: 'Export & Import Reconciled CSV',
        description:
          'Download your normalized CSV where Variant Grams and Variant Weight match mathematically in your chosen unit.',
      },
    ],
    technicalNotes: [
      'Uses exact international avoirdupois conversion standards: 1 lb = 453.59237 g, 1 oz = 28.349523125 g (1/16 lb), and 1 kg = 1,000 g.',
      'Normalizes common supplier aliases including lbs, pound(s), ozs, ounce(s), gm(s), gram(s), kilo(s), and kgs into Shopify-valid g, kg, lb, or oz.',
      'Reconciles discrepancies exceeding 2% (and >2g) by updating Variant Grams to match Variant Weight × Unit, or deriving Variant Weight when only Variant Grams is populated.',
      'Non-shippable digital products (Variant Requires Shipping = false) are intentionally exempted from 0-weight alerts.',
    ],
    faqs: [
      {
        question: 'Why does Shopify have both Variant Grams and Variant Weight in its CSV?',
        answer:
          'Shopify historically stored all variant weights internally in grams (Variant Grams) while rendering Variant Weight and Variant Weight Unit in the Admin UI. Keeping both synchronized prevents carrier-rate surprises on import.',
      },
      {
        question: 'Which weight units are accepted by Shopify CSV import?',
        answer:
          'Shopify strictly accepts lowercase g, kg, lb, or oz. Values such as "lbs", "ounces", "grams", or "LB" can fail validation or be ignored.',
      },
      {
        question: 'How does the tool handle digital products with 0 weight?',
        answer:
          'If Variant Requires Shipping is false (or 0/no), a 0 weight is completely expected and will not raise a warning. Only physical shippable items with 0 or missing weight trigger a Critical alert.',
      },
      {
        question: 'Should I measure net product weight or packaged shipping weight?',
        answer:
          'Always enter packaged weight (product + mailer/box + dunnage) in Shopify so carrier-calculated shipping rates at checkout cover your actual parcel label cost.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums',
      'r/smallbusiness',
      'Shopify Shipping & Fulfillment Groups',
    ],
    searchTriggers: [
      'Shopify CSV invalid weight unit lbs',
      'Shopify Variant Grams not matching Variant Weight',
      'convert Shopify product weights kg to lb bulk',
      'Shopify 0 weight free shipping bug',
    ],
    threadArchetype:
      'Merchant imported a supplier CSV with "lbs" or "ounces", or customers are getting undercharged on shipping due to mismatched Variant Grams.',
    replyTemplate: [
      'Shopify CSVs are strict: `Variant Weight Unit` only accepts `g`, `kg`, `lb`, or `oz` (not `lbs` or `ounces`), and carrier shipping rates rely on `Variant Grams` staying in sync with `Variant Weight`.',
      '',
      `You can drop your CSV into this free client-side converter to normalize unit labels, convert to your target unit using exact avoirdupois math, reconcile ` +
        '`Variant Grams`' +
        `, and catch 0-weight shippable items: ${SITE_URL}/tools/shopify-shipping-weight-unit-converter/`,
      '',
      'Side note: if you run regular supplier CSV imports, StockGuard has a free $0 Sandbox mode that dry-runs updates and blocks accidental zero-outs before they hit live checkout.',
    ].join('\n'),
  },
};

// ============================================================================
// TOOL 30: Shopify Image URL Broken Link & Syntax Checker
// ============================================================================
const imageUrlSyntaxChecker: ToolDefinition = {
  slug: 'shopify-image-url-broken-link-syntax-checker',
  category: 'catalog-compliance',
  shortName: 'Image URL Checker',
  title: 'Shopify Image URL Broken Link, Drive/Dropbox & Alt Text Fixer',
  seoTitle: 'Free Shopify Image URL Syntax Checker, HTTPS & Google Drive Fixer | StockGuard',
  metaDescription:
    'Validate Shopify Image Src & Variant Image URLs before CSV import. Upgrade http:// to https://, encode spaces (%20), convert Google Drive & Dropbox share links, and fill missing Alt Text.',
  h1: 'Shopify Image URL Syntax & CDN Link Fixer',
  subtitle:
    'Catch broken image imports before uploading to Shopify: auto-upgrade http:// to https://, encode spaces, convert Google Drive & Dropbox HTML share URLs, and backfill Alt Text.',
  badge: 'HTTPS + Drive/Dropbox Repair',
  sampleButtonLabel: 'Load Sample Broken Image CSV',
  inputs: [
    {
      id: 'imageCsv',
      label: 'Shopify Product Image CSV',
      type: 'csv',
      rows: 8,
      placeholder:
        'Handle,Title,Variant SKU,Image Src,Variant Image,Image Alt Text\ncanvas-tote,Canvas Tote,SG-BAG-01,https://cdn.example.com/tote.jpg,,Canvas Tote',
      helperText:
        'Columns: Handle, Title, Variant SKU, Image Src, Variant Image, Image Alt Text.',
    },
    {
      id: 'autoUpgradeHttps',
      label: 'Auto-Repair Mode',
      type: 'select',
      defaultValue: 'yes',
      options: [
        { value: 'yes', label: 'Upgrade http:// to https:// & encode spaces' },
        { value: 'audit_only', label: 'Audit only' },
      ],
    },
  ],
  sampleData: {
    imageCsv: [
      'Handle,Title,Variant SKU,Image Src,Variant Image,Image Alt Text',
      'linen-shirt,Washed Linen Shirt,SG-APP-LIN-WHT,http://assets.brandcdn.com/products/linen shirt white.jpg,,',
      'ceramic-mug,Handcrafted Ceramic Mug,SG-DRI-MUG-01,https://drive.google.com/file/d/1AbC_xYz987654321/view?usp=sharing,,Handcrafted Ceramic Mug',
      'leather-belt,Full-Grain Leather Belt,SG-ACC-BLT-BRN,https://www.dropbox.com/s/k9x8y7z6/belt-brown.jpg?dl=0,https://cdn.brandcdn.com/belt-variant.webp,',
      'bamboo-cutlery,Bamboo Travel Cutlery,SG-DRI-CUT-01,C:\\Users\\Design\\Desktop\\cutlery.png,,Bamboo Travel Cutlery',
      'cotton-cap,Organic Cotton Cap,SG-ACC-CAP-NVY,https://localhost/images/cap.jpg,https://cdn.brandcdn.com/cap-gallery,Organic Cotton Cap',
      'wool-beanie,Merino Ribbed Beanie,SG-APP-BNE-GRY,https://cdn.shopify.com/s/files/1/0001/beanie.jpg?v=1700000000,,Merino Ribbed Beanie',
    ].join('\n'),
    autoUpgradeHttps: 'yes',
  },
  run(values) {
    const rawCsv = String(values.imageCsv ?? '');
    const autoRepair = String(values.autoUpgradeHttps ?? 'yes') !== 'audit_only';
    const parsed = parseCsv(rawCsv);
    const outHeaders = [
      'Handle',
      'Title',
      'Variant SKU',
      'Image Src',
      'Variant Image',
      'Image Alt Text',
      'Link Audit Status',
    ];

    if (parsed.rows.length === 0) {
      return buildEmptyCsvResult({
        toolLabel: 'Image URL Syntax Checker',
        headers: outHeaders,
        filename: 'shopify-repaired-images.csv',
        buttonLabel: 'Download Repaired Image CSV',
        metricLabels: [
          'Rows Audited',
          'URLs Auto-Repaired',
          'Alt Texts Filled',
          'Broken / Unfetchable URLs',
        ],
        stockGuardHook: {
          riskBadge: 'Zero-Downtime Catalog Ops',
          headline: 'Prevent broken CSV imports across images, SKUs, and live inventory',
          body: 'Fixing image URLs keeps your storefront visual—protecting stock levels keeps revenue flowing. StockGuard previews supplier CSV changes in a $0 Sandbox Plan Forever with 1-Click Rollback.',
          featureHighlight:
            'Free $0 Sandbox Plan Forever · 1-Click Rollback & Zero-Write Uninstall · Starter $19 / Growth $39 / Pro $79/mo',
        },
      });
    }

    const issues: DiagnosticIssue[] = [];
    const outputRows: Record<string, string>[] = [];
    const previewRows: (string | number)[][] = [];

    let urlsChecked = 0;
    let urlsRepaired = 0;
    let repairableUrls = 0;
    let altTextFilled = 0;
    let missingAltCount = 0;
    let criticalBrokenCount = 0;

    for (let idx = 0; idx < parsed.rows.length; idx++) {
      const row = parsed.rows[idx];
      const handle = getCell(row, parsed.headers, ['Handle', 'Product Handle']);
      const title = getCell(row, parsed.headers, ['Title', 'Product Title']);
      const sku = getCell(row, parsed.headers, ['Variant SKU', 'SKU']);
      const rawSrc = getCell(row, parsed.headers, ['Image Src', 'Image URL']);
      const rawVariantImg = getCell(row, parsed.headers, ['Variant Image', 'Variant Image URL']);
      const rawAlt = getCell(row, parsed.headers, ['Image Alt Text', 'Alt Text']);

      const itemKey = sku || handle || `Row ${idx + 2}`;
      const rowStatuses: string[] = [];

      let finalSrc = rawSrc;
      let finalVariantImg = rawVariantImg;
      let finalAlt = rawAlt;

      if (!rawSrc && !rawVariantImg) {
        rowStatuses.push('Missing Image URL');
        issues.push({
          severity: 'warning',
          itemKey,
          scope: handle || undefined,
          issue: 'Both Image Src and Variant Image are blank.',
          impact: 'Products without images lose storefront conversion and fail shopping feed specs.',
          fixApplied: 'Add a public HTTPS product image URL before importing.',
        });
      }

      const urlEntries: { field: 'Image Src' | 'Variant Image'; raw: string }[] = [
        { field: 'Image Src', raw: rawSrc },
        { field: 'Variant Image', raw: rawVariantImg },
      ];
      const repairTags = new Set([
        'HTTP->HTTPS',
        'Encoded spaces',
        'Google Drive share link',
        'Dropbox dl=0->dl=1',
        'Missing scheme',
      ]);

      for (const entry of urlEntries) {
        if (!entry.raw) continue;
        urlsChecked++;
        const res = inspectImageUrl(entry.raw, entry.field, autoRepair);
        if (entry.field === 'Image Src') {
          finalSrc = res.outputUrl;
        } else {
          finalVariantImg = res.outputUrl;
        }
        if (res.outputUrl !== entry.raw) urlsRepaired++;
        if (res.statusTags.some((t) => repairTags.has(t))) {
          repairableUrls++;
        }
        for (const iss of res.issues) {
          if (iss.severity === 'critical') criticalBrokenCount++;
          issues.push({ ...iss, itemKey, scope: handle || undefined });
        }
        rowStatuses.push(...res.statusTags);
      }

      if ((rawSrc || rawVariantImg) && !rawAlt) {
        missingAltCount++;
        const fallbackAlt = title || handle.replace(/-/g, ' ');
        if (autoRepair && fallbackAlt) {
          finalAlt = fallbackAlt;
          altTextFilled++;
        }
        rowStatuses.push(autoRepair && fallbackAlt ? 'Alt Text Filled' : 'Missing Alt Text');
        issues.push({
          severity: 'warning',
          itemKey,
          scope: handle || undefined,
          issue: 'Image Alt Text is blank.',
          impact:
            'Missing alt attributes hurt Google Image Search visibility and ADA/WCAG screen-reader accessibility.',
          fixApplied:
            autoRepair && fallbackAlt
              ? `Auto-filled Image Alt Text from product Title ("${fallbackAlt}").`
              : `Audit only: set Image Alt Text to "${fallbackAlt || 'descriptive product text'}".`,
        });
      }

      const statusLabel = rowStatuses.length > 0 ? rowStatuses.join(' · ') : 'Valid HTTPS Image';

      outputRows.push({
        Handle: handle,
        Title: title,
        'Variant SKU': sku,
        'Image Src': finalSrc,
        'Variant Image': finalVariantImg,
        'Image Alt Text': finalAlt,
        'Link Audit Status': statusLabel,
      });

      if (previewRows.length < MAX_PREVIEW_ROWS) {
        previewRows.push([
          itemKey,
          rawSrc || rawVariantImg || '(blank)',
          finalSrc || finalVariantImg || '(blank)',
          finalAlt || '(blank)',
          statusLabel,
        ]);
      }
    }

    const totalRows = parsed.rows.length;
    const riskLevel = deriveRiskLevel(issues);

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'URLs Inspected',
        value: formatNumber(urlsChecked),
        subtext: `Across ${formatNumber(totalRows)} CSV rows`,
        tone: 'neutral',
      },
      {
        label: autoRepair ? 'URLs Auto-Repaired' : 'Repairable URLs',
        value: formatNumber(autoRepair ? urlsRepaired : repairableUrls),
        subtext: autoRepair ? 'HTTPS, %20, Drive & Dropbox fixes' : 'Switch to auto-upgrade to fix',
        tone: (autoRepair ? urlsRepaired : repairableUrls) > 0 ? 'warning' : 'success',
      },
      {
        label: autoRepair ? 'Alt Texts Filled' : 'Missing Alt Texts',
        value: formatNumber(autoRepair ? altTextFilled : missingAltCount),
        subtext: autoRepair ? 'Backfilled from Product Title' : 'Missing Image Alt Text rows',
        tone: (autoRepair ? altTextFilled : missingAltCount) > 0 ? 'warning' : 'success',
      },
      {
        label: 'Critical Link Failures',
        value: formatNumber(criticalBrokenCount),
        subtext: 'Local paths, HTML links, invalid hosts',
        tone: criticalBrokenCount > 0 ? 'danger' : 'success',
      },
    ];

    const headline =
      riskLevel === 'healthy'
        ? `All ${formatNumber(urlsChecked)} image URLs and alt texts passed syntax checks`
        : `${formatNumber(issues.length)} image URL & SEO issue${issues.length === 1 ? '' : 's'} detected across ${formatNumber(totalRows)} rows`;

    const summary =
      riskLevel === 'healthy'
        ? 'Every Image Src, Variant Image, and Image Alt Text is properly formatted over HTTPS.'
        : autoRepair
          ? `Inspected ${formatNumber(urlsChecked)} URLs: repaired ${formatNumber(urlsRepaired)} image links, filled ${formatNumber(altTextFilled)} missing alt texts, and flagged ${formatNumber(criticalBrokenCount)} critical link failures.`
          : `Audit-only mode flagged ${formatNumber(issues.length)} image link and alt-text issues without modifying your input CSV.`;

    return {
      riskLevel,
      headline,
      summary,
      summaryMetrics,
      issues: capIssues(issues),
      tablePreview: {
        title: 'Image URL & Alt Text Repair Preview',
        headers: ['SKU / Key', 'Original Primary URL', 'Repaired Primary URL', 'Alt Text', 'Status'],
        rows: previewRows,
      },
      downloadableCsv: {
        filename: 'shopify-repaired-images.csv',
        buttonLabel: 'Download Repaired Image CSV',
        content: stringifyCsv(outHeaders, outputRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook: {
        riskBadge: 'Safe Catalog & Stock Operations',
        headline: 'Broken image CSVs waste time—broken inventory CSVs lose revenue',
        body: 'Protect your live catalog beyond media links. StockGuard dry-runs every inventory sync in a $0 Sandbox Plan Forever, blocks accidental wipeouts with the 20% Zero-Out Circuit Breaker, and keeps 1-Click Rollback ready.',
        featureHighlight:
          'Free $0 Sandbox Plan Forever · 20% Zero-Out Circuit Breaker · 1-Click Rollback & Zero-Write Uninstall',
      },
    };
  },
  seo: {
    painPointHeadline: 'Why Google Drive, Dropbox dl=0, and Space-Filled URLs Fail Shopify CSV Image Imports',
    painPointParagraphs: [
      'One of the most common frustrations during Shopify catalog migrations is seeing "Image failed to download" across hundreds of products. Suppliers frequently paste Google Drive share URLs (drive.google.com/file/d/.../view), Dropbox preview links ending in ?dl=0, local desktop paths (C:\\Users\\...), or filenames containing raw spaces.',
      'Google Drive and Dropbox preview URLs actually return an HTML webpage—not raw JPEG or PNG binary bytes—so Shopify’s image ingestion servers silently skip or abort the row. Meanwhile, legacy http:// URLs trigger mixed-content security warnings and fail Google Shopping feed checks.',
      'This tool parses every Image Src and Variant Image column locally, rewrites Google Drive share views to direct uc?export=view links, flips Dropbox dl=0 to dl=1, upgrades http:// to https://, percent-encodes raw spaces (%20), catches non-public hosts, and automatically populates blank Image Alt Text from product titles.',
    ],
    howToSteps: [
      {
        title: 'Paste Your Shopify Product Image CSV',
        description:
          'Export Handle, Title, Variant SKU, Image Src, Variant Image, and Image Alt Text from Shopify or your supplier spreadsheet.',
      },
      {
        title: 'Select Repair vs. Audit Mode',
        description:
          'Choose auto-repair to rewrite HTTPS, spaces, Drive/Dropbox links, and missing alt text automatically, or Audit-only for read-only inspection.',
      },
      {
        title: 'Replace Local & Invalid Hosts',
        description:
          'Any Critical alert pointing to local disk paths (C:\\...) or localhost must be uploaded to Shopify Admin -> Content -> Files or a public HTTPS CDN.',
      },
      {
        title: 'Download Repaired CSV for Shopify Import',
        description:
          'Export the cleaned CSV and re-run your Shopify product import with confidence that image links and SEO alt text are compliant.',
      },
    ],
    technicalNotes: [
      'Converts Google Drive viewer links (drive.google.com/file/d/<ID>/view and /open?id=<ID>) into direct binary download URLs (https://drive.google.com/uc?export=view&id=<ID>); ensure Drive sharing is set to "Anyone with the link".',
      'Rewrites Dropbox share URLs from dl=0 to dl=1 so Shopify receives raw image bytes instead of an HTML preview page.',
      'Validates URL hostnames against RFC syntax, catching dotless hosts, localhost, private IP ranges (127.x, 192.168.x, 10.x), and missing image extensions (.jpg, .png, .webp, .gif, .avif).',
      'All URL parsing and rewriting runs 100% inside your browser; supplier image catalogs are never transmitted externally.',
    ],
    faqs: [
      {
        question: 'Why did Shopify say "Image failed to download" on my Google Drive links?',
        answer:
          'Standard Google Drive links ending in /view?usp=sharing serve an HTML webpage wrapper rather than an image file. Converting them to https://drive.google.com/uc?export=view&id=<ID> (with public link sharing enabled) returns the raw image.',
      },
      {
        question: 'How do Dropbox image links work in Shopify CSV imports?',
        answer:
          'Dropbox URLs end with ?dl=0 by default, which renders a preview webpage. Changing the query parameter to ?dl=1 forces Dropbox to serve the direct image file Shopify needs.',
      },
      {
        question: 'Can Shopify import images directly from C:\\Users\\... paths on my laptop?',
        answer:
          'No. Shopify’s cloud servers cannot read files from your local computer. Upload local images to Shopify Admin -> Content -> Files first, copy the resulting cdn.shopify.com URLs, and paste them into Image Src.',
      },
      {
        question: 'Why does filling Image Alt Text matter for Shopify SEO?',
        answer:
          'Alt text helps Google Images index your products for high-intent visual searches and keeps your storefront compliant with WCAG accessibility guidelines.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums',
      'r/dropship',
      'r/ecommerce',
    ],
    searchTriggers: [
      'Shopify CSV image failed to download Google Drive',
      'Dropbox image URL not working in Shopify CSV',
      'Shopify bulk fix http image URLs to https',
      'fill missing Image Alt Text Shopify CSV',
    ],
    threadArchetype:
      'Merchant uploaded a supplier CSV and Shopify rejected half the product images with "Image failed to download" because of Drive/Dropbox links or spaces.',
    replyTemplate: [
      '90% of Shopify "Image failed to download" errors happen because Drive `/view` and Dropbox `?dl=0` links serve an HTML webpage instead of raw image bytes—or the URL has raw spaces / `http://`.',
      '',
      `I built a free browser-only checker that converts Drive share URLs to \`uc?export=view&id=...\`, flips Dropbox \`dl=0\` to \`dl=1\`, upgrades \`http://\` to \`https://\`, encodes spaces, and backfills missing Alt Text from Title: ${SITE_URL}/tools/shopify-image-url-broken-link-syntax-checker/`,
      '',
      'Once your catalog CSV is clean, you can also dry-run inventory updates in StockGuard’s $0 Sandbox plan so bad supplier feeds never break live product stock.',
    ].join('\n'),
  },
};

// ============================================================================
// TOOL 31: Shopify SEO Handle Slug Cleaner + 301 Redirect Generator
// ============================================================================
const seoHandleSlugCleaner: ToolDefinition = {
  slug: 'shopify-seo-handle-slug-cleaner',
  category: 'catalog-compliance',
  shortName: 'SEO Handle Cleaner + 301s',
  title: 'Shopify SEO Handle Slug Cleaner & 301 Redirect CSV Generator',
  seoTitle: 'Free Shopify SEO Handle Slug Cleaner & 301 Redirects CSV Tool | StockGuard',
  metaDescription:
    'Clean messy Shopify product Handles (diacritics, underscores, -copy suffixes, >60 chars), enforce 100% uniqueness, and generate a ready-to-import Shopify 301 URL Redirects CSV.',
  h1: 'Shopify SEO Handle Cleaner & 301 Redirects Generator',
  subtitle:
    'Normalize accents (café -> cafe), strip duplicate -copy / -1-1 suffixes, trim cleanly at word boundaries, enforce unique handles, and export Shopify 301 Redirects.',
  badge: 'Handles CSV + 301 Redirects',
  sampleButtonLabel: 'Load Sample Dirty Handles CSV',
  inputs: [
    {
      id: 'handleCsv',
      label: 'Shopify Product Handle CSV',
      type: 'csv',
      rows: 8,
      placeholder: 'Handle,Title,Status\norganic-cotton-tee,Organic Cotton Tee,active',
      helperText: 'Columns: Handle, Title, Status (active/draft/archived).',
    },
    {
      id: 'maxSlugLength',
      label: 'Max Slug Length (Characters)',
      type: 'number',
      defaultValue: 60,
      placeholder: '60',
      helperText: 'Recommended SEO slug cap is 50–60 characters trimmed cleanly at word boundaries.',
    },
  ],
  sampleData: {
    handleCsv: [
      'Handle,Title,Status',
      'Café_Crème_Espresso_Mug-copy-1,Café Crème Espresso Mug,active',
      'Summer__Linen_Shirt!!_2025-1-1,Summer Linen Shirt 2025,active',
      'ultra-lightweight-waterproof-packable-hiking-rain-jacket-for-backpacking-adventures,Ultra Lightweight Waterproof Packable Hiking Rain Jacket,active',
      'Eco-Bamboo-Travel-Utensil-Set,Eco Bamboo Travel Utensil Set,active',
      'Eco-Bamboo-Travel-Utensil-Set,Eco Bamboo Travel Utensil Set Deluxe,draft',
      ',Handwoven Wool Throw Blanket,active',
    ].join('\n'),
    maxSlugLength: 60,
  },
  run(values) {
    const rawCsv = String(values.handleCsv ?? '');
    const maxLenParsed = parseNumberSafe(values.maxSlugLength as string | number);
    const maxSlugLength =
      maxLenParsed.value !== null && maxLenParsed.value >= 5
        ? Math.min(255, Math.floor(maxLenParsed.value))
        : 60;

    const parsed = parseCsv(rawCsv);
    const outHeaders = ['Handle', 'Title', 'Status', 'Original Handle', 'Slug Action'];
    const redirectHeaders = ['Redirect from', 'Redirect to'];

    if (parsed.rows.length === 0) {
      return buildEmptyCsvResult({
        toolLabel: 'SEO Handle Slug Cleaner',
        headers: outHeaders,
        filename: 'shopify-clean-handles.csv',
        buttonLabel: 'Download Clean Handles CSV',
        metricLabels: [
          'Handles Audited',
          'Handles Cleaned',
          '301 Redirects Generated',
          'Duplicate Collisions Fixed',
        ],
        secondaryDownload: {
          filename: 'shopify-301-url-redirects.csv',
          buttonLabel: 'Download 301 Redirects CSV',
          content: stringifyCsv(redirectHeaders, []),
          mimeType: 'text/csv;charset=utf-8',
        },
        stockGuardHook: {
          riskBadge: 'SEO & Inventory Continuity',
          headline: 'Protect rankings with 301s—protect revenue from stockouts',
          body: 'Cleaning handles without 301 redirects tanks organic traffic; syncing bad supplier stock tanks conversion. Pair your clean catalog with StockGuard’s $0 Sandbox Plan Forever and 20% Zero-Out Circuit Breaker.',
          featureHighlight:
            'Free $0 Sandbox Plan Forever · 1-Click Rollback & Zero-Write Uninstall · Starter $19 / Growth $39 / Pro $79/mo',
        },
      });
    }

    const usedHandles = new Set<string>();
    const seenRedirectFrom = new Set<string>();
    const issues: DiagnosticIssue[] = [];
    const outputRows: Record<string, string>[] = [];
    const redirectRows: Record<string, string>[] = [];
    const previewRows: (string | number)[][] = [];

    let cleanedCount = 0;
    let collisionCount = 0;
    let cloneSuffixCount = 0;

    for (let idx = 0; idx < parsed.rows.length; idx++) {
      const row = parsed.rows[idx];
      const rawHandle = getCell(row, parsed.headers, ['Handle', 'Product Handle']);
      const title = getCell(row, parsed.headers, ['Title', 'Product Title']);
      const status = getCell(row, parsed.headers, ['Status', 'Product Status']) || 'active';

      const { slug: baseSlug, reasons } = cleanSeoSlugBase(rawHandle, title, maxSlugLength);
      let finalSlug = baseSlug;
      let hadCollision = false;

      if (usedHandles.has(finalSlug)) {
        hadCollision = true;
        collisionCount++;
        let counter = 2;
        while (true) {
          const suffix = `-${counter}`;
          const maxBase = Math.max(1, maxSlugLength - suffix.length);
          const trimmedBase =
            trimSlugAtWordBoundary(baseSlug, maxBase) || baseSlug.slice(0, maxBase) || 'p';
          const candidate = `${trimmedBase}${suffix}`;
          if (!usedHandles.has(candidate)) {
            finalSlug = candidate;
            break;
          }
          counter++;
        }
        reasons.push(`Deduplicated colliding handle -> "${finalSlug}"`);
      }
      usedHandles.add(finalSlug);

      const originalClean = rawHandle.trim().replace(/^\/+products\//i, '');
      const changed = originalClean !== finalSlug;
      if (changed) cleanedCount++;

      if (reasons.some((r) => r.includes('clone suffix'))) {
        cloneSuffixCount++;
      }

      if (hadCollision) {
        issues.push({
          severity: 'critical',
          itemKey: originalClean || title || `Row ${idx + 2}`,
          scope: title || undefined,
          issue: `Duplicate handle collision on "${baseSlug}" — Shopify merges or overwrites duplicate Handles on CSV import!`,
          impact: 'Importing duplicate Handles overwrites existing products and breaks product links.',
          fixApplied: `Assigned unique handle "${finalSlug}" and created redirect mapping.`,
        });
      } else if (changed) {
        issues.push({
          severity: 'warning',
          itemKey: originalClean || title || `Row ${idx + 2}`,
          scope: title || undefined,
          issue: `Dirty or oversized SEO handle: ${reasons.join('; ')}.`,
          impact:
            'Ugly URLs with -copy suffixes, underscores, or 80+ characters dilute keyword relevance and hurt CTR.',
          fixApplied: originalClean
            ? `Cleaned to "${finalSlug}" and generated 301 redirect from /products/${originalClean}.`
            : `Generated clean handle "${finalSlug}" from product Title.`,
        });
      }

      if (originalClean && originalClean !== finalSlug) {
        const fromPath = `/products/${originalClean}`;
        const toPath = `/products/${finalSlug}`;
        if (!seenRedirectFrom.has(fromPath)) {
          seenRedirectFrom.add(fromPath);
          redirectRows.push({
            'Redirect from': fromPath,
            'Redirect to': toPath,
          });
        }
      }

      const actionLabel = changed ? reasons.join(' · ') : 'Clean (No Redirect Needed)';

      outputRows.push({
        Handle: finalSlug,
        Title: title,
        Status: status,
        'Original Handle': rawHandle,
        'Slug Action': actionLabel,
      });

      if (previewRows.length < MAX_PREVIEW_ROWS) {
        previewRows.push([
          rawHandle || '(blank)',
          finalSlug,
          originalClean && originalClean !== finalSlug ? `/products/${finalSlug}` : '—',
          actionLabel,
        ]);
      }
    }

    const totalRows = parsed.rows.length;
    const riskLevel = deriveRiskLevel(issues);

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'Handles Audited',
        value: formatNumber(totalRows),
        subtext: `Max length cap: ${maxSlugLength} chars`,
        tone: 'neutral',
      },
      {
        label: 'Handles Cleaned',
        value: formatNumber(cleanedCount),
        subtext: `${formatNumber(cloneSuffixCount)} clone suffixes stripped`,
        tone: cleanedCount > 0 ? 'warning' : 'success',
      },
      {
        label: '301 Redirects Ready',
        value: formatNumber(redirectRows.length),
        subtext: 'Shopify Redirect from -> Redirect to CSV',
        tone: redirectRows.length > 0 ? 'neutral' : 'success',
      },
      {
        label: 'Duplicate Collisions',
        value: formatNumber(collisionCount),
        subtext: 'Prevented accidental product overwrite',
        tone: collisionCount > 0 ? 'danger' : 'success',
      },
    ];

    const headline =
      riskLevel === 'healthy'
        ? `All ${formatNumber(totalRows)} Shopify handles are SEO-clean and unique`
        : `Cleaned ${formatNumber(cleanedCount)} SEO handles and generated ${formatNumber(redirectRows.length)} Shopify 301 redirects`;

    const summary =
      riskLevel === 'healthy'
        ? `Every product Handle is lowercase, hyphen-separated, <= ${maxSlugLength} characters, and globally unique.`
        : `Normalized ${formatNumber(cleanedCount)} messy or overlong product handles, resolved ${formatNumber(collisionCount)} duplicate collisions, and built a ready-to-import 301 Redirects CSV so existing Google rankings stay intact.`;

    return {
      riskLevel,
      headline,
      summary,
      summaryMetrics,
      issues: capIssues(issues),
      tablePreview: {
        title: 'SEO Handle Cleanup & 301 Redirect Map',
        headers: ['Original Handle', 'Cleaned Handle', '301 Redirect Target', 'Cleanup Action'],
        rows: previewRows,
      },
      downloadableCsv: {
        filename: 'shopify-clean-handles.csv',
        buttonLabel: 'Download Clean Handles CSV',
        content: stringifyCsv(outHeaders, outputRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      secondaryDownload: {
        filename: 'shopify-301-url-redirects.csv',
        buttonLabel: 'Download 301 Redirects CSV',
        content: stringifyCsv(redirectHeaders, redirectRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook: {
        riskBadge: 'SEO & Inventory Resilience',
        headline: 'Preserve organic SEO with 301s—preserve conversion with accurate stock',
        body: 'Nothing hurts hard-won organic traffic faster than landing shoppers on out-of-stock pages after a bad supplier CSV sync. Run StockGuard’s $0 Sandbox Plan Forever with the 20% Zero-Out Circuit Breaker and 1-Click Rollback.',
        featureHighlight:
          'Free $0 Sandbox Plan Forever · 20% Zero-Out Circuit Breaker · Starter $19 / Growth $39 / Pro $79/mo',
      },
    };
  },
  seo: {
    painPointHeadline: 'Why Cleaning Shopify URL Handles Without 301 Redirects Destroys Organic SEO Rankings',
    painPointParagraphs: [
      'When merchants duplicate products in Shopify Admin, Shopify automatically appends ugly clone suffixes like -copy, -copy-1, or -1-1 to the URL handle. Combined with accented characters (café), underscores, or 90-character auto-generated titles, your /products/ URLs look spammy and lose click-through rate in Google search results.',
      'However, simply editing a product Handle in a CSV without creating a 301 redirect breaks every existing backlink, Google search snippet, Pinterest pin, and email campaign link—sending shoppers straight to a 404 Not Found page and wiping out months of SEO authority.',
      'This tool cleans every Handle in one pass—transliterating diacritics, stripping clone suffixes, trimming cleanly at word boundaries, and guaranteeing unique handles—while automatically generating the exact Shopify URL Redirects CSV (Redirect from,Redirect to) you need to preserve 100% of your search equity.',
    ],
    howToSteps: [
      {
        title: 'Paste Your Shopify Handles CSV',
        description:
          'Include Handle, Title, and Status columns exported from Shopify Admin -> Products -> Export.',
      },
      {
        title: 'Set Your Max Slug Length',
        description:
          'Keep the 60-character SEO sweet spot (or customize) so long handles are trimmed cleanly at word boundaries without cutting words in half.',
      },
      {
        title: 'Download Both Export CSVs',
        description:
          'Download the Primary Clean Handles CSV and the Secondary 301 URL Redirects CSV generated side by side.',
      },
      {
        title: 'Import 301 Redirects & Product Handles',
        description:
          'Upload the 301 Redirects CSV under Shopify Admin -> Content -> Menus -> URL Redirects (or Online Store -> Navigation), and update your product Handles.',
      },
    ],
    technicalNotes: [
      'Uses Unicode NFD decomposition plus special Latin transliteration (ß->ss, ø->o, æ->ae, œ->oe) so international titles convert cleanly into ASCII slugs.',
      'Iteratively strips Shopify clone suffixes (-copy, -copy-1, -1-1) without damaging legitimate model numbers like -2-1 or -2025.',
      'Enforces global uniqueness within maxSlugLength by trimming the base slug at a word boundary before appending -2, -3 collision counters.',
      'Secondary download adheres strictly to Shopify’s official URL Redirect import schema: headers "Redirect from,Redirect to" with /products/<old> mapped to /products/<new>.',
    ],
    faqs: [
      {
        question: 'Does Shopify automatically create 301 redirects when I import new Handles via CSV?',
        answer:
          'No! Editing a Handle one-by-one inside Shopify Admin offers a "Create a URL redirect" checkbox, but bulk CSV imports do NOT create redirects automatically. Importing our secondary 301 Redirects CSV prevents 404 errors.',
      },
      {
        question: 'Why shouldn’t I just truncate a long URL slug at character 60?',
        answer:
          'Hard truncation cuts words in half (e.g., "...-waterpr"), which hurts readability and keyword matching. Our word-boundary trimmer steps back to the preceding hyphen so every slug ends on a complete word.',
      },
      {
        question: 'What happens if two rows have identical Handles in a Shopify import CSV?',
        answer:
          'Shopify treats rows with the same Handle as variants of a single product, or overwrites/fails if options don’t match. Deduplicating handles protects distinct products from accidental merging.',
      },
      {
        question: 'Will changing handles affect active Meta or Google Shopping product IDs?',
        answer:
          'Catalog product IDs (shopify_US_...) remain unchanged, though your feed URL updates to the new handle. Once your 301 Redirects CSV is imported, clicks on older cached URLs route seamlessly to the new product URL.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'r/SEO',
      'Shopify Community Forums',
      'r/TechSEO',
    ],
    searchTriggers: [
      'clean Shopify product handles -copy in bulk',
      'Shopify bulk change handles with 301 redirects CSV',
      'Shopify URL slug too long SEO best practice',
      'remove accents from Shopify handles bulk',
    ],
    threadArchetype:
      'Merchant duplicated dozens of products and now has URLs ending in -copy-1 or 90-character slugs, and needs to clean them without tanking Google SEO.',
    replyTemplate: [
      'Warning: bulk-updating `Handle` via Shopify CSV does **not** auto-create 301 redirects (unlike editing a single product in Admin), so you definitely want a matching `Redirect from,Redirect to` CSV before changing handles.',
      '',
      `You can use this free browser-based cleaner to normalize accents, strip \`-copy\` / \`-1-1\` suffixes, trim at word boundaries, and export BOTH the cleaned Handles CSV and the Shopify 301 Redirects CSV: ${SITE_URL}/tools/shopify-seo-handle-slug-cleaner/`,
      '',
      'Once your SEO URLs are protected, if you also want safe dry-run previews for inventory CSVs, StockGuard’s $0 Sandbox plan lets you test stock updates with zero risk to live pages.',
    ].join('\n'),
  },
};

// ============================================================================
// TOOL 32: Pre-Uninstall Inventory Backup & Safety Checklist
// ============================================================================
const preUninstallBackupChecklist: ToolDefinition = {
  slug: 'pre-uninstall-inventory-backup-checklist',
  category: 'catalog-compliance',
  shortName: 'Pre-Uninstall Backup',
  title: 'Shopify Pre-Uninstall Inventory Backup & FNV-1a Safety Checklist',
  seoTitle: 'Free Shopify Pre-Uninstall Inventory Backup & Safety Checklist | StockGuard',
  metaDescription:
    'Create a tamper-evident FNV-1a 32-bit hex inventory snapshot backup CSV and 6-point safety checklist before uninstalling any Shopify inventory, ERP, or bundle app.',
  h1: 'Pre-Uninstall Shopify Inventory Backup & Checklist',
  subtitle:
    'Some legacy apps delete metafields, wipe safety buffers, or unlink locations upon uninstall. Generate an FNV-1a verified snapshot backup and 6-point pre-uninstall checklist first.',
  badge: 'FNV-1a Manifest + Zero-Write Guide',
  sampleButtonLabel: 'Load Sample Pre-Uninstall Inventory CSV',
  inputs: [
    {
      id: 'backupCsv',
      label: 'Shopify Multi-Location Inventory CSV',
      type: 'csv',
      rows: 8,
      placeholder:
        'Handle,Title,Variant SKU,Location,Available,On hand,Committed,Price\nwool-sweater,Merino Sweater,SG-APP-SWT-M,Main Warehouse,42,45,3,89.00',
      helperText:
        'Columns: Handle, Title, Variant SKU, Location, Available, On hand, Committed, Price.',
    },
    {
      id: 'appBeingRemoved',
      label: 'App Being Uninstalled',
      type: 'text',
      defaultValue: 'Legacy Third-Party Sync App',
      placeholder: 'Legacy Third-Party Sync App',
      helperText: 'Name of the inventory, ERP, or bundle app you plan to remove.',
    },
  ],
  sampleData: {
    backupCsv: [
      'Handle,Title,Variant SKU,Location,Available,On hand,Committed,Price',
      'merino-crew-sweater,Merino Crew Sweater,SG-APP-SWT-M,US-East Warehouse,48,52,4,120.00',
      'merino-crew-sweater,Merino Crew Sweater,SG-APP-SWT-M,EU-Fulfillment,19,20,1,120.00',
      'insulated-bottle-32oz,Insulated Bottle 32oz,SG-DRI-BTL-32,US-East Warehouse,135,140,5,38.00',
      'canvas-weekender,Canvas Weekender Bag,SG-BAG-WKD-01,US-East Warehouse,-3,2,5,145.00',
      'ceramic-dripper,Ceramic Pour-Over,SG-DRI-DRP-01,Retail Storefront,10,8,2,42.00',
      'linen-table-runner,Washed Linen Runner,SG-HOM-RUN-01,EU-Fulfillment,0,-2,-1,64.00',
    ].join('\n'),
    appBeingRemoved: 'Legacy Third-Party Sync App',
  },
  run(values) {
    const rawCsv = String(values.backupCsv ?? '');
    const appName = String(values.appBeingRemoved ?? '').trim() || 'Legacy Third-Party Sync App';
    const parsed = parseCsv(rawCsv);

    const snapshotDateUtc = new Date().toISOString().slice(0, 10);
    const outHeaders = [
      'Handle',
      'Title',
      'Variant SKU',
      'Location',
      'Available',
      'On hand',
      'Committed',
      'Price',
      'Snapshot Checksum (FNV-1a)',
      'Snapshot Date UTC',
    ];
    const checklistHeaders = ['Step', 'Safety Gate', 'Status', 'Action Required'];

    if (parsed.rows.length === 0) {
      return buildEmptyCsvResult({
        toolLabel: 'Pre-Uninstall Inventory Backup',
        headers: outHeaders,
        filename: `shopify-inventory-backup-${snapshotDateUtc}.csv`,
        buttonLabel: 'Download Snapshot Backup CSV',
        metricLabels: [
          'FNV-1a Checksum',
          'SKUs & Locations',
          'Positive Units at Risk',
          'Retail Value at Risk',
        ],
        secondaryDownload: {
          filename: 'pre-uninstall-safety-checklist.csv',
          buttonLabel: 'Download 6-Point Safety Checklist',
          content: stringifyCsv(checklistHeaders, []),
          mimeType: 'text/csv;charset=utf-8',
        },
        stockGuardHook: {
          riskBadge: 'Zero-Write Uninstall Guarantee',
          headline: 'Why StockGuard enforces a strict Zero-Write Uninstall Policy',
          body: 'Removing StockGuard NEVER writes, zeroes, or deletes your Shopify inventory levels—and every sync creates an immutable pre-sync snapshot for 1-Click Rollback.',
          featureHighlight:
            'Zero-Write Uninstall Policy · 1-Click Rollback · $0 Sandbox Plan Forever · Starter $19 / Growth $39 / Pro $79/mo',
        },
      });
    }

    const issues: DiagnosticIssue[] = [];
    const skuSet = new Set<string>();
    const locationSet = new Set<string>();
    const seenSkuLocation = new Set<string>();

    interface CanonicalTuple {
      sku: string;
      location: string;
      available: string;
      onHand: string;
    }
    const tuples: CanonicalTuple[] = [];
    const parsedRowsData: {
      handle: string;
      title: string;
      sku: string;
      location: string;
      availableRaw: string;
      onHandRaw: string;
      committedRaw: string;
      priceRaw: string;
    }[] = [];

    let positiveUnits = 0;
    let totalRetailValueAtRisk = 0;
    let negativeCount = 0;
    let mismatchCount = 0;

    for (let idx = 0; idx < parsed.rows.length; idx++) {
      const row = parsed.rows[idx];
      const handle = getCell(row, parsed.headers, ['Handle', 'Product Handle']);
      const title = getCell(row, parsed.headers, ['Title', 'Product Title']);
      const sku = getCell(row, parsed.headers, ['Variant SKU', 'SKU']);
      const location = getCell(row, parsed.headers, ['Location', 'Location Name']);
      const availableRaw = getCell(row, parsed.headers, ['Available', 'Qty', 'Quantity']);
      const onHandRaw = getCell(row, parsed.headers, ['On hand', 'On Hand', 'OnHand']);
      const committedRaw = getCell(row, parsed.headers, ['Committed']);
      const priceRaw = getCell(row, parsed.headers, ['Price', 'Variant Price']);

      const itemKey = sku ? `${sku}${location ? ` @ ${location}` : ''}` : handle || `Row ${idx + 2}`;

      if (sku) skuSet.add(sku);
      else {
        issues.push({
          severity: 'warning',
          itemKey,
          scope: location || undefined,
          issue: 'Row is missing Variant SKU.',
          impact: 'Restoring inventory by CSV without Variant SKU can fail location matching.',
          fixApplied: 'Assign unique SKUs or retain Handle + Option columns in backup.',
        });
      }

      if (location) locationSet.add(location);
      else {
        issues.push({
          severity: 'warning',
          itemKey,
          scope: handle || undefined,
          issue: 'Row is missing Location name.',
          impact: 'Multi-location Shopify stores cannot re-import inventory without an exact Location.',
          fixApplied: 'Include exact Shopify Location name before uninstalling.',
        });
      }

      if (sku && location) {
        const pairKey = `${sku}::${location}`;
        if (seenSkuLocation.has(pairKey)) {
          issues.push({
            severity: 'critical',
            itemKey,
            scope: location,
            issue: `Duplicate (SKU, Location) entry for "${sku}" at "${location}".`,
            impact: 'Ambiguous rows cause Shopify inventory restores to apply stale quantities.',
            fixApplied: 'Deduplicate inventory export rows per SKU and Location.',
          });
        }
        seenSkuLocation.add(pairKey);
      }

      const availRes = parseNumberSafe(availableRaw);
      const onHandRes = parseNumberSafe(onHandRaw);
      const committedRes = parseNumberSafe(committedRaw);
      const priceRes = parseNumberSafe(priceRaw);

      const availVal = availRes.value;
      const onHandVal = onHandRes.value;
      const committedVal = committedRes.value;
      const priceVal = priceRes.value !== null && priceRes.value > 0 ? priceRes.value : 0;

      if (availVal !== null && availVal < 0) {
        negativeCount++;
        issues.push({
          severity: 'warning',
          itemKey,
          scope: location || undefined,
          issue: `Negative Available inventory (${availVal}) prior to uninstalling ${appName}.`,
          impact: 'Oversold items may trigger backorder or fulfillment sync glitches during app removal.',
          fixApplied: 'Verify open unfulfilled orders match negative Available count before cutover.',
        });
      }

      if (onHandVal !== null && onHandVal < 0) {
        negativeCount++;
        issues.push({
          severity: 'critical',
          itemKey,
          scope: location || undefined,
          issue: `Negative On hand inventory (${onHandVal}) indicates prior stock corruption.`,
          impact: 'Physical On hand count should never be negative; restoring blindly preserves errors.',
          fixApplied: 'Cycle-count physical bin at this location after backing up current state.',
        });
      }

      if (committedVal !== null && committedVal < 0) {
        negativeCount++;
        issues.push({
          severity: 'critical',
          itemKey,
          scope: location || undefined,
          issue: `Negative Committed count (${committedVal}) detected.`,
          impact: 'Corrupted committed state breaks Available = On hand - Committed reconciliation.',
          fixApplied: 'Check unfulfilled orders in Shopify Admin before removing app.',
        });
      }

      if (
        availVal !== null &&
        onHandVal !== null &&
        committedVal !== null &&
        availVal + committedVal > onHandVal
      ) {
        mismatchCount++;
        issues.push({
          severity: 'warning',
          itemKey,
          scope: location || undefined,
          issue: `Available (${availVal}) + Committed (${committedVal}) exceeds On hand (${onHandVal}).`,
          impact: 'Inconsistent Shopify inventory states can worsen if the outgoing app runs cleanup hooks.',
          fixApplied: 'Documented anomaly in snapshot manifest prior to app revocation.',
        });
      }

      // Count positive inventory units & retail value at risk
      const stockUnits = Math.max(0, onHandVal ?? availVal ?? 0);
      positiveUnits += stockUnits;
      totalRetailValueAtRisk += stockUnits * priceVal;

      const normAvail = availVal !== null ? String(availVal) : availableRaw.trim();
      const normOnHand = onHandVal !== null ? String(onHandVal) : onHandRaw.trim();

      tuples.push({
        sku,
        location,
        available: normAvail,
        onHand: normOnHand,
      });

      parsedRowsData.push({
        handle,
        title,
        sku,
        location,
        availableRaw: normAvail,
        onHandRaw: normOnHand,
        committedRaw: committedVal !== null ? String(committedVal) : committedRaw.trim(),
        priceRaw: priceRes.value !== null ? priceRes.value.toFixed(2) : priceRaw.trim(),
      });
    }

    // Deterministic FNV-1a 32-bit hex checksum over sorted (SKU, Location, Available, On hand)
    tuples.sort(
      (a, b) =>
        a.sku.localeCompare(b.sku) ||
        a.location.localeCompare(b.location) ||
        a.available.localeCompare(b.available) ||
        a.onHand.localeCompare(b.onHand),
    );
    const canonicalPayload = tuples
      .map((t) => `${t.sku}|${t.location}|${t.available}|${t.onHand}`)
      .join('\n');
    const checksumHex = fnv1a32Hex(canonicalPayload);

    const outputRows = parsedRowsData.map((r) => ({
      Handle: r.handle,
      Title: r.title,
      'Variant SKU': r.sku,
      Location: r.location,
      Available: r.availableRaw,
      'On hand': r.onHandRaw,
      Committed: r.committedRaw,
      Price: r.priceRaw,
      'Snapshot Checksum (FNV-1a)': checksumHex,
      'Snapshot Date UTC': snapshotDateUtc,
    }));

    const checklistRows: Record<string, string>[] = [
      {
        Step: '1',
        'Safety Gate': 'Lock & Export Immutable Baseline CSV',
        Status: 'Complete',
        ActionRequired: `Save Snapshot CSV with FNV-1a checksum ${checksumHex} (${formatNumber(positiveUnits)} positive units).`,
      },
      {
        Step: '2',
        'Safety Gate': `Pause Inbound Syncs in ${appName}`,
        Status: 'Required Before Uninstall',
        ActionRequired: `Disable scheduled webhooks, cron jobs, and auto-sync toggles inside ${appName} first.`,
      },
      {
        Step: '3',
        'Safety Gate': 'Inspect Negative & Committed Anomalies',
        Status: negativeCount + mismatchCount > 0 ? `${negativeCount + mismatchCount} Flagged` : 'Clean',
        ActionRequired:
          negativeCount + mismatchCount > 0
            ? 'Review negative On hand / Committed / oversold SKUs listed in diagnostics.'
            : 'No negative or committed anomalies detected in snapshot.',
      },
      {
        Step: '4',
        'Safety Gate': 'Export Metafields & Bundle Definitions',
        Status: 'Verify',
        ActionRequired: `Back up any custom SKU-mapping or bundle metafields created by ${appName}.`,
      },
      {
        Step: '5',
        'Safety Gate': 'Verify Active Fulfillment Location Ownership',
        Status: `${formatNumber(locationSet.size)} Locations`,
        ActionRequired:
          'Confirm Shopify Admin location priorities and fulfillment routing remain active after removal.',
      },
      {
        Step: '6',
        'Safety Gate': 'Post-Uninstall Re-Audit & Rollback Readiness',
        Status: 'Verify After Removal',
        ActionRequired:
          'Wait 5 minutes after uninstalling, export fresh Shopify inventory, and compare FNV-1a checksums; switch to a Zero-Write Uninstall app like StockGuard.',
      },
    ];

    const checklistCsvRows = checklistRows.map((c) => ({
      Step: c.Step,
      'Safety Gate': c['Safety Gate'],
      Status: c.Status,
      'Action Required': c.ActionRequired,
    }));

    const checklistPreviewRows: (string | number)[][] = checklistRows.map((c) => [
      c.Step,
      c['Safety Gate'],
      c.Status,
      c.ActionRequired,
    ]);

    const riskLevel = deriveRiskLevel(issues);
    const totalRows = parsed.rows.length;

    const summaryMetrics: SummaryMetric[] = [
      {
        label: 'FNV-1a Checksum',
        value: checksumHex,
        subtext: '32-bit hex over sorted SKU/Loc/Qty',
        tone: 'neutral',
      },
      {
        label: 'SKUs & Locations',
        value: `${formatNumber(skuSet.size)} SKUs · ${formatNumber(locationSet.size)} Locs`,
        subtext: `${formatNumber(totalRows)} inventory records`,
        tone: 'neutral',
      },
      {
        label: 'Positive Units at Risk',
        value: formatNumber(positiveUnits),
        subtext: 'Protected in timestamped backup CSV',
        tone: 'neutral',
      },
      {
        label: 'Retail Value at Risk',
        value: formatCurrency(totalRetailValueAtRisk),
        subtext: `Before uninstalling ${appName}`,
        tone: riskLevel === 'critical' ? 'danger' : 'warning',
      },
    ];

    const headline =
      riskLevel === 'healthy'
        ? `Backup verified (FNV-1a ${checksumHex}) — ready to safely uninstall ${appName}`
        : `Snapshot ${checksumHex} locked (${formatCurrency(totalRetailValueAtRisk)} at risk) — ${formatNumber(issues.length)} anomalies flagged before uninstalling ${appName}`;

    const summary = `Generated deterministic FNV-1a checksum ${checksumHex} across ${formatNumber(skuSet.size)} SKUs and ${formatNumber(locationSet.size)} locations (${formatNumber(positiveUnits)} positive units worth ${formatCurrency(totalRetailValueAtRisk)}). Follow the 6-Point Pre-Uninstall Safety Checklist before removing ${appName}.`;

    return {
      riskLevel,
      headline,
      summary,
      summaryMetrics,
      issues: capIssues(issues),
      tablePreview: {
        title: `6-Point Pre-Uninstall Safety Checklist (${appName})`,
        headers: ['Step', 'Safety Gate', 'Status', 'Action Required'],
        rows: checklistPreviewRows,
      },
      downloadableCsv: {
        filename: `shopify-inventory-backup-${snapshotDateUtc}.csv`,
        buttonLabel: 'Download Snapshot Backup CSV',
        content: stringifyCsv(outHeaders, outputRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      secondaryDownload: {
        filename: 'pre-uninstall-safety-checklist.csv',
        buttonLabel: 'Download 6-Point Safety Checklist',
        content: stringifyCsv(checklistHeaders, checklistCsvRows),
        mimeType: 'text/csv;charset=utf-8',
      },
      stockGuardHook: {
        riskBadge: 'Strict Zero-Write Uninstall Policy',
        headline: 'Switch to StockGuard: Zero-Write Uninstall + Immutable 1-Click Rollback',
        body: `Unlike legacy apps that mutate stock or wipe metafields on removal, StockGuard enforces a strict Zero-Write Uninstall Policy—removing the app never touches a single Shopify unit. Plus, every sync saves an immutable snapshot for 1-Click Rollback, backed by our $0 Sandbox Plan Forever and 20% Zero-Out Circuit Breaker.`,
        featureHighlight:
          'Zero-Write Uninstall Policy · 1-Click Rollback · $0 Sandbox Plan Forever · Starter $19 / Growth $39 / Pro $79/mo',
      },
    };
  },
  seo: {
    painPointHeadline: 'Why Uninstalling a Shopify Inventory or Bundle App Can Silently Scramble Your Stock Counts',
    painPointParagraphs: [
      'Many merchants assume clicking "Delete" on a third-party Shopify inventory, ERP, or bundle app simply disconnects API permissions. In reality, Shopify immediately revokes the app’s OAuth token upon uninstall—while misconfigured apps sometimes trigger pre-uninstall cleanup jobs, delete custom fulfillment service locations, or leave behind stale safety-stock offsets right before losing access.',
      'Even worse, once the app is removed, you often have no tamper-evident baseline of what Available, On hand, and Committed inventory stood at across each warehouse right before the cutover. If stock counts drift over the following 48 hours, it is nearly impossible to tell whether an old app webhook fired late or a new tool caused the discrepancy.',
      'This tool creates a deterministic FNV-1a 32-bit checksum manifest over your sorted SKU, Location, Available, and On hand records, flags negative or committed state anomalies beforehand, calculates exact retail value at risk, and pairs a timestamped Snapshot Backup CSV with a 6-point safety checklist.',
    ],
    howToSteps: [
      {
        title: 'Export Multi-Location Inventory CSV',
        description:
          'In Shopify Admin -> Products -> Inventory -> Export, export all variants across every active location (including Price if available for risk valuation).',
      },
      {
        title: 'Name the App Being Uninstalled',
        description:
          'Paste the CSV above and enter the name of the third-party sync, ERP, or bundle app you are removing.',
      },
      {
        title: 'Save Checksum & Download Snapshot CSV',
        description:
          'Record the deterministic FNV-1a hex checksum and save the Timestamped Snapshot Backup CSV locally before touching app settings.',
      },
      {
        title: 'Follow All 6 Pre-Uninstall Safety Gates',
        description:
          'Pause internal sync jobs first, resolve negative/committed anomalies, verify locations, uninstall cleanly, and re-verify your post-uninstall checksum.',
      },
    ],
    technicalNotes: [
      'Computes a canonical 32-bit FNV-1a hex digest (offset basis 0x811c9dc5, prime 0x01000193) over UTF-8 rows sorted lexicographically by (SKU, Location, Available, On hand) so checksums remain identical regardless of row ordering.',
      'Detects inventory integrity anomalies including negative Available, negative On hand, negative Committed, duplicate (SKU, Location) keys, and Available + Committed > On hand mismatches.',
      'Quantifies exact inventory exposure by summing positive inventory units multiplied by variant retail Price.',
      'StockGuard guarantees a strict Zero-Write Uninstall Policy: uninstalling StockGuard never writes, zeroes, or deletes Shopify inventory counts, and includes immutable pre-sync snapshots with 1-Click Rollback.',
    ],
    faqs: [
      {
        question: 'Can uninstalling a Shopify app actually erase or zero out my inventory?',
        answer:
          'Once you click Delete in Shopify Admin, the app loses API write access immediately—but apps with custom FulfillmentService locations can cause Shopify to deactivate/detach inventory tied to that app-managed location, and sync loops triggered right before uninstall can leave zeroed or buffered quantities behind.',
      },
      {
        question: 'Why does this tool compute an FNV-1a 32-bit checksum?',
        answer:
          'Sorting every (SKU, Location, Available, On hand) tuple and hashing with FNV-1a lets you take a second export 10 minutes after uninstalling and prove mathematically with an 8-character hex code that zero stock counts changed.',
      },
      {
        question: 'What is StockGuard’s Zero-Write Uninstall Policy?',
        answer:
          'StockGuard never creates proprietary fulfillment locations that break on uninstall and strictly prohibits any inventory mutation during app removal. Before every sync, StockGuard also captures an immutable snapshot so you can trigger 1-Click Rollback anytime.',
      },
      {
        question: 'Should I pause syncs inside the old app before clicking Delete in Shopify?',
        answer:
          'Yes! Always disable automatic sync schedules, webhooks, and safety-stock rules inside the app’s settings first, export your backup snapshot, and only then uninstall the app from Shopify Admin.',
      },
    ],
  },
  communityPlaybook: {
    targetCommunities: [
      'r/shopify',
      'Shopify Community Forums',
      'r/ecommerce',
      'Shopify Plus Ops Groups',
    ],
    searchTriggers: [
      'backup Shopify inventory before uninstalling app',
      'old inventory app messed up stock after uninstall',
      'safe way to switch Shopify inventory apps',
      'export Shopify multi-location inventory snapshot before migration',
    ],
    threadArchetype:
      'Merchant is migrating away from a buggy ERP/bundle/inventory app and is terrified uninstalling it will corrupt warehouse counts.',
    replyTemplate: [
      'Always take a clean multi-location snapshot **before** touching the Uninstall button—and disable sync schedules inside the old app first so a last-second webhook doesn’t run right before removal.',
      '',
      `Here is a free browser-only backup manifest & 6-point checklist tool that calculates a deterministic FNV-1a checksum across your sorted SKU/Location/Qty rows, flags negative/committed anomalies, and gives you a timestamped restore CSV: ${SITE_URL}/tools/pre-uninstall-inventory-backup-checklist/`,
      '',
      'When evaluating your next app, look for a **Zero-Write Uninstall Policy** and **1-Click Rollback** (StockGuard enforces both and includes a $0 Sandbox Plan Forever so you can dry-run migrations without touching live inventory).',
    ].join('\n'),
  },
};

export const catalogComplianceTools: ToolDefinition[] = [
  gtinUpcEanValidator,
  skuNamingConventionGenerator,
  shippingWeightUnitConverter,
  imageUrlSyntaxChecker,
  seoHandleSlugCleaner,
  preUninstallBackupChecklist,
];
