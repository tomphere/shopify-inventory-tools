import {
  detectNativeExportFormat,
  filterShopifyImageNoiseRows,
  normalizeHeader,
  parseCsv,
  parseNumberSafe,
  stringifyCsv,
  type DetectedDataFormat,
} from './csv';

export const RAW_PASSTHROUGH_SLUGS = new Set<string>([
  'shopify-csv-utf8-bom-encoding-fixer',
]);

export const IMAGE_NOISE_EXEMPT_SLUGS = new Set<string>([
  'shopify-image-url-broken-link-syntax-checker',
  'shopify-csv-utf8-bom-encoding-fixer',
]);

const ALIAS_GROUPS: string[][] = [
  [
    'sku',
    'variant_sku',
    'seller_sku',
    'item_sku',
    'product_sku',
    'merchant_sku',
    'supplier_sku',
    'item_code',
    'part_number',
    'article_number',
    'current_sku',
  ],
  ['handle', 'url_handle', 'product_handle', 'slug'],
  ['title', 'product_title', 'product_name', 'item_name', 'name'],
  [
    'selling_price',
    'unit_price',
    'variant_price',
    'price',
    'retail_price',
    'sale_price',
    'avg_order_value',
    'order_value',
    'aov',
  ],
  [
    'variant_compare_at_price',
    'compare_at_price',
    'compare_price',
    'was_price',
    'msrp',
    'original_price',
    'list_price',
  ],
  [
    'unit_cost',
    'unit_cogs',
    'cost_per_item',
    'variant_cost',
    'cogs',
    'cost',
    'wholesale_cost',
    'landed_cost',
    'buy_price',
  ],
  [
    'available',
    'on_hand',
    'units_on_hand',
    'current_available',
    'current_stock',
    'variant_inventory_qty',
    'inventory_qty',
    'available_qty',
    'stock_qty',
    'qty',
    'quantity',
    'stock',
  ],
  ['variant_barcode', 'barcode', 'gtin', 'upc', 'ean', 'ean13', 'isbn'],
  ['location', 'warehouse', 'fulfillment_location', 'store_location', 'branch'],
  ['category', 'product_category', 'type', 'product_type', 'collection'],
  ['status', 'product_status', 'state'],
  ['variant_grams', 'grams'],
  ['variant_weight', 'weight'],
  ['variant_weight_unit', 'weight_unit'],
  ['option1_name', 'option_1_name'],
  ['option1_value', 'option_1_value'],
  ['option2_name', 'option_2_name'],
  ['option2_value', 'option_2_value'],
  ['option3_name', 'option_3_name'],
  ['option3_value', 'option_3_value'],
  ['image_src', 'image_url', 'product_image'],
  ['variant_image', 'variant_image_url'],
  ['image_alt_text', 'alt_text', 'image_alt'],
  ['avg_daily_units', 'avg_daily_sales', 'daily_sales', 'daily_units', 'units_per_day'],
  ['units_sold_90d', 'units_sold', 'qty_sold', 'sales_units'],
  ['last_30d_units_sold', '30d_units_sold', 'monthly_units_sold'],
  ['lead_time_days', 'avg_lead_time_days', 'lead_time'],
  ['annual_demand_units', 'annual_demand', 'yearly_demand'],
];

const COST_NORM_KEYS = new Set([
  'unit_cost',
  'unit_cogs',
  'cost_per_item',
  'cogs',
  'cost',
  'variant_cost',
]);

const PRICE_NORM_KEYS = new Set([
  'selling_price',
  'unit_price',
  'variant_price',
  'price',
  'retail_price',
  'avg_order_value',
  'order_value',
]);

