# StockGuard Free Shopify Inventory & CSV Rescue Tools

A 100% browser-based, zero-upload SEO diagnostic toolkit of **32 interactive Shopify micro-tools** built as the organic merchant acquisition hub for **[StockGuard](https://stockguard.fly.dev/product)**.

- **Live Hub**: `https://tomphere.github.io/shopify-inventory-tools/`
- **Product Landing Page**: `https://stockguard.fly.dev/product`
- **Support & Docs**: `https://stockguard.fly.dev/support`
- **Contact**: `hello.blueoceanstar@gmail.com`

---

## Why Merchants Use It

- **Privacy-First (`100% Browser-Only`)**: All CSV parsing, BOM/encoding repair, bundle BOM bottleneck calculation, ABC Pareto ranking, and barcode checksum math run purely in local JavaScript memory. No merchant pricing, COGS, or SKU feeds ever touch a server.
- **Instant `<50ms` Diagnostics**: Every tool ships with a **Load Sample Faulty Shopify CSV / Demo Data** button so visitors see real errors highlighted immediately and can download a repaired Shopify-ready CSV in one click.
- **Built-In Conversion Funnel**: Diagnostic reports link contextually to StockGuard (`?utm_source=free_tools&utm_medium=seo&utm_campaign=<slug>`), highlighting the **Free `$0` Sandbox Plan Forever**, **20% Zero-Out Circuit Breaker**, **1-Click Rollback & Zero-Write Uninstall**, and **Real-Time Shared-Component Bundle Sync** (`Starter $19/mo` · `Growth $39/mo` · `Pro $79/mo`, 14-day free trial).

---

## All 32 Free Micro-Tools

### 1. CSV Import & Zero-Out Rescue (10 Tools)
1. `shopify-csv-zero-stock-checker` — Detect active SKUs overwritten to `0` by supplier CSVs or `"N/A"` cells
2. `shopify-inventory-csv-validator` — Validate Shopify Inventory CSV headers, location rows & formula injection
3. `supplier-feed-na-blank-sanitizer` — Clean `"N/A"`, `"null"`, blanks & negative stock before import
4. `shopify-csv-utf8-bom-encoding-fixer` — Repair Excel mojibake, UTF-8 BOM & semicolon `;` delimiters
5. `shopify-duplicate-sku-barcode-finder` — Scan thousands of rows for duplicate SKUs & GTIN collisions
6. `shopify-product-csv-diff-viewer` — Diff old vs. new Shopify CSV prices, inventory & active/draft statuses
7. `matrixify-to-shopify-native-csv-mapper` — Convert Matrixify exports into clean native Shopify CSVs
8. `shopify-variant-option-limit-checker` — Check variant caps, 3-option limits & duplicate option combos
9. `shopify-bulk-price-compare-at-validator` — Block inverted `Compare-at` pricing & accidental `$0.00` giveaways
10. `shopify-unmapped-supplier-sku-matcher` — Match exact, hyphen-mismatched (`SKU-001` vs `SKU001`) & unmapped SKUs

### 2. Bundle BOM & Multi-Location Sync (8 Tools)
11. `shopify-bundle-bottleneck-calculator` — Compute `floor((avail - buffer) / qty)` per bundle & limiting part
12. `shared-component-oversell-simulator` — Model concurrent burst oversell risk on shared hero parts
13. `multi-location-safety-stock-allocator` — Reserve safety stock & allocate inventory across warehouses
14. `fulfillment-location-move-impact-calculator` — Reconcile `fulfillment_orders/moved` cross-location ledger drift
15. `flash-sale-inventory-buffer-calculator` — Size BFCM & drop holdback buffers against checkout bursts
16. `master-child-sku-sync-ratio-calculator` — Sync single, 3-pack, 6-pack & 12-case child SKUs from master stock
17. `backorder-restock-eta-date-generator` — Calculate buffered warehouse ETAs (skipping weekends) + metafield CSV
18. `zero-out-circuit-breaker-threshold-tuner` — Statistically tune your optimal circuit-breaker wipeout threshold %

### 3. Inventory Turnover, Stockout Cost & ROP/EOQ (8 Tools)
19. `shopify-stockout-lost-revenue-calculator` — Quantify lost margin, wasted ads & repeat LTV during stockouts
20. `overselling-refund-chargeback-cost-estimator` — Calculate unrefunded Stripe/Shopify fees, support & chargebacks
21. `shopify-reorder-point-rop-calculator` — Compute safety stock, exact Reorder Points (ROP) & PO quantities
22. `economic-order-quantity-eoq-shopify` — Optimize EOQ with supplier MOQ & case-pack rounding
23. `dead-stock-carrying-cost-calculator` — Measure tied-up capital & break-even clearance discount rates
24. `abc-inventory-classification-analyzer` — Pareto 80/15/5 ABC tiering with Grade-A stockout alerts
25. `gmroi-gross-margin-inventory-return` — Measure Gross Margin Return on Inventory Investment by SKU
26. `days-sales-of-inventory-dsi-calculator` — Calculate financial DSI, days of supply & stockout countdowns

### 4. Catalog Compliance, GTIN & Shipping Data (6 Tools)
27. `gtin-upc-ean-check-digit-validator` — GS1 Mod-10 check-digit verification & Excel `E+12` corruption alerts
28. `shopify-sku-naming-convention-generator` — Generate collision-free structured Shopify SKUs in bulk
29. `shopify-shipping-weight-unit-converter` — Convert `g / kg / lb / oz` & reconcile `Variant Grams`
30. `shopify-image-url-broken-link-syntax-checker` — Fix `http://`, raw spaces, Drive/Dropbox links & missing alt text
31. `shopify-seo-handle-slug-cleaner` — Clean product handles & export Shopify `301` Redirects CSV
32. `pre-uninstall-inventory-backup-checklist` — Timestamped FNV-1a checksum backup & uninstall safety checklist

---

## Development & Verification

```bash
npm install
npm run typecheck
npm test
npm run build
```

`npm run build` runs Next.js static export (`output: 'export'`, `basePath: '/shopify-inventory-tools'`) into `./out` and executes `scripts/verify-static-build.mjs` to validate all 32 pre-rendered tool HTML files, canonical tags, `SoftwareApplication` + `FAQPage` JSON-LD schemas, `sitemap.xml`, `robots.txt`, and static asset references.

See [`REDDIT_AND_COMMUNITY_PLAYBOOK.md`](./REDDIT_AND_COMMUNITY_PLAYBOOK.md) for organic `r/shopify` and Shopify Community response templates mapped to every tool.
