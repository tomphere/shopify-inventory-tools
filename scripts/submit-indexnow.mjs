import fs from 'node:fs';
import path from 'node:path';

const HOST = 'tomphere.github.io';
const INDEXNOW_KEY = '9f4c2a8e7b1d6053a9e24c8b1f7d3a6e';
const KEY_LOCATION = `https://${HOST}/${INDEXNOW_KEY}.txt`;
const SITEMAP_TXT = path.resolve(process.cwd(), 'out', 'sitemap.txt');

async function main() {
  let urlList = [];
  if (fs.existsSync(SITEMAP_TXT)) {
    urlList = fs
      .readFileSync(SITEMAP_TXT, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith(`https://${HOST}/`));
  }

  if (urlList.length === 0) {
    console.error('❌ No URLs found in out/sitemap.txt. Run npm run build first.');
    process.exit(1);
  }

  // Also include the root portal page
  if (!urlList.includes(`https://${HOST}/`)) {
    urlList.unshift(`https://${HOST}/`);
  }

  const payload = {
    host: HOST,
    key: INDEXNOW_KEY,
    keyLocation: KEY_LOCATION,
    urlList,
  };

  console.log(`📡 Submitting ${urlList.length} URLs to IndexNow (${KEY_LOCATION})...`);

  const response = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(payload),
  });

  const bodyText = await response.text().catch(() => '');
  console.log(`IndexNow response: HTTP ${response.status} ${response.statusText}${bodyText ? ` — ${bodyText}` : ''}`);

  if (response.status >= 200 && response.status < 300) {
    console.log('✅ IndexNow submission accepted (Bing, Yandex, Seznam, Naver & AI Search notified).');
    return;
  }

  console.warn('⚠️ IndexNow returned non-2xx status; continuing without blocking deploy.');
}

main().catch((err) => {
  console.warn('⚠️ IndexNow submission encountered a network error:', err instanceof Error ? err.message : err);
});