export const SMART_NUMERIC_DEFAULTS: Record<string, { value: number; reason: string }> = {
  avg_daily_units: { value: 5, reason: 'Default 5 units/day velocity' },
  avg_daily_sales: { value: 5, reason: 'Default 5 units/day velocity' },
  daily_sales: { value: 5, reason: 'Default 5 units/day velocity' },
  max_daily_sales: { value: 9, reason: 'Default peak ~1.8x daily sales' },
  stockout_days: { value: 7, reason: 'Default 7-day stockout window' },
  daily_ad_spend: { value: 25, reason: 'Default $25/day paid traffic' },
  avg_lead_time_days: { value: 14, reason: 'Default 14-day supplier lead time' },
  max_lead_time_days: { value: 21, reason: 'Default 21-day max lead time' },
  lead_time_days: { value: 14, reason: 'Default 14-day lead time' },
  target_days_cover: { value: 30, reason: 'Default 30-day target cover' },
  annual_demand_units: { value: 1200, reason: 'Default 1,200 units/year demand' },
  ordering_cost_per_po: { value: 50, reason: 'Default $50 fixed PO cost' },
  holding_cost_pct: { value: 25, reason: 'Default 25% annual carrying rate' },
  supplier_moq: { value: 50, reason: 'Default 50-unit MOQ' },
  case_pack: { value: 12, reason: 'Default 12-unit case pack' },
  current_order_qty: { value: 200, reason: 'Default 200-unit current PO size' },
  days_in_stock: { value: 90, reason: 'Default 90 days aging' },
  monthly_units_sold: { value: 4, reason: 'Default 4 units/month slow mover' },
  units_sold_90d: { value: 60, reason: 'Default 60 units sold in 90d' },
  last_30d_units_sold: { value: 20, reason: 'Default 20 units sold in 30d' },
  apology_coupon: { value: 10, reason: 'Default $10 apology coupon' },
  oversold_orders: { value: 8, reason: 'Default 8 oversold orders' },
  normal_hourly_sales: { value: 4, reason: 'Default 4 units/hour baseline' },
  flash_multiplier: { value: 6, reason: 'Default 6x flash-sale burst' },
};

export interface ColumnMappingEntry {
  expected: string;
  normalizedExpected: string;
  status: 'exact' | 'alias' | 'missing';
  matchedSource: string;
  isCostField: boolean;
  smartDefault?: { value: number; reason: string };
}

export interface CsvInspection {
  sourceHeaders: string[];
  totalRawRows: number;
  validRows: number;
  skippedNoiseRows: number;
  format: DetectedDataFormat;
  mappings: ColumnMappingEntry[];
  exactCount: number;
  aliasCount: number;
  missingCount: number;
  hasPriceColumn: boolean;
  costColumnNeedsFallback: boolean;
  needsAttention: boolean;
}

export interface PrepareCsvOptions {
  skipImageNoise?: boolean;
  columnOverrides?: Record<string, string>;
  useEstimatedCogs?: boolean;
  estimatedCogsPct?: number;
  applySmartDefaults?: boolean;
}

export interface PreparedCsvResult {
  csv: string;
  transformed: boolean;
  dataRowCount: number;
  skippedNoiseRows: number;
  appliedAliases: string[];
  appliedFallbacks: string[];
}

export function extractExpectedHeaders(sampleCsv: string): string[] {
  if (!sampleCsv || !sampleCsv.trim()) return [];
  const parsed = parseCsv(sampleCsv);
  return parsed.headers;
}

function findAliasMatch(expectedHeader: string, sourceHeaders: string[]): {
  status: 'exact' | 'alias' | 'missing';
  matchedSource: string;
} {
  const normExpected = normalizeHeader(expectedHeader);

  // 1. Exact normalized match
  const exact = sourceHeaders.find((h) => normalizeHeader(h) === normExpected);
  if (exact) {
    return { status: 'exact', matchedSource: exact };
  }

  // 2. Canonical alias group match (e.g. "Cost per item" -> "Unit Cost", "Variant Price" -> "Selling Price")
  const group = ALIAS_GROUPS.find((g) => g.includes(normExpected));
  if (group) {
    for (const candidateNorm of group) {
      const match = sourceHeaders.find((h) => normalizeHeader(h) === candidateNorm);
      if (match) {
        return { status: 'alias', matchedSource: match };
      }
    }
  }

  // 3. Safe substring match for longer header tokens (>= 4 chars)
  if (normExpected.length >= 4) {
    const partial = sourceHeaders.find((h) => {
      const nh = normalizeHeader(h);
      return nh.length >= 4 && (nh.includes(normExpected) || normExpected.includes(nh));
    });
    if (partial) {
      return { status: 'alias', matchedSource: partial };
    }
  }

  return { status: 'missing', matchedSource: '' };
}

