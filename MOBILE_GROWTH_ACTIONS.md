# 📱 手机端一键推进清单（StockGuard Free Shopify Tools 获客加速器）

所有代码升级、OG 分享图、Favicon、IndexNow 自动推送与每日社区雷达均已由系统全自动部署就绪。以下是 **仅需手机浏览器、10 分钟内即可完成** 的高 ROI 冷启动动作（按收益从高到低排序）。

---

## 动作 1：Bing 站长平台一键导入（2 分钟 · 抢占 Bing + ChatGPT Search 收录）
1. 手机打开 `https://www.bing.com/webmasters/`
2. 点击 **Sign in → Google**（使用与 GSC 相同的 Google 账号）
3. 点击 **Import from Google Search Console** → 授权 → 勾选 `https://tomphere.github.io/shopify-inventory-tools/` → 点击 **Import** 完成！
   > ✅ 我们的 IndexNow 密钥已在根域和子域部署就绪，导入后每次更新都会自动秒级推送给 Bing 与 AI 搜索。

---

## 动作 2：社区首发帖（直接复制粘贴 · 拿到第一批真实卖家与外链）

### 模板 A：IndieHackers / r/SideProject / X (Twitter) 首发短帖
```text
Built 32 free, 100% browser-only Shopify inventory & CSV rescue tools (zero server uploads, <50ms diagnostics).

Shopify merchants kept telling me the same horror stories:
- Supplier CSVs with "N/A" cells wiping active bestsellers to 0 stock
- Excel silently turning 13-digit EAN barcodes into 8.90E+12
- Shared-component bundles overselling during flash sales

Every tool has a 1-click "Load Sample Faulty CSV" button and free repaired CSV download:
https://tomphere.github.io/shopify-inventory-tools/

Built as the free utility hub for StockGuard (automated 20% zero-out circuit breaker & 1-click rollback). Feedback welcome!
```

### 模板 B：免费 SaaS / 工具目录提交文案（AlternativeTo / SaaSHub / Uneed / MicroLaunch）
- **Name**: `StockGuard Free Shopify Tools`
- **URL**: `https://tomphere.github.io/shopify-inventory-tools/`
- **Tagline (60 chars)**: `32 Free Browser-Only Shopify CSV, Bundle & Inventory Tools`
- **Short Description**:
  ```text
  A free, privacy-first suite of 32 client-side Shopify diagnostic tools that run 100% in your browser (zero file uploads). Catch supplier "N/A" CSV zero-outs before import, fix Excel UTF-8 BOM & semicolon encoding, calculate shared-component bundle bottlenecks, validate UPC/EAN check digits, and forecast ROP, EOQ, and stockout revenue loss.
  ```
- **Pricing**: `Free`
- **Category / Tags**: `Shopify`, `E-commerce`, `Inventory Management`, `CSV Tools`, `Free Online Tools`

---

## 动作 3：手机发布 2 篇高权重外链长文（Dev.to / Medium / Hashnode）
仓库 `content/` 目录已为您写好 2 篇完整英文 SEO 外链长文，手机打开 GitHub App 复制全文粘贴发布即可：
1. `content/article-01-shopify-csv-zero-out-rescue.md`
2. `content/article-02-shopify-shared-bundle-oversell.md`

---

## 动作 4：后续随时手机 1 分钟开启免费流量统计（可选）
我们的代码已内置零 Cookie 埋点钩子（支持 **Cloudflare Web Analytics** 或 **GA4**）：
- 注册 Cloudflare Web Analytics（免费）或 GA4 拿到 Token / Measurement ID；
- 在手机打开 `https://github.com/tomphere/shopify-inventory-tools/settings/variables/actions`；
- 点 **New repository variable**，添加：
  - Name: `NEXT_PUBLIC_GA_MEASUREMENT_ID`（或 `NEXT_PUBLIC_CF_BEACON_TOKEN`）
  - Value: 您的 `G-XXXXXXXXXX`（或 Cloudflare Token）
- 重新触发一次 Actions 即可生效，自动记录 `tool_sample_loaded`、`tool_diagnostic_run`、`tool_csv_downloaded` 与 `stockguard_cta_clicked` 转化漏斗事件！
