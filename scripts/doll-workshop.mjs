/**
 * 人形の工房 その5: つなぎ目の無い人形の案を写真に撮る（scripts/doll-workshop.html を開発用サーバーで開いて撮る）。
 *
 *   node scripts/doll-workshop.mjs --out=フォルダ --round=往復の番号 [--who=touma] [--kinds=views,nude,small,motion,check]
 *
 * 出来るもの: <人物>-<往復>-<種類>.jpg
 *   views 立ち絵・KayKit・案の4つの向き / nude 体だけ（ひじとひざを曲げた姿も） / small スマホに映る大きさ /
 *   motion 歩く・座る・うつむく / check 関節を大きく曲げた姿（自分で点検する用）
 * 案は scripts/doll-workshop-variants.js に書く。
 */
import { createServer } from 'vite';
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const s = a.replace(/^--/, ''); const i = s.indexOf('='); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; }));
if (!args.out || !args.round) {
  console.error('使い方: node scripts/doll-workshop.mjs --out=フォルダ --round=往復の番号 [--who=touma] [--kinds=views,nude,small,motion,check]');
  process.exit(1);
}
fs.mkdirSync(args.out, { recursive: true });
const server = await createServer({ logLevel: 'warn', server: { port: 5252, strictPort: false, hmr: false, watch: { ignored: ['**/*'] } } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch();
const who = args.who ?? 'touma';
const kinds = (args.kinds ?? 'views,nude,small,motion').split(',');
await Promise.all(
  kinds.map(async (kind) => {
    const page = await browser.newPage({ viewport: { width: 2400, height: 1800 }, deviceScaleFactor: kind === 'small' ? 3 : 1 });
    page.on('pageerror', (e) => console.error(kind, e.message));
    page.on('console', (m) => m.type() === 'error' && console.error(kind, m.text()));
    const t0 = Date.now();
    await page.goto(`${base}scripts/doll-workshop.html?who=${who}&round=${args.round}&kind=${kind}${args.q ? `&${args.q}` : ''}`);
    await page.waitForFunction(() => window.done, null, { timeout: 300000 });
    const name = `${who}-${args.round}-${kind}.jpg`;
    await page.locator('#out').screenshot({ path: path.join(args.out, name), type: 'jpeg', quality: 88 });
    console.log(name, `${((Date.now() - t0) / 1000).toFixed(1)}s`);
    await page.close();
  }),
);
await browser.close();
await server.close();
