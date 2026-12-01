/**
 * 人形の工房 その4: 体つきの案を並べた写真を撮る（scripts/body-workshop.html を開発用サーバーで開いて撮る）。
 *
 *   node scripts/body-workshop.mjs --out=フォルダ --round=往復の番号 [--kinds=views,small,motion]
 *
 * 出来るもの: views-<往復>.jpg（立ち絵と5つの全身を、正面・斜め前・横で）、small-<往復>.jpg（場面4でスマホに映る大きさ）、
 * motion-<往復>.jpg（A・B・C の歩く途中と座った所）。案は scripts/body-workshop-variants.js に書く。
 */
import { createServer } from 'vite';
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
if (!args.out || !args.round) {
  console.error('使い方: node scripts/body-workshop.mjs --out=フォルダ --round=往復の番号 [--kinds=views,small,motion]');
  process.exit(1);
}
fs.mkdirSync(args.out, { recursive: true });
const server = await createServer({ logLevel: 'warn', server: { port: 5252, strictPort: false, hmr: false, watch: { ignored: ['**/*'] } } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch();
const kinds = (args.kinds ?? 'views,small,motion').split(',');
await Promise.all(
  kinds.map(async (kind) => {
    const page = await browser.newPage({ viewport: { width: 2000, height: 1200 }, deviceScaleFactor: kind === 'small' ? 3 : 1 });
    page.on('pageerror', (e) => { console.error(kind, e.message); process.exit(1); });
    page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && console.error(kind, m.text()));
    await page.goto(`${base}scripts/body-workshop.html?round=${args.round}&kind=${kind}${args.zoom ? `&zoom=${args.zoom}` : ''}${args.who ? `&who=${args.who}` : ''}`);
    await page.waitForFunction(() => window.done, null, { timeout: 240000 });
    const name = `${kind}${args.zoom ? `-${args.zoom}` : ''}-${args.round}.jpg`;
    await page.locator('#out').screenshot({ path: path.join(args.out, name), type: 'jpeg', quality: 88 });
    console.log(name);
    await page.close();
  }),
);
await browser.close();
await server.close();