export function inspectCsvColumns(
  rawCsv: string,
  expectedHeaders: string[],
  opts?: { skipImageNoise?: boolean },
): CsvInspection {
  const parsed = parseCsv(rawCsv);
  const format = detectNativeExportFormat(parsed);
  const skipImageNoise = opts?.skipImageNoise ?? true;
  const { rows: filteredRows, skippedNoiseRows } = skipImageNoise
    ? filterShopifyImageNoiseRows(parsed)
    : { rows: parsed.rows, skippedNoiseRows: 0 };

  const mappings: ColumnMappingEntry[] = expectedHeaders.map((expected) => {
    const norm = normalizeHeader(expected);
    const { status, matchedSource } = findAliasMatch(expected, parsed.headers);
    return {
      expected,
      normalizedExpected: norm,
      status,
      matchedSource,
      isCostField: COST_NORM_KEYS.has(norm),
      smartDefault: SMART_NUMERIC_DEFAULTS[norm],
    };
  });

  const exactCount = mappings.filter((m) => m.status === 'exact').length;
  const aliasCount = mappings.filter((m) => m.status === 'alias').length;
  const missingCount = mappings.filter((m) => m.status === 'missing').length;

  const hasPriceColumn =
    mappings.some((m) => PRICE_NORM_KEYS.has(m.normalizedExpected) && m.matchedSource !== '') ||
    parsed.headers.some((h) => PRICE_NORM_KEYS.has(normalizeHeader(h)));

  const costMapping = mappings.find((m) => m.isCostField);
  let costColumnNeedsFallback = false;
  if (costMapping && hasPriceColumn) {
    if (costMapping.status === 'missing') {
      costColumnNeedsFallback = true;
    } else if (filteredRows.length > 0) {
      // Also offer COGS % fallback when some rows in a native Shopify export have blank "Cost per item"
      const blankCostRows = filteredRows.filter((row) => {
        const res = parseNumberSafe(row[costMapping.matchedSource]);
        return res.value === null || res.value <= 0;
      }).length;
      if (blankCostRows > 0) {
        costColumnNeedsFallback = true;
      }
    }
  }

  const needsAttention =
    aliasCount > 0 ||
    missingCount > 0 ||
    skippedNoiseRows > 0 ||
    parsed.delimiter === '\t' ||
    costColumnNeedsFallback;

  return {
    sourceHeaders: parsed.headers,
    totalRawRows: parsed.rows.length,
    validRows: filteredRows.length,
    skippedNoiseRows,
    format,
    mappings,
    exactCount,
    aliasCount,
    missingCount,
    hasPriceColumn,
    costColumnNeedsFallback,
    needsAttention,
  };
}

export function prepareCsvWithMapping(
  rawCsv: string,
  expectedHeaders: string[],
  options?: PrepareCsvOptions,
): PreparedCsvResult {
  const parsed = parseCsv(rawCsv);
  if (parsed.headers.length === 0 || parsed.rows.length === 0) {
    return {
      csv: rawCsv,
      transformed: false,
      dataRowCount: 0,
      skippedNoiseRows: 0,
      appliedAliases: [],
      appliedFallbacks: [],
    };
  }

  const skipImageNoise = options?.skipImageNoise ?? true;
  const overrides = options?.columnOverrides ?? {};
  const useEstimatedCogs = options?.useEstimatedCogs ?? true;
  const estimatedCogsPct = Math.min(95, Math.max(1, options?.estimatedCogsPct ?? 35));
  const applySmartDefaults = options?.applySmartDefaults ?? true;

  const { rows: cleanRows, skippedNoiseRows } = skipImageNoise
    ? filterShopifyImageNoiseRows(parsed)
    : { rows: parsed.rows, skippedNoiseRows: 0 };

  const inspection = inspectCsvColumns(rawCsv, expectedHeaders, { skipImageNoise });

  const resolvedMap = new Map<string, string>();
  const appliedAliases: string[] = [];
  const appliedFallbacks: string[] = [];

  for (const m of inspection.mappings) {
    const override = overrides[m.expected];
    if (override !== undefined) {
      if (override) {
        resolvedMap.set(m.expected, override);
        if (normalizeHeader(override) !== m.normalizedExpected) {
          appliedAliases.push(`${override} → ${m.expected}`);
        }
      }
    } else if (m.matchedSource) {
      resolvedMap.set(m.expected, m.matchedSource);
      if (m.status === 'alias') {
        appliedAliases.push(`${m.matchedSource} → ${m.expected}`);
      }
    }
  }

  // Locate a price column in source headers for COGS % estimation fallback
  const priceSourceCol =
    Array.from(resolvedMap.entries()).find(([exp]) =>
      PRICE_NORM_KEYS.has(normalizeHeader(exp)),
    )?.[1] ?? parsed.headers.find((h) => PRICE_NORM_KEYS.has(normalizeHeader(h)));

  const needsCogsComputation =
    useEstimatedCogs && Boolean(priceSourceCol) && inspection.costColumnNeedsFallback;

  const missingWithDefault = applySmartDefaults
    ? inspection.mappings.filter(
        (m) => !resolvedMap.has(m.expected) && !m.isCostField && Boolean(m.smartDefault),
      )
    : [];

  const hasExplicitOverrides = Object.keys(overrides).length > 0;
  const shouldTransform =
    skippedNoiseRows > 0 ||
    appliedAliases.length > 0 ||
    needsCogsComputation ||
    missingWithDefault.length > 0 ||
    hasExplicitOverrides ||
    parsed.delimiter === '\t';

  if (!shouldTransform) {
    return {
      csv: rawCsv,
      transformed: false,
      dataRowCount: cleanRows.length,
      skippedNoiseRows: 0,
      appliedAliases: [],
      appliedFallbacks: [],
    };
  }

  // Build output headers: canonical expected headers (that are mapped or defaulted) + preserved extra source headers
  const usedSourceHeaders = new Set<string>(resolvedMap.values());
  const outputHeaders: string[] = [];
  const outputHeaderNorms = new Set<string>();

  for (const m of inspection.mappings) {
    const isMapped = resolvedMap.has(m.expected);
    const hasCogsFallback = m.isCostField && needsCogsComputation;
    const hasNumericDefault =
      applySmartDefaults && !isMapped && !m.isCostField && Boolean(m.smartDefault);

    if (isMapped || hasCogsFallback || hasNumericDefault) {
      outputHeaders.push(m.expected);
      outputHeaderNorms.add(m.normalizedExpected);
      if (hasCogsFallback && !isMapped) {
        appliedFallbacks.push(`${m.expected} = ${estimatedCogsPct}% of price`);
      } else if (hasCogsFallback && isMapped) {
        appliedFallbacks.push(`Blank ${m.expected} cells = ${estimatedCogsPct}% of price`);
      } else if (hasNumericDefault && m.smartDefault) {
        appliedFallbacks.push(`${m.expected} = ${m.smartDefault.value}`);
      }
    }
  }

  // Preserve any extra columns from the merchant's original file without duplicates
  for (const srcHeader of parsed.headers) {
    if (!usedSourceHeaders.has(srcHeader) && !outputHeaderNorms.has(normalizeHeader(srcHeader))) {
      outputHeaders.push(srcHeader);
      outputHeaderNorms.add(normalizeHeader(srcHeader));
    }
  }

  const normalizedRows: Record<string, string | number>[] = cleanRows.map((row) => {
    const out: Record<string, string | number> = {};

    for (const m of inspection.mappings) {
      const srcCol = resolvedMap.get(m.expected);
      if (srcCol) {
        const rawVal = row[srcCol] ?? '';
        if (m.isCostField && needsCogsComputation && priceSourceCol) {
          const parsedCost = parseNumberSafe(rawVal);
          if (parsedCost.value === null || parsedCost.value <= 0) {
            const parsedPrice = parseNumberSafe(row[priceSourceCol]);
            if (parsedPrice.value !== null && parsedPrice.value > 0) {
              out[m.expected] = Number(((parsedPrice.value * estimatedCogsPct) / 100).toFixed(2));
              continue;
            }
          }
        }
        out[m.expected] = rawVal;
      } else if (m.isCostField && needsCogsComputation && priceSourceCol) {
        const parsedPrice = parseNumberSafe(row[priceSourceCol]);
        out[m.expected] =
          parsedPrice.value !== null && parsedPrice.value > 0
            ? Number(((parsedPrice.value * estimatedCogsPct) / 100).toFixed(2))
            : 0;
      } else if (applySmartDefaults && m.smartDefault) {
        out[m.expected] = m.smartDefault.value;
      }
    }

    for (const srcHeader of parsed.headers) {
      if (!usedSourceHeaders.has(srcHeader) && outputHeaders.includes(srcHeader)) {
        out[srcHeader] = row[srcHeader] ?? '';
      }
    }

    return out;
  });

  // Also synthesize Last 30d COGS if expected by DSI tool and Unit Cost + Last 30d Units Sold are available
  const has30dCogsExpected = inspection.mappings.find(
    (m) => m.normalizedExpected === 'last_30d_cogs' && !resolvedMap.has(m.expected),
  );
  if (has30dCogsExpected && applySmartDefaults) {
    if (!outputHeaders.includes(has30dCogsExpected.expected)) {
      outputHeaders.push(has30dCogsExpected.expected);
    }
    appliedFallbacks.push(`${has30dCogsExpected.expected} derived from Unit Cost × 30d Units`);
    for (const row of normalizedRows) {
      const costVal = parseNumberSafe(row['Unit Cost']).value ?? 10;
      const units30d = parseNumberSafe(row['Last 30d Units Sold']).value ?? 20;
      row[has30dCogsExpected.expected] = Number((costVal * units30d).toFixed(2));
    }
  }

  return {
    csv: stringifyCsv(outputHeaders, normalizedRows),
    transformed: true,
    dataRowCount: normalizedRows.length,
    skippedNoiseRows,
    appliedAliases,
    appliedFallbacks,
  };
}
