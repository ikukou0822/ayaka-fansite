// 視訊回憶頁（calls.html）的品質檢查（headless Chromium + Playwright），寫法和 scripts/qa-games.js 相同。
// 先在另一個終端機執行 python3 -m http.server 8000 --bind 127.0.0.1，接著：
//   node scripts/qa-calls.js http://127.0.0.1:8000/ qa-output/calls
// 無法下載 Playwright 內建的瀏覽器時：QA_CHROME_PATH=/path/to/chrome node scripts/qa-calls.js …
// 截圖與 report.json 會放在指定的資料夾（qa-output/ 已在 .gitignore；截圖裡有照片，不要放進 repo）。
//
// 檢查的重點：小標的寫法和網站主人指定的相同；每一組的張數與順序和資料相同；格子裡沒有圖說；
// 版面沒有裁掉任何一張的畫面、挑到的 WebP 不比 JPEG 大；放大檢視的鍵盤、觸控與宣告；
// 日文／中文、深色模式、各種寬度不出現橫向捲軸；CSP 實測、不連到別的網站；noindex, noimageindex；停用 JavaScript 與資料壞掉時的畫面；axe。
// 短片（無聲）：按下播放之前不請求影片檔；播放、暫停、播完、再播一次；離開那張照片或關閉時整個拿掉；鍵盤、觸控、中文、減少動態效果；
// 載入失敗時照片留著；各種寬度與文字放大下播放鈕不超出畫面。
// 頁首的導覽、選單與鍵盤焦點（和首頁是同一條）由 scripts/qa-nav.js 的 calls() 檢查，在最後一節呼叫。
'use strict';
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const baseUrl = (process.argv[2] || 'http://127.0.0.1:8000/').replace(/\/?$/, '/');
const outDir = process.argv[3] || path.join(__dirname, '..', 'qa-output', 'calls');
const callsUrl = baseUrl + 'calls.html';
const origin = new URL(baseUrl).origin;
fs.mkdirSync(outDir, { recursive: true });

let axeSource = null;
try { axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'); } catch (e) { /* optional */ }

// data.js 與 calls-data.js：和頁面上的結果比對用
global.window = {};
require(path.join(__dirname, '..', 'data.js'));
require(path.join(__dirname, '..', 'calls-data.js'));
const DATA = global.window.SITE_DATA;
const CALLS = global.window.CALLS_DATA;
const UI = DATA.ui;
// 這一頁的 CSP 比首頁多一項 media-src 'self'（短片）；其餘相同
const HOME_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; upgrade-insecure-requests; require-trusted-types-for 'script'; trusted-types 'none'";
const CSP = HOME_CSP.replace("img-src 'self'; ", "img-src 'self'; media-src 'self'; ");

/** 頁面上應該有的每一組（和 calls.js 的 buildModel 相同的規則）：calls-data.js 的各組，最後接 data.js 的 callPhotos */
const GROUPS = CALLS.groups.map((g) => ({
  date: g.date, round: g.round || null, pose: g.pose || null, count: g.photos.length,
  items: (g.official ? [{ photo: g.official, kind: 'official' }] : []).concat(g.photos.map((photo) => ({ photo, kind: 'call' }))),
}));
if (DATA.callPhotos && DATA.callPhotos.items.length) {
  GROUPS.push({ date: DATA.callPhotos.date, round: null, pose: null, count: DATA.callPhotos.items.length, items: DATA.callPhotos.items.map((photo) => ({ photo, kind: 'call' })) });
}
const TOTAL_TILES = GROUPS.reduce((n, g) => n + g.items.length, 0);
const fill = (tpl, params) => tpl.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
const heading = (g, lang) => g.date.split('-').join('.')
  + (g.round ? '\u3000' + fill(UI.callsRound[lang], { n: g.round }) : '')
  + (g.pose ? fill(UI.callsPose[lang], { pose: g.pose[lang] }) : '');
const longDate = (str, lang) => { const [y, m, d] = str.split('-').map(Number); return lang === 'zh' ? `${y} 年 ${m} 月 ${d} 日` : `${y}年${m}月${d}日`; };
const colsFor = (width) => (width < 600 ? 3 : width < 1000 ? 4 : 5);

const report = { baseUrl, pass: [], fail: [], warn: [], info: {}, screenshots: [] };
const ok = (name, cond, detail) => { (cond ? report.pass : report.fail).push(detail && !cond ? `${name}: ${detail}` : name); return !!cond; };

async function newPage(browser, opts = {}) {
  const context = await browser.newContext({
    viewport: { width: opts.width || 375, height: opts.height || ((opts.width || 375) < 700 ? 812 : 900) },
    deviceScaleFactor: opts.dpr || 1,
    colorScheme: opts.colorScheme || 'light',
    reducedMotion: opts.reducedMotion || 'no-preference',
    hasTouch: !!opts.hasTouch,
    isMobile: !!opts.isMobile,
    javaScriptEnabled: opts.javaScriptEnabled !== false,
    locale: 'ja-JP',
    timezoneId: 'Asia/Taipei',
  });
  const page = await context.newPage();
  page.__errors = [];
  page.__requests = [];
  page.__bad = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') page.__errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => page.__errors.push('pageerror: ' + e.message));
  page.on('request', (r) => page.__requests.push(r.url()));
  page.on('response', (r) => { if (r.status() >= 400) page.__bad.push(`${r.status()} ${r.url()}`); });
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations.push(e.violatedDirective + ' blocked ' + (e.blockedURI || 'inline') + ' @' + e.sourceFile + ':' + e.lineNumber);
    });
  });
  return { context, page };
}
async function openCalls(browser, opts = {}) {
  const made = await newPage(browser, opts);
  if (opts.route) { await opts.route(made.page); }
  await made.page.goto(callsUrl, { waitUntil: 'load' });
  if (opts.expectTiles !== false) {
    await made.page.waitForFunction((n) => document.querySelectorAll('.calls-tile').length === n, TOTAL_TILES, { timeout: 10000 });
  }
  if (opts.lang === 'zh') { await switchLang(made.page, 'zh'); }
  return made;
}
async function switchLang(page, lang) {
  await page.click(`.lang-switch__btn[data-lang="${lang}"]`);
  await page.waitForFunction((want) => document.documentElement.lang === want, lang === 'zh' ? 'zh-Hant' : 'ja');
}
/** 把每張照片都載入並畫過一次（lazy 的圖要捲到才會載）；回傳之後頁面回到最上面 */
async function loadAllImages(page) {
  await page.evaluate(async () => {
    document.querySelectorAll('img[loading="lazy"]').forEach((img) => { img.loading = 'eager'; });
    await Promise.all(Array.from(document.images).map((img) => (img.complete ? null : new Promise((res) => { img.onload = img.onerror = res; }))));
    await Promise.all(Array.from(document.images).map((img) => img.decode().catch(() => null)));
  });
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < h; y += 600) { await page.evaluate((yy) => window.scrollTo(0, yy), y); await page.waitForTimeout(40); }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);
}
async function shot(page, name, full) {
  const file = path.join(outDir, name + '.png');
  await page.screenshot({ path: file, fullPage: !!full });
  report.screenshots.push(path.basename(file));
}
async function runAxe(page, name) {
  if (!axeSource) { report.warn.push('axe-core not installed: ' + name); return; }
  await page.evaluate(axeSource);
  const res = await page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
  });
  report.info['axe ' + name] = res;
  ok(`axe: no violations (${name})`, res.length === 0, JSON.stringify(res));
}
/** 頁面上每一組的樣子 */
function groupsState(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('.calls-group')).map((g) => {
    const title = g.querySelector('.calls-group__title');
    return {
      heading: title.textContent,
      labelledby: g.getAttribute('aria-labelledby') === title.id,
      datetime: (title.querySelector('time') || {}).dateTime || null,
      poseSize: title.querySelector('.calls-group__pose') ? parseFloat(getComputedStyle(title.querySelector('.calls-group__pose')).fontSize) : null,
      titleSize: parseFloat(getComputedStyle(title).fontSize),
      count: g.querySelector('.calls-group__count').textContent,
      note: Array.from(g.querySelectorAll('.calls-tile__note')).map((n) => n.textContent),
      tiles: Array.from(g.querySelectorAll('.calls-tile')).map((li) => {
        const btn = li.querySelector('button');
        const img = li.querySelector('img');
        return {
          official: li.classList.contains('calls-tile--official'),
          src: img.getAttribute('src'), alt: img.getAttribute('alt'),
          describedby: btn.getAttribute('aria-describedby'),
          text: li.textContent.trim(),
        };
      }),
    };
  }));
}
// 等到瀏覽器選定並解碼目前這一張，再量尺寸或截圖。
async function waitForLightboxImage(page) {
  await page.waitForFunction(() => {
    const img = document.querySelector('#lightbox-img');
    if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight || !img.currentSrc) return false;
    const expected = new URL(img.src, document.baseURI).pathname.replace(/\.jpe?g$/i, '');
    const actual = new URL(img.currentSrc, document.baseURI).pathname;
    return actual === expected + '.jpg' || (actual.startsWith(expected + '-') &&
      /^-(?:480|800|1024|full)\.webp$/.test(actual.slice(expected.length)));
  }, null, { timeout: 10000 });
  await page.locator('#lightbox-img').evaluate(async (img) => {
    await img.decode();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

function lightboxState(page) {
  return page.evaluate(() => {
    const d = document.querySelector('#lightbox');
    const img = document.querySelector('#lightbox-img');
    return {
      open: d.open, locked: document.body.classList.contains('is-locked'),
      src: img.getAttribute('src'), alt: img.getAttribute('alt'),
      counter: document.querySelector('#lightbox-counter').textContent,
      date: document.querySelector('#lightbox-date').textContent,
      status: document.querySelector('#lightbox-status').textContent,
      focusInside: d.contains(document.activeElement),
      focusId: document.activeElement ? document.activeElement.id : null,
    };
  });
}

(async () => {
  const browser = await chromium.launch(process.env.QA_CHROME_PATH ? { executablePath: process.env.QA_CHROME_PATH } : {});
  const step = async (name, fn) => { try { await fn(); } catch (e) { report.fail.push(`${name} crashed: ${(e.stack || e.message).split('\n').slice(0, 3).join(' | ')}`); } };
  try {
    /* ---------- 1. 內容：小標、張數、順序、沒有圖說（日文與中文） ---------- */
    for (const lang of ['ja', 'zh']) {
      await step(`content ${lang}`, async () => {
        const { context, page } = await openCalls(browser, { width: 1280, lang });
        const state = await groupsState(page);
        ok(`${lang}: 組數＝${GROUPS.length}`, state.length === GROUPS.length, String(state.length));
        ok(`${lang}: 小標和資料相同`, JSON.stringify(state.map((g) => g.heading)) === JSON.stringify(GROUPS.map((g) => heading(g, lang))), JSON.stringify(state.map((g) => g.heading)));
        ok(`${lang}: 張數只算視訊截圖`, JSON.stringify(state.map((g) => g.count)) === JSON.stringify(GROUPS.map((g) => fill(UI.callsCount[lang], { count: g.count }))), JSON.stringify(state.map((g) => g.count)));
        ok(`${lang}: 每組的照片與順序和資料相同（官方合照裁切在第一格）`,
          JSON.stringify(state.map((g) => g.tiles.map((t) => t.src))) === JSON.stringify(GROUPS.map((g) => g.items.map((i) => i.photo.src))));
        ok(`${lang}: 只有官方合照裁切的那一格標成 official`,
          JSON.stringify(state.map((g) => g.tiles.map((t) => t.official))) === JSON.stringify(GROUPS.map((g) => g.items.map((i) => i.kind === 'official'))));
        ok(`${lang}: 替代文字是目前語言的說明`,
          JSON.stringify(state.map((g) => g.tiles.map((t) => t.alt))) === JSON.stringify(GROUPS.map((g) => g.items.map((i) => i.photo['alt_' + lang]))));
        ok(`${lang}: 格子裡沒有圖說——只有官方合照裁切的那一格有一行註記`,
          state.every((g, gi) => g.tiles.every((t, ti) => t.text === (GROUPS[gi].items[ti].kind === 'official' ? UI.callsOfficialNote[lang] : ''))),
          JSON.stringify(state.map((g) => g.tiles.map((t) => t.text).filter(Boolean))));
        ok(`${lang}: 每組都有名稱（aria-labelledby 指向小標）、日期有 datetime`, state.every((g, gi) => g.labelledby && g.datetime === GROUPS[gi].date));
        ok(`${lang}: 每個照片按鈕都有描述（${UI.galleryOpen[lang]}）`, state.every((g) => g.tiles.every((t) => t.describedby === 'calls-hint'))
          && (await page.evaluate(() => document.querySelector('#calls-hint').textContent)) === UI.galleryOpen[lang]);
        ok(`${lang}: 括號裡的姿勢名是小字`, state.filter((g) => g.poseSize !== null).length === GROUPS.filter((g) => g.pose).length
          && state.every((g) => g.poseSize === null || g.poseSize < g.titleSize), JSON.stringify(state.map((g) => [g.poseSize, g.titleSize])));
        const head = await page.evaluate(() => ({
          title: document.title, desc: document.querySelector('meta[name="description"]').content, lang: document.documentElement.lang,
          h1: document.querySelector('h1').textContent, lead: document.querySelector('.calls__lead').textContent,
          h1s: document.querySelectorAll('h1').length, back: document.querySelector('.calls__back a').textContent, backHref: document.querySelector('.calls__back a').getAttribute('href'),
          footer: document.querySelector('#footer-photo').textContent,
          current: document.querySelectorAll('.site-nav [aria-current]').length, navItems: document.querySelectorAll('#site-menu a').length,
          robots: Array.from(document.querySelectorAll('meta[name="robots"]')).map((m) => m.content),
        }));
        ok(`${lang}: 這一頁與頁面上的圖片都不讓搜尋引擎收錄（meta robots 只有一個：noindex, noimageindex）`,
          head.robots.length === 1 && head.robots[0] === 'noindex, noimageindex', JSON.stringify(head.robots));
        ok(`${lang}: 分頁標題、摘要、語言`, head.title === UI.callsDocTitle[lang] && head.desc === UI.callsDescription[lang] && head.lang === (lang === 'zh' ? 'zh-Hant' : 'ja'), JSON.stringify(head));
        ok(`${lang}: 頁面標題與說明沿用相簿第二組的文字`, head.h1 === UI.galleryCallTitle[lang] && head.lead === UI.galleryCallLead[lang] && head.h1s === 1);
        ok(`${lang}: 回到相簿的連結`, head.back === UI.callsBack[lang] && head.backHref === 'index.html#gallery');
        ok(`${lang}: 頁尾的照片說明`, head.footer === DATA.footer.photoNotice[lang]);
        ok(`${lang}: 導覽八項、沒有任何一項標成目前的頁面`, head.navItems === 8 && head.current === 0);
        if (lang === 'ja') {
          // 網站主人 2026-12-19 指定的小標寫法（照字面比對）
          const want = ['2026.12.17', '2026.12.15\u30002回目（頬杖ポーズ）', '2026.12.15\u30001回目（ハートポーズ）'];
          ok('ja: 小標是網站主人指定的寫法', JSON.stringify(state.slice(0, 3).map((g) => g.heading)) === JSON.stringify(want), JSON.stringify(state.slice(0, 3).map((g) => g.heading)));
        }
        ok(`${lang}: console 沒有錯誤或警告`, page.__errors.length === 0, page.__errors.join(' / '));
        await context.close();
      });
    }

    /* ---------- 2. 安全設定實測：CSP、Trusted Types、不連到別的網站、沒有 404 ---------- */
    await step('security', async () => {
      const { context, page } = await openCalls(browser, { width: 1280 });
      await loadAllImages(page);
      await page.locator('.calls-tile__btn').first().click();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Escape');
      const meta = await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]').content);
      ok('CSP 和首頁相同，只多 media-src \'self\'', meta === CSP && CSP !== HOME_CSP, meta);
      const homeMeta = await (await context.request.get(baseUrl + 'index.html')).text();
      ok('首頁的 CSP 沒有 media-src（只有這一頁能播影片）', homeMeta.includes(`content="${HOME_CSP}"`), (homeMeta.match(/Content-Security-Policy" content="([^"]*)"/) || [])[1]);
      const violations = await page.evaluate(() => window.__cspViolations);
      ok('沒有 CSP 違規', violations.length === 0, violations.join(' / '));
      const external = page.__requests.filter((u) => !u.startsWith(origin + '/'));
      ok('所有連線都在同一個網站', external.length === 0, external.join(' / '));
      ok('沒有找不到的檔案（404）', page.__bad.length === 0, page.__bad.join(' / '));
      const errorsBefore = page.__errors.slice();   // 下面的實測會在 console 留下一行「requires 'TrustedHTML'」：那是預期的結果，不算錯誤
      const tt = await page.evaluate(() => { try { document.createElement('div').innerHTML = '<b>x</b>'; return 'allowed'; } catch (e) { return e.name; } });
      ok('Trusted Types 生效：innerHTML 寫不進去', tt === 'TypeError', tt);
      const inline = await page.evaluate(() => ({ style: document.querySelectorAll('[style]').length, handlers: Array.from(document.querySelectorAll('*')).filter((n) => Array.from(n.attributes).some((a) => /^on/i.test(a.name))).length }));
      ok('沒有行內 style 屬性與事件屬性', inline.style === 0 && inline.handlers === 0, JSON.stringify(inline));
      const stored = await page.evaluate(() => ({ keys: Object.keys(window.localStorage), session: window.sessionStorage.length, cookie: document.cookie }));
      ok('不儲存語言以外的東西', stored.keys.every((k) => k === 'ayaka-fansite:lang') && stored.session === 0 && stored.cookie === '', JSON.stringify(stored));
      ok('security: console 沒有錯誤或警告', errorsBefore.length === 0, errorsBefore.join(' / '));
      await context.close();
    });

    /* ---------- 3. 照片：全部載入、版面沒有裁掉畫面、挑到的 WebP 不比 JPEG 大 ---------- */
    for (const view of [{ width: 375, dpr: 1 }, { width: 375, dpr: 2 }, { width: 390, dpr: 3 }, { width: 768, dpr: 2 }, { width: 1280, dpr: 1 }, { width: 1440, dpr: 2 }]) {
      await step(`images ${view.width}@${view.dpr}`, async () => {
        const { context, page } = await openCalls(browser, view);
        await loadAllImages(page);
        const tiles = await page.evaluate(() => Array.from(document.querySelectorAll('.calls-tile')).map((li) => {
          const img = li.querySelector('img');
          const frame = li.querySelector('.calls-tile__frame');
          const r = img.getBoundingClientRect();
          const f = frame.getBoundingClientRect();
          return {
            src: img.getAttribute('src'), current: img.currentSrc.split('/').pop(), loaded: img.complete && img.naturalWidth > 0,
            w: r.width, h: r.height, fw: f.width, fh: f.height, attrW: Number(img.getAttribute('width')), attrH: Number(img.getAttribute('height')),
            fit: getComputedStyle(img).objectFit, inside: r.left >= f.left - 0.5 && r.right <= f.right + 0.5 && r.top >= f.top - 0.5 && r.bottom <= f.bottom + 0.5,
          };
        }));
        const name = `${view.width}px@${view.dpr}x`;
        ok(`${name}: ${TOTAL_TILES} 張都載入`, tiles.length === TOTAL_TILES && tiles.every((t) => t.loaded), JSON.stringify(tiles.filter((t) => !t.loaded).map((t) => t.src)));
        // 版面沒有裁掉畫面：照片在畫面上的長寬比＝檔案的長寬比（誤差 1% 以內），而且整張都在格子裡
        const cropped = tiles.filter((t) => Math.abs((t.w / t.h) / (t.attrW / t.attrH) - 1) > 0.01 || !t.inside);
        ok(`${name}: 每張都整張顯示，版面沒有裁掉畫面`, cropped.length === 0, JSON.stringify(cropped.map((t) => [t.src, Math.round(t.w), Math.round(t.h)])));
        // 挑到的檔案：WebP、檔名裡的寬度比 JPEG 窄（或是同尺寸的 -full），而且夠清楚（不小於畫面上的寬度 × DPR，除非已經是 -full）
        const picked = tiles.map((t) => { const m = t.current.match(/-(480|800|1024|full)\.webp$/); return { ...t, size: m ? m[1] : null }; });
        ok(`${name}: 都是 WebP`, picked.every((t) => t.size), JSON.stringify(picked.filter((t) => !t.size).map((t) => t.current)));
        const upscaled = picked.filter((t) => t.size && t.size !== 'full' && Number(t.size) >= t.attrW);
        ok(`${name}: 沒有挑到比 JPEG 寬的檔案（不放大）`, upscaled.length === 0, JSON.stringify(upscaled.map((t) => t.current)));
        const blurry = picked.filter((t) => t.size && t.size !== 'full' && Number(t.size) < Math.floor(t.w * view.dpr) - 1);
        ok(`${name}: 挑到的尺寸夠清楚`, blurry.length === 0, JSON.stringify(blurry.map((t) => [t.current, Math.round(t.w * view.dpr)])));
        report.info[`picked ${name}`] = picked.reduce((acc, t) => { acc[t.size] = (acc[t.size] || 0) + 1; return acc; }, {});
        ok(`${name}: 沒有找不到的檔案`, page.__bad.length === 0, page.__bad.join(' / '));
        await context.close();
      });
    }

    /* ---------- 4. 版面：欄數、同一列上緣對齊、沒有橫向捲軸、照片按鈕夠大 ---------- */
    for (const width of [280, 320, 375, 599, 600, 768, 999, 1000, 1280, 1440]) {
      for (const lang of ['ja', 'zh']) {
        await step(`layout ${width} ${lang}`, async () => {
          const { context, page } = await openCalls(browser, { width, lang });
          const m = await page.evaluate(() => {
            const de = document.documentElement;
            const grid = document.querySelector('.calls-grid');
            const cells = Array.from(grid.querySelectorAll('.calls-tile')).map((li) => { const r = li.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: r.width }; });
            const rows = {};
            cells.forEach((c) => { (rows[c.y] = rows[c.y] || []).push(c); });
            const buttons = Array.from(document.querySelectorAll('.calls-tile__btn')).map((b) => b.getBoundingClientRect());
            const title = document.querySelector('.calls__title');
            return {
              overflow: de.scrollWidth - de.clientWidth, cols: Object.values(rows)[0].length,
              minBtn: Math.min.apply(null, buttons.map((b) => Math.min(b.width, b.height))),
              titleLines: Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight)),
              headings: Array.from(document.querySelectorAll('.calls-group__title')).map((h) => Math.round(h.getBoundingClientRect().height / parseFloat(getComputedStyle(h).lineHeight))),
            };
          });
          const name = `${width}px ${lang}`;
          ok(`${name}: 沒有橫向捲軸`, m.overflow <= 0, String(m.overflow));
          ok(`${name}: ${colsFor(width)} 欄`, m.cols === colsFor(width), String(m.cols));
          ok(`${name}: 照片按鈕不小於 76px`, m.minBtn >= 76, String(Math.round(m.minBtn)));
          if (width >= 375) { ok(`${name}: 小標都在一行`, m.headings.every((n) => n === 1), JSON.stringify(m.headings)); }
          await context.close();
        });
      }
    }

    /* ---------- 5. 放大檢視：滑鼠、鍵盤、循環、宣告、焦點、觸控 ---------- */
    await step('lightbox keyboard', async () => {
      const { context, page } = await openCalls(browser, { width: 1280 });
      const gi = GROUPS.findIndex((g) => g.items[0].kind === 'official');   // 有官方合照裁切的那一組
      const group = GROUPS[gi];
      const total = group.items.length;
      const tiles = page.locator('.calls-group').nth(gi).locator('.calls-tile__btn');
      // 鍵盤：Tab 走到這一組的第一張、Enter 開啟
      await tiles.first().focus();
      await page.keyboard.press('Enter');
      let s = await lightboxState(page);
      ok('Enter 開啟放大檢視（modal、鎖住頁面捲動、焦點在燈箱裡）', s.open && s.locked && s.focusInside, JSON.stringify(s));
      ok('第一張是官方合照裁切：計數包含它', s.counter === `1 / ${total}` && s.src === group.items[0].photo.src, JSON.stringify(s));
      ok('官方合照裁切的日期標籤', s.date === fill(UI.callsOfficialCaptionDate.ja, { date: longDate(group.date, 'ja') }), s.date);
      ok('宣告：幾張中的第幾張與說明', s.status === fill(UI.lightboxAnnounce.ja, { current: 1, total, caption: group.items[0].photo.alt_ja }), s.status);
      ok('照片的替代文字', s.alt === group.items[0].photo.alt_ja, s.alt);
      await page.keyboard.press('ArrowRight');
      s = await lightboxState(page);
      ok('→ 下一張是第一張視訊截圖，標籤換成視訊截圖', s.counter === `2 / ${total}` && s.src === group.items[1].photo.src && s.date === fill(UI.callPhotoCaptionDate.ja, { date: longDate(group.date, 'ja') }), JSON.stringify(s));
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      s = await lightboxState(page);
      ok('← 從第一張往前會回到這一組的最後一張（在組內循環）', s.counter === `${total} / ${total}` && s.src === group.items[total - 1].photo.src, JSON.stringify(s));
      await page.keyboard.press('ArrowRight');
      s = await lightboxState(page);
      ok('→ 從最後一張往後回到第一張', s.counter === `1 / ${total}`, s.counter);
      // Tab 在燈箱裡循環
      const seen = [];
      for (let i = 0; i < 5; i++) { await page.keyboard.press('Tab'); seen.push((await lightboxState(page)).focusId); }
      ok('Tab 留在燈箱裡循環', seen.every((id) => /^lightbox-(prev|close|next)$/.test(id)) && new Set(seen).size === 3, seen.join(','));
      await page.keyboard.press('Shift+Tab');
      ok('Shift+Tab 也留在燈箱裡', (await lightboxState(page)).focusInside);
      // 放大後的照片整張顯示
      await waitForLightboxImage(page);
      const fit = await page.evaluate(() => { const i = document.querySelector('#lightbox-img'); const r = i.getBoundingClientRect(); return { ratio: r.width / r.height, natural: i.naturalWidth / i.naturalHeight, fit: getComputedStyle(i).objectFit, vw: window.innerWidth, vh: window.innerHeight, w: r.width, h: r.height }; });
      ok('放大後整張顯示', Math.abs(fit.ratio / fit.natural - 1) < 0.01 && fit.w <= fit.vw && fit.h <= fit.vh, JSON.stringify(fit));
      const cover = await page.evaluate(() => { const r = document.querySelector('#lightbox').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), window.innerWidth, window.innerHeight]; });
      ok('燈箱蓋滿整個畫面（頁面捲到中間時也一樣）', cover[0] === 0 && cover[1] === 0 && cover[2] === cover[4] && cover[3] === cover[5], JSON.stringify(cover));
      await page.waitForTimeout(600);   // 用鍵盤把焦點移到照片時頁面會平滑捲動：等它停下來再截圖
      await shot(page, 'lightbox-ja-light-1280');
      await runAxe(page, 'lightbox ja-light-1280');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open && !document.body.classList.contains('is-locked'));
      s = await lightboxState(page);
      const backOnTile = await page.evaluate((i) => document.activeElement === document.querySelectorAll('.calls-group')[i].querySelector('.calls-tile__btn'), gi);
      ok('Esc 關閉：解除鎖定、焦點回到原本那張照片', !s.open && !s.locked && backOnTile, JSON.stringify(s));
      // 滑鼠：點另一組的第三張、按鈕切換、點照片外面關閉
      const other = GROUPS.findIndex((g, i) => i !== gi);
      await page.locator('.calls-group').nth(other).locator('.calls-tile__btn').nth(2).click();
      s = await lightboxState(page);
      ok('點照片開啟：計數是那一組的', s.open && s.counter === `3 / ${GROUPS[other].items.length}` && s.src === GROUPS[other].items[2].photo.src, JSON.stringify(s));
      await page.click('#lightbox-next');
      ok('「下一張」按鈕', (await lightboxState(page)).counter === `4 / ${GROUPS[other].items.length}`);
      await page.click('#lightbox-prev');
      ok('「上一張」按鈕', (await lightboxState(page)).counter === `3 / ${GROUPS[other].items.length}`);
      await page.mouse.click(8, 450);
      await page.waitForFunction(() => !document.querySelector('#lightbox').open && !document.body.classList.contains('is-locked'));
      ok('點照片外面關閉', !(await lightboxState(page)).open);
      await page.locator('.calls-tile__btn').first().click();
      await page.click('#lightbox-close');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open && !document.body.classList.contains('is-locked'));
      ok('「關閉」按鈕', !(await lightboxState(page)).open);
      ok('lightbox: console 沒有錯誤或警告', page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    await step('lightbox touch', async () => {
      const { context, page } = await openCalls(browser, { width: 390, dpr: 3, hasTouch: true, isMobile: true, lang: 'zh' });
      await page.locator('.calls-tile__btn').first().tap();
      const total = GROUPS[0].items.length;
      let s = await lightboxState(page);
      ok('手機：點一下開啟', s.open && s.counter === `1 / ${total}`, JSON.stringify(s));
      ok('手機（中文）：日期標籤與宣告是中文', s.date === fill(UI.callPhotoCaptionDate.zh, { date: longDate(GROUPS[0].date, 'zh') })
        && s.status === fill(UI.lightboxAnnounce.zh, { current: 1, total, caption: GROUPS[0].items[0].photo.alt_zh }), JSON.stringify(s));
      const swipe = (from, to) => page.evaluate(([x1, x2]) => {
        const stage = document.querySelector('#lightbox-stage');
        const touch = (x) => new Touch({ identifier: 1, target: stage, clientX: x, clientY: 300 });
        stage.dispatchEvent(new TouchEvent('touchstart', { touches: [touch(x1)], changedTouches: [touch(x1)], bubbles: true }));
        stage.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [touch(x2)], bubbles: true }));
      }, [from, to]);
      await swipe(300, 80);
      ok('往左滑：下一張', (await lightboxState(page)).counter === `2 / ${total}`);
      await swipe(80, 300);
      ok('往右滑：上一張', (await lightboxState(page)).counter === `1 / ${total}`);
      const hint = await page.evaluate(() => ({ keys: getComputedStyle(document.querySelector('.lightbox__hint--keys')).display, touch: getComputedStyle(document.querySelector('.lightbox__hint--touch')).display }));
      ok('手機顯示觸控的操作提示', hint.keys === 'none' && hint.touch !== 'none', JSON.stringify(hint));
      await waitForLightboxImage(page);
      const picked = await page.evaluate(() => document.querySelector('#lightbox-img').currentSrc.split('/').pop());
      report.info['lightbox picked 390@3x'] = picked;
      await shot(page, 'lightbox-zh-light-390');
      await context.close();
    });

    /* ---------- 6. 語言切換：文字全部換掉、設定和首頁共用 ---------- */
    await step('language', async () => {
      const { context, page } = await openCalls(browser, { width: 375 });
      await switchLang(page, 'zh');
      const zh = await groupsState(page);
      ok('切到中文：小標與張數換成中文', zh[1].heading === heading(GROUPS[1], 'zh') && zh[0].count === fill(UI.callsCount.zh, { count: GROUPS[0].count }), JSON.stringify([zh[1].heading, zh[0].count]));
      ok('切換語言不重畫格子（照片不重新載入）', (await page.evaluate(() => document.querySelectorAll('.calls-tile').length)) === TOTAL_TILES);
      const saved = await page.evaluate((key) => window.localStorage.getItem(key), DATA.site.storageKey);
      ok('語言設定存在和首頁相同的鍵', saved === 'zh', String(saved));
      await page.goto(baseUrl + 'index.html', { waitUntil: 'load' });
      ok('回首頁仍是中文', (await page.evaluate(() => document.documentElement.lang)) === 'zh-Hant');
      await context.close();
    });

    /* ---------- 7. 首頁的入口與來回 ---------- */
    await step('home entry', async () => {
      const { context, page } = await newPage(browser, { width: 1280 });
      await page.goto(baseUrl + 'index.html', { waitUntil: 'load' });
      await page.waitForSelector('#gallery-grid-call .gallery__item');
      const entry = await page.evaluate(() => {
        const a = document.querySelector('#gallery-call .gallery-group__more a');
        return a ? { text: a.textContent, href: a.getAttribute('href'), after: !!(document.querySelector('#gallery-grid-call').compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING), links: document.querySelectorAll('a[href="calls.html"]').length } : null;
      });
      ok('首頁：視訊回憶那一組下面有一個入口', !!entry && entry.text === UI.callsEntryCta.ja && entry.href === 'calls.html' && entry.after && entry.links === 1, JSON.stringify(entry));
      ok('首頁不載入這一頁的程式與樣式', !page.__requests.some((u) => /calls(-data)?\.js|calls\.css|photos\/calls\//.test(u)), page.__requests.filter((u) => /calls/.test(u)).join(' / '));
      ok('首頁維持可以被搜尋引擎收錄（沒有 meta robots）', (await page.evaluate(() => document.querySelector('meta[name="robots"]'))) === null);
      await page.click('#gallery-call .gallery-group__more a');
      await page.waitForFunction((n) => document.querySelectorAll('.calls-tile').length === n, TOTAL_TILES);
      ok('入口連到視訊回憶頁', page.url() === callsUrl, page.url());
      await page.click('.calls__back a');
      await page.waitForURL(baseUrl + 'index.html#gallery');
      ok('「回到相簿」回到首頁的相簿區塊', page.url() === baseUrl + 'index.html#gallery', page.url());
      ok('home entry: console 沒有錯誤或警告', page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    /* ---------- 8. 截圖與 axe：淺色／深色、日文／中文、手機／平板／桌機 ---------- */
    for (const view of [
      { width: 375, lang: 'ja', colorScheme: 'light' }, { width: 375, lang: 'zh', colorScheme: 'dark' },
      { width: 768, lang: 'zh', colorScheme: 'light' }, { width: 1280, lang: 'ja', colorScheme: 'light' }, { width: 1280, lang: 'zh', colorScheme: 'dark' },
    ]) {
      await step(`shots ${view.width} ${view.lang} ${view.colorScheme}`, async () => {
        const { context, page } = await openCalls(browser, view);
        await loadAllImages(page);
        const name = `${view.lang}-${view.colorScheme}-${view.width}`;
        await shot(page, 'calls-' + name, true);
        await runAxe(page, name);
        if (view.colorScheme === 'dark') {
          const dark = await page.evaluate(() => ({ bg: getComputedStyle(document.body).backgroundColor, filter: getComputedStyle(document.querySelector('.calls-tile__img')).filter }));
          ok(`深色模式（${view.width}）：深色底、照片壓暗一點`, dark.bg === 'rgb(26, 23, 28)' && /brightness/.test(dark.filter), JSON.stringify(dark));
        }
        await context.close();
      });
    }

    /* ---------- 9. 停用 JavaScript、資料壞掉、site.webp 關掉、被 iframe 嵌入 ---------- */
    await step('no js', async () => {
      const { context, page } = await openCalls(browser, { width: 375, javaScriptEnabled: false, expectTiles: false });
      const s = await page.evaluate(() => ({
        notice: Array.from(document.querySelectorAll('.noscript')).map((n) => getComputedStyle(n).display !== 'none' && n.textContent.trim().length > 0),
        main: getComputedStyle(document.querySelector('.calls')).display, nav: getComputedStyle(document.querySelector('.site-nav')).display,
        footer: getComputedStyle(document.querySelector('.site-footer')).display, brand: document.querySelector('.brand').getBoundingClientRect().height > 0,
      }));
      ok('停用 JavaScript：只留下提示與字標，不顯示空白的骨架', s.notice.length === 2 && s.notice.every(Boolean) && s.main === 'none' && s.nav === 'none' && s.footer === 'none' && s.brand, JSON.stringify(s));
      await shot(page, 'calls-nojs-375');
      await context.close();
    });
    await step('broken data', async () => {
      const { context, page } = await openCalls(browser, {
        width: 375, expectTiles: false,
        route: (p) => p.route('**/calls-data.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.CALLS_DATA = {' })),
      });
      await page.waitForFunction(() => !!document.querySelector('link[href="nojs.css"]:not(noscript link)'), null, { timeout: 5000 }).catch(() => {});
      const s = await page.evaluate(() => ({ main: getComputedStyle(document.querySelector('.calls')).display, tiles: document.querySelectorAll('.calls-tile').length }));
      ok('calls-data.js 壞掉：退回和停用 JavaScript 相同的畫面', s.main === 'none' && s.tiles === 0, JSON.stringify(s));
      await context.close();
    });
    await step('webp off', async () => {
      const { context, page } = await openCalls(browser, {
        width: 375,
        route: (p) => p.route('**/data.js', async (r) => {
          const res = await r.fetch();
          const body = (await res.text()).replace(/webp: true,/, 'webp: false,');
          await r.fulfill({ response: res, body });
        }),
      });
      await loadAllImages(page);
      const s = await page.evaluate(() => Array.from(document.querySelectorAll('.calls-tile img')).map((i) => ({ cur: i.currentSrc.split('/').pop(), ok: i.naturalWidth > 0, sources: i.parentNode.querySelectorAll('source').length })));
      ok('site.webp 關掉時改用 JPEG，全部載得出來', s.length === TOTAL_TILES && s.every((i) => /\.jpg$/.test(i.cur) && i.ok && i.sources === 0), JSON.stringify(s.filter((i) => !/\.jpg$/.test(i.cur) || !i.ok).slice(0, 3)));
      await context.close();
    });
    await step('framed', async () => {
      const { context, page } = await newPage(browser, { width: 375 });
      await page.route('**/frame-test.html', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>frame</title><iframe src="calls.html" width="360" height="600" sandbox="allow-scripts allow-same-origin"></iframe>' }));
      await page.goto(baseUrl + 'frame-test.html', { waitUntil: 'load' });
      const frame = page.frames().find((f) => /calls\.html$/.test(f.url()));
      await frame.waitForSelector('.framed-notice', { timeout: 5000 });
      const s = await frame.evaluate(() => ({ tiles: document.querySelectorAll('.calls-tile, img').length, link: (document.querySelector('.framed-notice__link') || {}).target }));
      ok('被 iframe 嵌入時不顯示照片，只留下開啟連結', s.tiles === 0 && s.link === '_top', JSON.stringify(s));
      await context.close();
    });

    /* ---------- 10. 短片（無聲）：按了才下載；播放、暫停、播完、再播；離開就拿掉；鍵盤；載入失敗時照片留著 ---------- */
    const CLIPS = [];
    GROUPS.forEach((group, gi) => {
      const index = group.items.findIndex((item) => item.photo.clip);
      if (index >= 0) { CLIPS.push({ gi, index, group, photo: group.items[index].photo, clip: group.items[index].photo.clip, id: group.date + (group.round ? '-' + group.round : '') }); }
    });
    // 資料裡一支短片都沒有時（例如網站主人把短片都拿掉了），這一節整個不執行。要有哪幾支，由 test/clips.test.js 的「目前的內容」把關
    const clipStep = (name, fn) => (CLIPS.length ? step(name, fn) : null);
    if (!CLIPS.length) { report.info['clips'] = '資料裡沒有短片：第 10 節（短片）沒有執行'; }
    const mp4Requests = (page) => page.__requests.filter((u) => /\.mp4(?:[?#]|$)/i.test(u));
    const clipMeta = (clip, lang) => fill(UI.callsClipMeta[lang], { seconds: Math.max(1, Math.round(clip.duration)) });
    const overlap = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
    const clipState = (page) => page.evaluate(() => {
      const rect = (n) => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
      const v = document.querySelector('.calls-clip__video');
      const row = document.querySelector('#lightbox-clip');
      const btn = document.querySelector('#lightbox-clip-btn');
      return {
        videos: document.querySelectorAll('video').length,
        video: v ? {
          shown: v.classList.contains('is-shown') && getComputedStyle(v).visibility === 'visible',
          hidden: getComputedStyle(v).visibility === 'hidden', focused: document.activeElement === v, seeking: v.seeking, network: v.networkState, attr: [v.getAttribute('width'), v.getAttribute('height')],
          paused: v.paused, ended: v.ended, time: v.currentTime, muted: v.muted, loop: v.loop, autoplay: v.autoplay, controls: v.controls,
          src: v.getAttribute('src'), rect: rect(v), ariaHidden: v.getAttribute('aria-hidden'), tabindex: v.getAttribute('tabindex'),
          audioBytes: v.webkitAudioDecodedByteCount || 0, width: v.videoWidth, height: v.videoHeight, duration: v.duration,
        } : null,
        img: rect(document.querySelector('#lightbox-img')),
        rowHidden: row.hidden && getComputedStyle(row).display === 'none', rowShown: !row.hidden && getComputedStyle(row).display !== 'none',
        button: btn.textContent, buttonRect: rect(btn),
        date: document.querySelector('#lightbox-date').textContent,
        buttonHit: (() => { const r = btn.getBoundingClientRect(); const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!el && (el === btn || btn.contains(el)); })(),
        meta: document.querySelector('#lightbox-clip-meta').textContent,
        status: document.querySelector('#lightbox-clip-status').textContent,
        desc: document.querySelector('#lightbox-clip-desc').textContent,
        describedby: btn.getAttribute('aria-describedby'),
        // 短片的狀態有自己的宣告區；照片的「第幾張」留在原本的宣告區
        live: document.querySelector('#lightbox-clip-live').textContent,
        photoLive: document.querySelector('#lightbox-status').textContent,
        hasClip: document.querySelector('#lightbox').classList.contains('has-clip'),
        stagePos: getComputedStyle(document.querySelector('#lightbox-stage')).position, captionPos: getComputedStyle(document.querySelector('.lightbox__caption')).position,
        hints: Array.from(document.querySelectorAll('.lightbox__hint')).filter((n) => getComputedStyle(n).display !== 'none').map(rect),
        view: { w: document.documentElement.clientWidth, h: window.innerHeight },
        overflowY: document.querySelector('#lightbox').scrollHeight - document.querySelector('#lightbox').clientHeight,
        focusId: document.activeElement ? document.activeElement.id : null,
        focusInside: document.querySelector('#lightbox').contains(document.activeElement),
        nav: ['#lightbox-prev', '#lightbox-close', '#lightbox-next'].map((sel) => rect(document.querySelector(sel))),
        overflowX: document.querySelector('#lightbox').scrollWidth - document.querySelector('#lightbox').clientWidth,
      };
    });
    // 等到要看的那個狀態真的出現才往下：按鈕的字是最後才更新的（事件處理完才會換），不假設它已經換好
    const waitButton = (page, text, timeout) => page.waitForFunction((want) => document.querySelector('#lightbox-clip-btn').textContent === want, text, { timeout: timeout || 15000 });
    const waitPlaying = (page) => page.waitForFunction(() => {
      const v = document.querySelector('.calls-clip__video');
      return !!v && v.classList.contains('is-shown') && !v.paused && v.currentTime > 0.2;
    }, null, { timeout: 15000 });
    const waitNoVideo = (page) => page.waitForFunction(() => document.querySelectorAll('video').length === 0, null, { timeout: 5000 });
    const sameBox = (s) => Math.abs(s.video.rect.x - s.img.x) <= 1 && Math.abs(s.video.rect.y - s.img.y) <= 1 && Math.abs(s.video.rect.w - s.img.w) <= 1 && Math.abs(s.video.rect.h - s.img.h) <= 1;
    const openClipPhoto = async (page, c) => {
      const clickedAt = Date.now();
      await page.locator('.calls-group').nth(c.gi).locator('.calls-tile__btn').nth(c.index).click();
      await waitForLightboxImage(page);
      // 等過了打開後的 0.4 秒：這段時間內、同一個位置的點按會被當成「連按的第二下」而不算（calls.js 的 isOpeningRepeat），
      // 接著要按的播放鈕有時候剛好出現在剛才點的位置上
      const rest = 450 - (Date.now() - clickedAt);
      if (rest > 0) { await page.waitForTimeout(rest); }
    };

    await clipStep('clips basics', async () => {
      const { context, page } = await openCalls(browser, { width: 375 });
      await loadAllImages(page);
      ok('短片：頁面載入、照片全部顯示之後，沒有請求任何影片檔，也沒有 <video>', mp4Requests(page).length === 0 && (await page.locator('video').count()) === 0, mp4Requests(page).join(' / '));
      // 小標下面的按鈕：有短片的每一通各一顆，寫明長度與沒有聲音
      const heads = await page.evaluate(() => Array.from(document.querySelectorAll('.calls-group')).map((g) => {
        const b = g.querySelector('.calls-group__clip-btn');
        if (!b) { return null; }
        const r = b.getBoundingClientRect();
        return {
          label: b.querySelector('.calls-group__clip-label').textContent, meta: b.querySelector('.calls-group__clip-meta').textContent, name: b.textContent,
          describedby: b.getAttribute('aria-describedby') === g.querySelector('.calls-group__title').id, type: b.type, w: r.width, h: r.height,
          afterCount: !!(g.querySelector('.calls-group__count').compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING),
          beforeGrid: !!(b.compareDocumentPosition(g.querySelector('.calls-grid')) & Node.DOCUMENT_POSITION_FOLLOWING),
          inside: r.left >= 0 && r.right <= document.documentElement.clientWidth,
        };
      }));
      ok('短片：有短片的每一通各有一顆播放鈕，其他通沒有', JSON.stringify(heads.map((h) => !!h)) === JSON.stringify(GROUPS.map((g) => g.items.some((item) => item.photo.clip))), JSON.stringify(heads.map((h) => !!h)));
      for (const c of CLIPS) {
        const h = heads[c.gi] || {};
        ok(`短片（${c.id}）：小標下的按鈕在張數後面、照片前面，寫明長度與沒有聲音，說明指向這一通的小標`,
          h.label === UI.callsClipPlay.ja && h.meta === clipMeta(c.clip, 'ja') && h.name === UI.callsClipPlay.ja + ' ' + clipMeta(c.clip, 'ja') && h.describedby && h.type === 'button' && h.afterCount && h.beforeGrid, JSON.stringify(h));
        ok(`短片（${c.id}）：小標下的按鈕夠大（44px 以上）、沒有超出畫面`, h.w >= 44 && h.h >= 44 && h.inside, JSON.stringify(h));
      }
      // 格子裡的照片不加任何記號：有短片的那一格和旁邊的格子結構相同
      const marks = await page.evaluate((list) => list.map(([gi, index]) => {
        const tiles = document.querySelectorAll('.calls-group')[gi].querySelectorAll('.calls-tile');
        const shape = (li) => [li.className, li.querySelectorAll('*').length, li.textContent.trim(), getComputedStyle(li.querySelector('.calls-tile__frame'), '::after').content, getComputedStyle(li.querySelector('.calls-tile__frame'), '::before').content].join('|');
        return shape(tiles[index]) === shape(tiles[index + 1 < tiles.length ? index + 1 : index - 1]);
      }), CLIPS.map((c) => [c.gi, c.index]));
      ok('短片：格子裡有短片的那張照片沒有任何記號（和旁邊的格子結構相同）', marks.every(Boolean), JSON.stringify(marks));

      // 從格子點開有短片的那張：不會自己播
      const c = CLIPS[0];
      await openClipPhoto(page, c);
      let s = await clipState(page);
      ok('短片：從格子點開有短片的那張，不會自己播（沒有 <video>、沒有請求），日期下面出現播放鈕', s.videos === 0 && mp4Requests(page).length === 0 && s.rowShown && s.button === UI.callsClipPlay.ja && s.meta === clipMeta(c.clip, 'ja') && s.status === '', JSON.stringify(s));
      ok('短片：有短片的照片才把照片那一區設成定位的容器，日期那一塊跟著定位；短片的宣告區是空的，照片的宣告區寫著第幾張', s.hasClip && s.stagePos === 'relative' && s.captionPos === 'relative' && s.live === '' && s.photoLive !== '', JSON.stringify([s.hasClip, s.stagePos, s.captionPos, s.live, s.photoLive]));
      const photoLive = s.photoLive;
      ok('短片：播放鈕的說明是長度與短片的文字說明（給螢幕閱讀器）', s.describedby === 'lightbox-clip-meta lightbox-clip-desc' && s.desc === c.clip.alt_ja, JSON.stringify([s.describedby, s.desc]));
      ok('短片：播放鈕夠大（44px 以上），在照片下面，沒有蓋到照片或其他按鈕', s.buttonRect.w >= 44 && s.buttonRect.h >= 44 && !overlap(s.buttonRect, s.img) && s.nav.every((n) => !overlap(s.buttonRect, n)) && s.overflowX <= 0, JSON.stringify([s.buttonRect, s.img, s.nav, s.overflowX]));
      await shot(page, 'clip-idle-375-light-ja');
      await page.keyboard.press('ArrowRight');
      s = await clipState(page);
      ok('短片：翻到沒有短片的照片，播放鈕收起來', s.rowHidden && s.videos === 0, JSON.stringify([s.rowHidden, s.videos]));
      ok('短片：沒有短片的照片，照片那一區不是定位的容器（畫面和加上短片之前相同）', !s.hasClip && s.stagePos === 'static' && s.captionPos === 'static', JSON.stringify([s.hasClip, s.stagePos, s.captionPos]));
      await page.keyboard.press('ArrowLeft');
      await waitForLightboxImage(page);
      s = await clipState(page);
      ok('短片：翻回來播放鈕再出現，翻來翻去都沒有請求影片檔', s.rowShown && s.button === UI.callsClipPlay.ja && mp4Requests(page).length === 0, JSON.stringify([s.rowShown, s.button, mp4Requests(page)]));

      // 按下播放
      await page.click('#lightbox-clip-btn');
      await waitPlaying(page);
      await waitButton(page, UI.callsClipPause.ja);
      s = await clipState(page);
      const requested = mp4Requests(page);
      ok('短片：按下播放才請求影片檔，而且只請求同站的那一支', requested.length >= 1 && requested.every((u) => u === baseUrl + c.clip.src), requested.join(' / '));
      ok('短片：播放中——按鈕變成暫停，宣告播放中，沒有載入中的字', s.button === UI.callsClipPause.ja && s.live === UI.callsClipPlaying.ja && s.status === '', JSON.stringify([s.button, s.live, s.status]));
      ok('短片：短片的狀態寫在自己的宣告區，照片的「第幾張」沒有被蓋掉', photoLive.length > 0 && s.photoLive === photoLive, JSON.stringify([s.photoLive, photoLive]));
      ok('短片：影片沒有聲音、不循環、不是自動播放、沒有內建的控制列', s.video.muted && !s.video.loop && !s.video.autoplay && !s.video.controls && s.video.audioBytes === 0, JSON.stringify(s.video));
      ok('短片：影片剛好蓋在照片上（位置與大小相差不到 1px）', s.video.shown && sameBox(s), JSON.stringify([s.video.rect, s.img]));
      ok('短片：影片的尺寸與長度和資料相同', s.video.width === c.clip.width && s.video.height === c.clip.height && Math.abs(s.video.duration - c.clip.duration) < 0.05, JSON.stringify([s.video.width, s.video.height, s.video.duration]));
      ok('短片：<video> 不在 Tab 順序裡，螢幕閱讀器用的是按鈕與宣告', s.video.ariaHidden === 'true' && s.video.tabindex === '-1' && !s.video.focused, JSON.stringify([s.video.ariaHidden, s.video.tabindex]));
      await shot(page, 'clip-playing-375-light-ja');

      // 暫停（按鈕）、繼續（點影片本身）
      await page.click('#lightbox-clip-btn');
      await waitButton(page, UI.callsClipPlay.ja);
      s = await clipState(page);
      ok('短片：暫停——按鈕變回播放，宣告已暫停，畫面停在影片上', s.video.paused && !s.video.ended && s.video.shown && s.live === UI.callsClipPaused.ja, JSON.stringify([s.video.paused, s.video.shown, s.live]));
      const pausedAt = s.video.time;
      await page.waitForTimeout(400);
      s = await clipState(page);
      ok('短片：暫停時畫面不前進', Math.abs(s.video.time - pausedAt) < 0.01, `${pausedAt} → ${s.video.time}`);
      await page.locator('.calls-clip__video').click();
      await waitButton(page, UI.callsClipPause.ja);
      await page.waitForFunction((t) => document.querySelector('.calls-clip__video').currentTime > t + 0.1, pausedAt, { timeout: 5000 });
      s = await clipState(page);
      ok('短片：點影片本身可以繼續播放（從暫停的地方接下去）', !s.video.paused && s.video.time > pausedAt && s.live === UI.callsClipPlaying.ja, JSON.stringify([s.video.paused, s.video.time, s.live]));
      ok('短片：點影片之後焦點沒有跑到影片上，還在放大檢視裡', !s.video.focused && s.focusInside, JSON.stringify([s.video.focused, s.focusId, s.focusInside]));

      // 播完：回到照片，不循環
      await waitButton(page, UI.callsClipReplay.ja, (c.clip.duration + 10) * 1000);
      s = await clipState(page);
      ok('短片：播完回到照片（影片不顯示），按鈕變成再播一次，宣告播放完畢', s.video.ended && s.video.hidden && s.live === UI.callsClipEnded.ja && s.status === '' && s.photoLive === photoLive, JSON.stringify([s.video.ended, s.video.shown, s.live]));
      await page.waitForTimeout(700);
      s = await clipState(page);
      ok('短片：播完之後停著，不會自己重播', s.video.ended && s.video.paused && s.button === UI.callsClipReplay.ja, JSON.stringify([s.video.ended, s.video.paused, s.button]));
      await shot(page, 'clip-ended-375-light-ja');
      // 再播一次：記下影片出現的那一刻播到哪裡（要已經回到開頭，不能閃一下最後一格），以及有沒有重新下載
      const replayRequests = mp4Requests(page).length;
      await page.evaluate(() => {
        const v = document.querySelector('.calls-clip__video');
        window.__reveal = [];
        new MutationObserver(() => { if (v.classList.contains('is-shown')) { window.__reveal.push({ t: v.currentTime, seeking: v.seeking }); } }).observe(v, { attributes: true, attributeFilter: ['class'] });
      });
      await page.click('#lightbox-clip-btn');
      await waitPlaying(page);
      await waitButton(page, UI.callsClipPause.ja);
      s = await clipState(page);
      ok('短片：再播一次是從頭開始', !s.video.paused && s.video.time < Math.min(3, c.clip.duration / 2) && s.video.shown && mp4Requests(page).every((u) => u === baseUrl + c.clip.src), JSON.stringify([s.video.time, s.video.shown]));
      const reveal = await page.evaluate(() => window.__reveal);
      ok('短片：再播一次時，影片出現的那一刻已經回到開頭，也沒有重新下載', reveal.length >= 1 && reveal.every((r) => r.t < 0.5 && !r.seeking) && mp4Requests(page).length === replayRequests, JSON.stringify([reveal, replayRequests, mp4Requests(page).length]));

      // 頁面被切到背景：暫停
      await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
      await waitButton(page, UI.callsClipPlay.ja);
      s = await clipState(page);
      ok('短片：頁面被切到背景時暫停', s.video.paused && !s.video.ended, JSON.stringify([s.video.paused, s.video.ended]));
      // 回到前景：不會自己繼續播
      await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
      s = await clipState(page);
      ok('短片：回到前景時不會自己繼續播（要再按一次）', s.video.paused && s.button === UI.callsClipPlay.ja, JSON.stringify([s.video.paused, s.button]));
      await page.click('#lightbox-clip-btn');
      await waitPlaying(page);

      // 換到下一張：整個拿掉，之後沒有新的請求
      await page.evaluate(() => { window.__v = document.querySelector('.calls-clip__video'); });
      await page.keyboard.press('ArrowRight');
      await waitNoVideo(page);
      s = await clipState(page);
      const released = await page.evaluate(() => ({ inDoc: document.contains(window.__v), src: window.__v.getAttribute('src'), network: window.__v.networkState, ready: window.__v.readyState, paused: window.__v.paused }));
      // networkState：0（NETWORK_EMPTY）或 3（NETWORK_NO_SOURCE）都是「沒有來源、不在連線」；1 與 2 才是還握著檔案或正在下載
      // 已經拿掉的影片如果還有晚到的事件（這裡直接對它送出幾個），不可以改到畫面與宣告
      await page.evaluate(() => { for (const type of ['pause', 'playing', 'seeked', 'waiting', 'ended', 'error']) { window.__v.dispatchEvent(new Event(type)); } });
      const late = await clipState(page);
      ok('短片：已經拿掉的影片，晚到的事件不會改到畫面與宣告', late.live === '' && late.status === '' && late.rowHidden && late.videos === 0, JSON.stringify([late.live, late.status, late.rowHidden, late.videos]));
      ok('短片：拿掉的影片已經沒有來源、也不再連線（瀏覽器可以停止下載）', !released.inDoc && released.src === null && [0, 3].includes(released.network) && released.ready === 0 && released.paused, JSON.stringify(released));
      ok('短片：換到下一張時影片整個拿掉，播放鈕收起來', s.videos === 0 && s.rowHidden, JSON.stringify([s.videos, s.rowHidden]));
      const count = mp4Requests(page).length;
      await page.waitForTimeout(600);
      ok('短片：離開那張照片之後沒有新的影片請求', mp4Requests(page).length === count, `${count} → ${mp4Requests(page).length}`);
      await page.keyboard.press('ArrowLeft');
      await waitForLightboxImage(page);
      s = await clipState(page);
      ok('短片：再翻回來不會自己播（要重新按播放）', s.videos === 0 && s.button === UI.callsClipPlay.ja, JSON.stringify([s.videos, s.button]));
      // 離開頁面（pagehide）：影片拿掉
      await page.click('#lightbox-clip-btn');
      await waitPlaying(page);
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      await waitNoVideo(page);
      s = await clipState(page);
      ok('短片：離開頁面（pagehide）時影片拿掉，播放鈕回到播放，宣告區清空', s.videos === 0 && s.button === UI.callsClipPlay.ja && s.live === '', JSON.stringify([s.videos, s.button, s.live]));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      const violations = await page.evaluate(() => window.__cspViolations);
      ok('短片：播放過程沒有 CSP 違規，console 沒有錯誤或警告，沒有找不到的檔案', violations.length === 0 && page.__errors.length === 0 && page.__bad.length === 0, [violations.join(' / '), page.__errors.join(' / '), page.__bad.join(' / ')].join(' ｜ '));
      const external = page.__requests.filter((u) => !u.startsWith(origin + '/'));
      ok('短片：播放過程所有連線都在同一個網站', external.length === 0, external.join(' / '));
      await context.close();
    });

    await clipStep('clips keyboard', async () => {
      const { context, page } = await openCalls(browser, { width: 1280 });
      for (const c of CLIPS) {
        // 每一支都只用鍵盤，從小標下的按鈕播一次
        const before = mp4Requests(page).length;
        await page.locator('.calls-group').nth(c.gi).locator('.calls-group__clip-btn').focus();
        await page.keyboard.press('Enter');
        await waitPlaying(page);
        await waitButton(page, UI.callsClipPause.ja);
        await waitForLightboxImage(page);   // 從小標下的按鈕進來時照片也才剛開始載入：等它到了再比位置
        let s = await clipState(page);
        const lb = await lightboxState(page);
        ok(`短片（${c.id}）：用鍵盤按小標下的按鈕，打開對應的那張照片並開始播放，焦點在播放鈕上`, lb.open && lb.locked && lb.src === c.photo.src && lb.counter === `${c.index + 1} / ${c.group.items.length}` && s.focusId === 'lightbox-clip-btn' && !s.video.paused && s.live === UI.callsClipPlaying.ja, JSON.stringify([lb, s.focusId, s.live]));
        ok(`短片（${c.id}）：只請求這一支，播的也是這一支`, s.video.src === c.clip.src && mp4Requests(page).length > before && mp4Requests(page).slice(before).every((u) => u === baseUrl + c.clip.src), JSON.stringify([s.video.src, mp4Requests(page).slice(before)]));
        ok(`短片（${c.id}）：影片剛好蓋在照片上，尺寸與長度和資料相同，沒有聲音`, s.video.shown && sameBox(s) && s.video.width === c.clip.width && s.video.height === c.clip.height && Math.abs(s.video.duration - c.clip.duration) < 0.05 && s.video.muted && s.video.audioBytes === 0, JSON.stringify([s.video.rect, s.img, s.video.width, s.video.height, s.video.duration, s.video.audioBytes]));
        ok(`短片（${c.id}）：播放鈕旁邊寫的長度和小標下的相同，文字說明是這一支的`, s.meta === clipMeta(c.clip, 'ja') && s.desc === c.clip.alt_ja, JSON.stringify([s.meta, s.desc]));
        await page.keyboard.press('Space');
        await waitButton(page, UI.callsClipPlay.ja);
        s = await clipState(page);
        ok(`短片（${c.id}）：空白鍵可以暫停`, s.video.paused && s.focusId === 'lightbox-clip-btn', JSON.stringify([s.video.paused, s.focusId]));
        const seen = [];
        for (let i = 0; i < 4; i++) { await page.keyboard.press('Tab'); seen.push((await clipState(page)).focusId); }
        ok(`短片（${c.id}）：Tab 在放大檢視裡循環：播放鈕 → 上一張 → 關閉 → 下一張 → 播放鈕`, seen.join(',') === 'lightbox-prev,lightbox-close,lightbox-next,lightbox-clip-btn', seen.join(','));
        await page.keyboard.press('Shift+Tab');
        ok(`短片（${c.id}）：Shift+Tab 從播放鈕回到最後一顆`, (await clipState(page)).focusId === 'lightbox-next', (await clipState(page)).focusId);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#lightbox').open);
        await waitNoVideo(page);
        const back = await page.evaluate((gi) => document.activeElement === document.querySelectorAll('.calls-group')[gi].querySelector('.calls-group__clip-btn'), c.gi);
        ok(`短片（${c.id}）：Esc 關閉後影片拿掉，焦點回到小標下的那顆按鈕`, back && (await page.locator('video').count()) === 0, String(back));
      }
      // 焦點在播放鈕上時按 →：換到沒有短片的照片，焦點留在放大檢視裡，方向鍵繼續有效
      const c = CLIPS[0];
      await page.locator('.calls-group').nth(c.gi).locator('.calls-group__clip-btn').focus();
      await page.keyboard.press('Enter');
      await waitPlaying(page);
      await page.keyboard.press('ArrowRight');
      await waitNoVideo(page);
      let s = await clipState(page);
      let lb = await lightboxState(page);
      const total = c.group.items.length;
      ok('短片：焦點在播放鈕上時按 → 換到下一張，影片拿掉，焦點留在放大檢視裡', s.videos === 0 && s.rowHidden && s.focusInside && lb.counter === `${((c.index + 1) % total) + 1} / ${total}`, JSON.stringify([s.videos, s.rowHidden, s.focusInside, s.focusId, lb.counter]));
      await page.keyboard.press('ArrowLeft');
      await waitForLightboxImage(page);
      s = await clipState(page);
      lb = await lightboxState(page);
      ok('短片：再按 ← 回到那張照片（方向鍵仍然有效），不會自己播', lb.counter === `${c.index + 1} / ${total}` && s.videos === 0 && s.button === UI.callsClipPlay.ja, JSON.stringify([lb.counter, s.videos, s.button]));
      await page.locator('#lightbox-close').click();
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      ok('短片（鍵盤）：console 沒有錯誤或警告', page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    await clipStep('clips zh dark touch', async () => {
      // 中文、深色、手機（觸控）：最短的那一支從頭播到完，文字都是中文；順便跑 axe
      const c = CLIPS.slice().sort((a, b) => a.clip.duration - b.clip.duration)[0];
      const { context, page } = await openCalls(browser, { width: 390, height: 844, dpr: 2, hasTouch: true, isMobile: true, colorScheme: 'dark', lang: 'zh' });
      const head = page.locator('.calls-group').nth(c.gi).locator('.calls-group__clip-btn');
      ok('短片（中文）：小標下的按鈕是中文，寫明長度與無聲', (await head.textContent()) === UI.callsClipPlay.zh + ' ' + clipMeta(c.clip, 'zh'), await head.textContent());
      await head.scrollIntoViewIfNeeded();
      await shot(page, 'clip-head-390-dark-zh');
      await openClipPhoto(page, c);
      let s = await clipState(page);
      ok('短片（中文）：放大檢視裡的播放鈕、長度與文字說明都是中文', s.button === UI.callsClipPlay.zh && s.meta === clipMeta(c.clip, 'zh') && s.desc === c.clip.alt_zh, JSON.stringify([s.button, s.meta, s.desc]));
      const photoDate = fill(UI.callPhotoCaptionDate.zh, { date: longDate(c.group.date, 'zh') });
      const clipDate = fill(UI.callsClipCaptionDate.zh, { date: longDate(c.group.date, 'zh') });
      ok('短片（中文）：還沒播的時候，日期那一行寫的是照片（視訊截圖）', s.date === photoDate && photoDate !== clipDate, JSON.stringify([s.date, photoDate, clipDate]));
      await runAxe(page, 'clip lightbox idle 390 dark zh');
      await shot(page, 'clip-idle-390-dark-zh');
      await page.locator('#lightbox-clip-btn').tap();
      await waitPlaying(page);
      await waitButton(page, UI.callsClipPause.zh);
      s = await clipState(page);
      ok('短片（中文）：點一下開始播放，按鈕變成暫停，宣告是中文，影片蓋在照片上', s.live === UI.callsClipPlaying.zh && s.video.shown && sameBox(s) && s.video.muted && s.video.audioBytes === 0, JSON.stringify([s.live, s.video.rect, s.img]));
      ok('短片（中文）：影片顯示在畫面上時，日期那一行不寫「截圖」', s.date === clipDate, JSON.stringify([s.date, clipDate]));
      // 先暫停再跑 axe 與截圖：這一支只有幾秒，邊播邊跑的話量到的可能已經是播完的畫面
      await page.locator('#lightbox-clip-btn').tap();
      await waitButton(page, UI.callsClipPlay.zh);
      s = await clipState(page);
      ok('短片（中文）：點一下暫停，影片停在畫面上，宣告是中文，日期那一行仍然不寫「截圖」', s.video.paused && s.video.shown && s.live === UI.callsClipPaused.zh && s.date === clipDate, JSON.stringify([s.video.paused, s.video.shown, s.live, s.date]));
      await runAxe(page, 'clip lightbox paused 390 dark zh');
      await shot(page, 'clip-playing-390-dark-zh');
      await page.locator('#lightbox-clip-btn').tap();
      await waitButton(page, UI.callsClipReplay.zh, (c.clip.duration + 10) * 1000);
      s = await clipState(page);
      await runAxe(page, 'clip lightbox ended 390 dark zh');
      ok('短片（中文）：播完回到照片，日期那一行換回「視訊截圖」', s.date === photoDate, JSON.stringify([s.date, photoDate]));
      ok('短片（中文）：播完回到照片，按鈕變成再播一次，宣告是中文', s.video.ended && s.video.hidden && s.live === UI.callsClipEnded.zh, JSON.stringify([s.video.ended, s.video.shown, s.live]));
      // 滑動到下一張：影片拿掉
      await page.locator('#lightbox-clip-btn').tap();
      await waitPlaying(page);
      const box = await page.locator('#lightbox-stage').boundingBox();
      await page.evaluate(([x1, x2, y]) => {
        const stage = document.querySelector('#lightbox-stage');
        const touch = (x) => new Touch({ identifier: 1, target: stage, clientX: x, clientY: y });
        stage.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch(x1)], changedTouches: [touch(x1)] }));
        stage.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [touch(x2)] }));
      }, [box.x + box.width * 0.75, box.x + box.width * 0.2, box.y + box.height / 2]);
      await waitNoVideo(page);
      s = await clipState(page);
      ok('短片（觸控）：播放中往左滑換到下一張，影片拿掉', s.videos === 0 && s.rowHidden, JSON.stringify([s.videos, s.rowHidden]));
      ok('短片（中文、深色、觸控）：console 沒有錯誤或警告', page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    await clipStep('clips failure', async () => {
      // 影片載不下來（把請求擋掉來模擬）：照片留著，有一行字，按鈕變成重新載入；放行之後再按一次可以播
      const c = CLIPS[0];
      let blocked = true;
      const { context, page } = await openCalls(browser, { width: 375, route: (p) => p.route('**/*.mp4', (r) => (blocked ? r.abort() : r.continue())) });
      await openClipPhoto(page, c);
      await page.click('#lightbox-clip-btn');
      await waitButton(page, UI.callsClipRetry.ja);
      let s = await clipState(page);
      const visible = await page.evaluate(() => { const img = document.querySelector('#lightbox-img'); const st = document.querySelector('#lightbox-clip-status'); return { img: img.complete && img.naturalWidth > 0 && getComputedStyle(img).visibility === 'visible', status: getComputedStyle(st).display !== 'none' && st.getBoundingClientRect().height > 0 }; });
      ok('短片：載入失敗時照片留著，影片不顯示，按鈕變成重新載入', visible.img && s.video && s.video.hidden && s.button === UI.callsClipRetry.ja, JSON.stringify([visible, s.button]));
      ok('短片：載入失敗時畫面上有一行字，也有宣告', s.status === UI.callsClipError.ja && visible.status && s.live === UI.callsClipError.ja, JSON.stringify([s.status, s.live, visible.status]));
      // 還是載不下來時再按一次：宣告區先變成載入中、再變成失敗（每一次都有變化，螢幕閱讀器才會再唸）
      await page.evaluate(() => { window.__live = []; const n = document.querySelector('#lightbox-clip-live'); new MutationObserver(() => { window.__live.push(n.textContent); }).observe(n, { childList: true, characterData: true, subtree: true }); });
      await page.click('#lightbox-clip-btn');
      await page.waitForFunction((want) => window.__live.length >= 2 && window.__live[window.__live.length - 1] === want, UI.callsClipError.ja, { timeout: 15000 }).catch(() => null);
      const liveSeq = await page.evaluate(() => window.__live);
      s = await clipState(page);
      ok('短片：重新載入仍然失敗時，宣告區先是載入中、再是失敗', liveSeq.join('|') === [UI.callsClipLoading.ja, UI.callsClipError.ja].join('|') && s.button === UI.callsClipRetry.ja && s.videos === 1 && s.video.hidden, JSON.stringify([liveSeq, s.button, s.videos]));
      await runAxe(page, 'clip lightbox error 375 light ja');
      await shot(page, 'clip-error-375-light-ja');
      blocked = false;
      await page.click('#lightbox-clip-btn');
      await waitPlaying(page);
      await waitButton(page, UI.callsClipPause.ja);
      s = await clipState(page);
      ok('短片：再按一次會重新載入並播放，失敗的字拿掉', s.video.shown && !s.video.paused && s.status === '' && s.live === UI.callsClipPlaying.ja && s.videos === 1, JSON.stringify([s.video.shown, s.status, s.live, s.videos]));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await context.close();
    });

    await clipStep('clips edge cases', async () => {
      // 載入中按暫停再繼續、播放中關閉又立刻重開、暫停後繼續時不閃「載入中」。影片檔的回應先扣住來模擬慢的連線
      const c = CLIPS[0];
      let hold = true;
      const held = [];
      const { context, page } = await openCalls(browser, { width: 375, route: (p) => p.route('**/*.mp4', (r) => { if (hold) { held.push(r); } else { r.continue(); } }) });
      await openClipPhoto(page, c);
      await page.click('#lightbox-clip-btn');
      await page.waitForFunction((want) => document.querySelector('#lightbox-clip-status').textContent === want, UI.callsClipLoading.ja, { timeout: 5000 });
      let s = await clipState(page);
      const metaHidden = await page.evaluate(() => getComputedStyle(document.querySelector('#lightbox-clip-meta')).display === 'none');
      ok('短片：還沒有畫面時顯示載入中（在秒數的位置上），照片留著，按鈕是暫停', s.button === UI.callsClipPause.ja && s.status === UI.callsClipLoading.ja && s.video && s.video.hidden && metaHidden && s.live === UI.callsClipLoading.ja, JSON.stringify([s.button, s.status, s.video && s.video.shown, metaHidden]));
      await page.click('#lightbox-clip-btn');
      await waitButton(page, UI.callsClipPlay.ja);
      s = await clipState(page);
      ok('短片：載入中按暫停——回到播放鈕，載入中的字拿掉，沒有變成失敗', s.video && s.video.paused && s.status === '' && s.live !== UI.callsClipError.ja, JSON.stringify([s.video && s.video.paused, s.status, s.live]));
      hold = false;
      for (const r of held) { await r.continue().catch(() => null); }
      await page.click('#lightbox-clip-btn');
      await waitPlaying(page);
      await waitButton(page, UI.callsClipPause.ja);
      s = await clipState(page);
      ok('短片：載入中暫停之後再按播放，可以正常播（只有一個 <video>）', s.video.shown && !s.video.paused && s.status === '' && s.videos === 1, JSON.stringify([s.video.shown, s.video.paused, s.status, s.videos]));
      // 播放中關閉，立刻從小標下的按鈕重開
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await page.locator('.calls-group').nth(c.gi).locator('.calls-group__clip-btn').click();
      await waitPlaying(page);
      s = await clipState(page);
      ok('短片：播放中關閉又立刻重開，只有一個 <video>，從頭播放', s.videos === 1 && s.video.shown && s.video.time < Math.min(3, c.clip.duration / 2), JSON.stringify([s.videos, s.video.shown, s.video.time]));
      // 暫停後繼續：畫面已經在了，不該出現載入中的字
      await page.click('#lightbox-clip-btn');
      await waitButton(page, UI.callsClipPlay.ja);
      const pausedAt = (await clipState(page)).video.time;
      await page.evaluate(() => {
        window.__sawStatus = [];
        const node = document.querySelector('#lightbox-clip-status');
        new MutationObserver(() => { if (node.textContent) { window.__sawStatus.push(node.textContent); } }).observe(node, { childList: true, characterData: true, subtree: true });
      });
      await page.click('#lightbox-clip-btn');
      await page.waitForFunction((t) => { const v = document.querySelector('.calls-clip__video'); return !v.paused && v.currentTime > t + 0.1; }, pausedAt, { timeout: 5000 });
      await waitButton(page, UI.callsClipPause.ja);
      const saw = await page.evaluate(() => window.__sawStatus);
      ok('短片：暫停後繼續時不出現載入中的字', saw.length === 0, JSON.stringify(saw));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await waitNoVideo(page);
      ok('短片（慢的連線）：console 沒有錯誤或警告', page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    for (const mode of ['slow', 'fail']) {
      await clipStep('clips still ' + mode, async () => {
        // 直接按小標下的按鈕，但放大檢視要用的那張照片很慢才到（或載入失敗）：影片照樣播，框先照照片資料的比例算，照片到了再對齊
        const c = CLIPS[0];
        const label = mode === 'slow' ? '還沒到' : '載入失敗';
        let hold = true;
        const held = [];
        const stem = '/' + c.photo.src.replace(/\.jpg$/, '');
        const { context, page } = await openCalls(browser, { width: 1280 });
        await page.route((url) => url.pathname.endsWith(stem + '-800.webp') || url.pathname.endsWith(stem + '-1024.webp') || url.pathname.endsWith(stem + '-full.webp'), (r) => {
          if (mode === 'fail') { r.abort(); } else if (hold) { held.push(r); } else { r.continue(); }
        });
        await page.locator('.calls-group').nth(c.gi).locator('.calls-group__clip-btn').click();
        await waitPlaying(page);
        let s = await clipState(page);
        const ready = await page.evaluate(() => { const img = document.querySelector('#lightbox-img'); return img.complete && img.naturalWidth > 0; });
        const stage = await page.evaluate(() => { const r = document.querySelector('#lightbox-stage').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
        const ratio = c.photo.width / c.photo.height;
        const v = s.video.rect;
        const inside = v.x >= stage.x - 1 && v.y >= stage.y - 1 && v.x + v.w <= stage.x + stage.w + 1 && v.y + v.h <= stage.y + stage.h + 1;
        ok(`短片：放大檢視的照片${label}時直接按播放，影片照樣播，大小照照片的比例、不超出照片那一區`, !ready && s.video.shown && !s.video.paused && v.w > 100 && Math.abs(v.w / v.h - ratio) < 0.02 && inside, JSON.stringify([ready, v, stage]));
        if (mode === 'slow') {
          hold = false;
          for (const r of held) { await r.continue().catch(() => null); }
          await waitForLightboxImage(page);
          const aligned = await page.waitForFunction(() => {
            const a = document.querySelector('.calls-clip__video').getBoundingClientRect();
            const b = document.querySelector('#lightbox-img').getBoundingClientRect();
            return b.width > 0 && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
          }, null, { timeout: 5000 }).then(() => true, () => false);
          s = await clipState(page);
          ok('短片：照片到了之後，影片剛好蓋在照片上', aligned, JSON.stringify([s.video && s.video.rect, s.img]));
        }
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#lightbox').open);
        await context.close();
      });
    }

    // 很矮又窄的視窗（320×256 相當於放大到 400%；375×320）：按下播放後，整支影片和播放鈕要同時在畫面裡
    // 高度 400 到 479px（小尺寸的 iPhone 直拿、工具列展開時大約是 320×454）：照片縮到整個畫面放得下
    for (const size of [{ width: 320, height: 256 }, { width: 375, height: 320 }, { width: 320, height: 454 }, { width: 375, height: 460 }]) {
      for (const lang of ['ja', 'zh']) {
        await clipStep(`clips short viewport ${size.width}x${size.height} ${lang}`, async () => {
          const label = `${size.width}×${size.height} ${lang}`;
          const { context, page } = await openCalls(browser, { width: size.width, height: size.height, lang, colorScheme: lang === 'zh' ? 'dark' : 'light' });
          for (const c of CLIPS) {
            await page.locator('.calls-group').nth(c.gi).locator('.calls-group__clip-btn').click();
            await waitPlaying(page);
            await waitButton(page, UI.callsClipPause[lang]);
            await waitForLightboxImage(page);
            let s = await clipState(page);
            const view = await page.evaluate(() => ({ w: document.documentElement.clientWidth, h: window.innerHeight }));
            const within = (r) => r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= view.w + 0.5 && r.y + r.h <= view.h + 0.5;
            ok(`短片（${label}，${c.id}）：按小標下的播放之後，整支影片都在畫面裡，蓋在照片上`, s.video.shown && sameBox(s) && within(s.video.rect) && s.video.rect.h >= 80, JSON.stringify([s.video.rect, s.img, view]));
            ok(`短片（${label}，${c.id}）：播放鈕同時在畫面裡而且按得到，沒有蓋到影片與其他按鈕，沒有橫向捲軸`, within(s.buttonRect) && s.buttonHit && !overlap(s.buttonRect, s.video.rect) && s.nav.every((n) => !overlap(s.buttonRect, n)) && s.buttonRect.h >= 44 && s.overflowX <= 0, JSON.stringify([s.buttonRect, s.video.rect, s.nav, s.overflowX]));
            await page.locator('#lightbox-clip-btn').click();
            await waitButton(page, UI.callsClipPlay[lang]);
            s = await clipState(page);
            ok(`短片（${label}，${c.id}）：可以按暫停，影片仍然整支在畫面裡`, s.video.paused && s.video.shown && sameBox(s) && within(s.video.rect), JSON.stringify([s.video.paused, s.video.rect]));
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => !document.querySelector('#lightbox').open);
            await waitNoVideo(page);
          }
          // 沒有短片的照片維持原本的排法（可以上下捲動的大照片）
          const c0 = CLIPS[0];
          const other = c0.index + 1 < c0.group.items.length ? c0.index + 1 : c0.index - 1;
          await page.locator('.calls-group').nth(c0.gi).locator('.calls-tile__btn').nth(other).click();
          await waitForLightboxImage(page);
          const plain = await page.evaluate(() => ({ hasClip: document.querySelector('#lightbox').classList.contains('has-clip'), imgW: document.querySelector('#lightbox-img').getBoundingClientRect().width, vw: document.documentElement.clientWidth }));
          ok(`短片（${label}）：沒有短片的照片維持原本的大小（寬度佔畫面的一半以上）`, !plain.hasClip && plain.imgW >= plain.vw * 0.5, JSON.stringify(plain));
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => !document.querySelector('#lightbox').open);
          await context.close();
        });
      }
    }

    await clipStep('clips close and reopen', async () => {
      // 關閉放大檢視之後同一刻又按另一通的播放：原生 dialog 的 close 事件晚一步才到，不可以把新的影片、捲動鎖定與焦點清掉
      if (CLIPS.length < 2) { report.info['clips close and reopen'] = '只有一通有短片：這一步沒有執行'; return; }
      const [a, b] = CLIPS;
      const { context, page } = await openCalls(browser, { width: 375 });
      await page.locator('.calls-group').nth(a.gi).locator('.calls-group__clip-btn').click();
      await waitPlaying(page);
      await page.evaluate((gi) => {
        window.__first = document.querySelector('.calls-clip__video');
        document.getElementById('lightbox-close').click();
        document.querySelectorAll('.calls-group')[gi].querySelector('.calls-group__clip-btn').click();
      }, b.gi);
      await waitPlaying(page);
      await waitButton(page, UI.callsClipPause.ja);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      let s = await clipState(page);
      const lb = await lightboxState(page);
      ok('短片：關閉後同一刻重開另一通，放大檢視開著、頁面鎖住捲動、播的是新的那一支', lb.open && lb.locked && lb.src === b.photo.src && s.videos === 1 && s.video.src === b.clip.src && s.video.shown && !s.video.paused, JSON.stringify([lb, s.videos, s.video && s.video.src]));
      // 第一支（已經拿掉）如果還有晚到的事件：第二支的宣告、按鈕與影片都不可以被改掉。這裡只是模擬事件寄達的順序
      const beforeLate = [s.live, s.button, s.photoLive, s.date];
      await page.evaluate(() => { window.__first.dispatchEvent(new Event('error')); window.__first.dispatchEvent(new Event('ended')); window.__first.dispatchEvent(new Event('pause')); });
      s = await clipState(page);
      ok('短片：第一支晚到的事件不會改到第二支的宣告、按鈕與影片', JSON.stringify([s.live, s.button, s.photoLive, s.date]) === JSON.stringify(beforeLate) && s.live === UI.callsClipPlaying.ja && s.videos === 1 && s.video.shown && !s.video.paused, JSON.stringify([beforeLate, s.live, s.button, s.videos]));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await waitNoVideo(page);
      const after = await page.evaluate((gi) => ({ focus: document.activeElement === document.querySelectorAll('.calls-group')[gi].querySelector('.calls-group__clip-btn'), locked: document.body.classList.contains('is-locked') }), b.gi);
      ok('短片：之後關閉，影片拿掉、捲動鎖定解除，焦點回到第二次按的那顆按鈕', after.focus && !after.locked, JSON.stringify(after));
      ok('短片（關閉後重開）：console 沒有錯誤或警告', page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    await clipStep('clips release in flight', async () => {
      // 影片還在下載（回應被扣住）時就換照片：影片拿掉、來源清掉，不留著繼續連線，也不會變成失敗
      const c = CLIPS[0];
      const held = [];
      const { context, page } = await openCalls(browser, { width: 375, route: (p) => p.route('**/*.mp4', (r) => { held.push(r); }) });
      await openClipPhoto(page, c);
      await page.click('#lightbox-clip-btn');
      await page.waitForFunction((want) => document.querySelector('#lightbox-clip-status').textContent === want, UI.callsClipLoading.ja, { timeout: 5000 });
      // 等瀏覽器真的送出影片的請求（被扣住）才離開：按下播放的那一刻請求還沒有送出去
      for (let i = 0; i < 200 && held.length === 0; i++) { await page.waitForTimeout(25); }
      await page.evaluate(() => { window.__v = document.querySelector('.calls-clip__video'); });
      await page.keyboard.press('ArrowRight');
      await waitNoVideo(page);
      const released = await page.evaluate(() => ({ inDoc: document.contains(window.__v), src: window.__v.getAttribute('src'), network: window.__v.networkState, ready: window.__v.readyState }));
      const s = await clipState(page);
      ok('短片：下載到一半就換照片，影片拿掉、來源清掉，播放鈕收起來，沒有變成失敗', held.length >= 1 && !released.inDoc && released.src === null && [0, 3].includes(released.network) && released.ready === 0 && s.rowHidden && s.live === '' && s.status === '', JSON.stringify([held.length, released, s.rowHidden, s.live, s.status]));
      ok('短片（下載到一半離開）：console 沒有錯誤或警告', page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    // 照片晚到時，播放鈕本來就看得到、按得到的版面不可以多移一次焦點（calls.js 的 revealClipButton 只在它被遮住或在畫面外時才動）。
    // 900px 以上的版面裡，上一張、下一張與關閉那一列是疊在整個畫面上的，不能拿它的位置來判斷有沒有蓋住播放鈕
    for (const size of [{ width: 1280, height: 800 }, { width: 1000, height: 420 }, { width: 640, height: 360 }, { width: 390, height: 844 }]) {
      await clipStep(`clips late still focus ${size.width}x${size.height}`, async () => {
        const c = CLIPS[0];
        let hold = false;
        const held = [];
        const { context, page } = await openCalls(browser, { width: size.width, height: size.height, dpr: 3 });
        await page.route((url) => /\/photos\/calls\/.*\.(webp|jpg)$/.test(url.pathname), (r) => { if (hold) { held.push(r); } else { r.continue(); } });
        const headBtn = page.locator('.calls-group').nth(c.gi).locator('.calls-group__clip-btn');
        await headBtn.scrollIntoViewIfNeeded();
        await page.waitForLoadState('networkidle');
        await page.evaluate(() => { window.__pillFocus = 0; document.querySelector('#lightbox-clip-btn').addEventListener('focus', () => { window.__pillFocus += 1; }); });
        hold = true;
        await headBtn.click();
        await page.waitForFunction(() => !!document.querySelector('.calls-clip__video'));
        // 等放大檢視那張照片的請求真的送出（被扣住）之後才放行：照片一定比焦點晚到
        for (let i = 0; i < 200 && held.length === 0; i++) { await page.waitForTimeout(25); }
        // 打開的那一刻播放鈕會得到焦點（dialog 自己先選第一個可以聚焦的元素，程式再放一次）。要看的是照片到了之後有沒有再多一次
        const before = await page.evaluate(() => window.__pillFocus);
        hold = false;
        for (const r of held) { await r.continue().catch(() => null); }
        await waitForLightboxImage(page);
        await waitPlaying(page);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const s = await clipState(page);
        const count = await page.evaluate(() => window.__pillFocus);
        ok(`短片（${size.width}×${size.height}）：照片晚到、播放鈕本來就看得到的時候，焦點留在播放鈕上，照片到了之後沒有被多移一次`, held.length >= 1 && before >= 1 && count === before && s.focusId === 'lightbox-clip-btn' && s.buttonHit, JSON.stringify([held.length, before, count, s.focusId, s.buttonHit]));
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#lightbox').open);
        await context.close();
      });
    }

    // 橫排的版面（矮視窗）：照片還沒到時，照片那一區的寬度是 0，量不到影片要多大。
    // 這時候影片不佔任何面積（不會用原本的尺寸蓋住畫面），照片到了就對齊。用 3 倍密度，放大檢視才會另外抓比較大的那一張
    for (const size of [{ width: 640, height: 360 }, { width: 320, height: 256 }, { width: 320, height: 454 }]) {
      await clipStep(`clips still slow ${size.width}x${size.height}`, async () => {
        const c = CLIPS[0];
        const label = `${size.width}×${size.height}`;
        let hold = false;
        const held = [];
        const { context, page } = await openCalls(browser, { width: size.width, height: size.height, dpr: 3 });
        await page.route((url) => /\/photos\/calls\/.*\.(webp|jpg)$/.test(url.pathname), (r) => { if (hold) { held.push(r); } else { r.continue(); } });
        const headBtn = page.locator('.calls-group').nth(c.gi).locator('.calls-group__clip-btn');
        await headBtn.scrollIntoViewIfNeeded();
        await page.waitForLoadState('networkidle');
        hold = true;
        await headBtn.click();
        await page.waitForFunction((want) => document.querySelector('#lightbox-clip-status').textContent === want, UI.callsClipLoading.ja, { timeout: 5000 });
        // 等影片的資料已經夠播了（readyState 到 3 以上）：這時候仍然沒有開始播，是因為照片還沒到、量不到影片要多大
        await page.waitForFunction(() => { const v = document.querySelector('.calls-clip__video'); return !!v && v.readyState >= 3; }, null, { timeout: 15000 });
        let s = await clipState(page);
        const ready = await page.evaluate(() => { const img = document.querySelector('#lightbox-img'); return img.complete && img.naturalWidth > 0; });
        const inView = (r) => r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= s.view.w + 0.5 && r.y + r.h <= s.view.h + 0.5;
        ok(`短片（${label}）：照片還沒到、量不到大小的時候先不開始播（顯示並宣告載入中），影片不佔面積，沒有多出捲軸`, !ready && held.length >= 1 && s.video.paused && s.video.time === 0 && s.video.hidden && s.video.rect.w * s.video.rect.h === 0 && s.button === UI.callsClipPause.ja && s.status === UI.callsClipLoading.ja && s.live === UI.callsClipLoading.ja && s.overflowX <= 0 && s.overflowY <= 0, JSON.stringify([ready, held.length, s.video.paused, s.video.time, s.video.rect, s.video.attr, s.button, s.status, s.live, s.overflowX, s.overflowY]));
        hold = false;
        for (const r of held) { await r.continue().catch(() => null); }
        await waitForLightboxImage(page);
        await waitPlaying(page);
        const aligned = await page.waitForFunction(() => {
          const a = document.querySelector('.calls-clip__video').getBoundingClientRect();
          const b = document.querySelector('#lightbox-img').getBoundingClientRect();
          return b.width > 0 && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
        }, null, { timeout: 5000 }).then(() => true, () => false);
        s = await clipState(page);
        ok(`短片（${label}）：照片到了才開始播（從頭播起），影片剛好蓋在照片上，整支在畫面裡`, aligned && s.video.shown && !s.video.paused && s.video.time < 2 && s.video.rect.w > 50 && inView(s.video.rect) && s.live === UI.callsClipPlaying.ja, JSON.stringify([aligned, s.video.time, s.video.rect, s.img, s.view, s.live]));
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#lightbox').open);
        await context.close();
      });
    }

    await clipStep('clips still fail 320x256', async () => {
      // 矮又窄的視窗、放大檢視的照片載不到：影片照樣播，有一塊看得到的大小，整支在畫面裡（不會縮成只剩一行字的高度）
      const c = CLIPS[0];
      let fail = false;
      const { context, page } = await openCalls(browser, { width: 320, height: 256, dpr: 3 });
      await page.route((url) => /\/photos\/calls\/.*\.(webp|jpg)$/.test(url.pathname), (r) => { if (fail) { r.abort(); } else { r.continue(); } });
      const headBtn = page.locator('.calls-group').nth(c.gi).locator('.calls-group__clip-btn');
      await headBtn.scrollIntoViewIfNeeded();
      await page.waitForLoadState('networkidle');
      fail = true;
      await headBtn.click();
      await waitPlaying(page);
      const s = await clipState(page);
      const state = await page.evaluate(() => { const img = document.querySelector('#lightbox-img'); return { failed: img.complete && img.naturalWidth === 0, marked: document.querySelector('#lightbox').classList.contains('still-failed') }; });
      const inView = (r) => r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= s.view.w + 0.5 && r.y + r.h <= s.view.h + 0.5;
      ok('短片（320×256）：放大檢視的照片載不到時，影片照樣播，有看得到的大小、整支在畫面裡，播放鈕按得到', state.failed && state.marked && s.video.shown && !s.video.paused && s.video.rect.h >= 60 && s.video.rect.w >= 40 && inView(s.video.rect) && s.buttonHit && s.overflowX <= 0, JSON.stringify([state, s.video.rect, s.view, s.buttonHit, s.overflowX]));
      // 關掉之後再打開同一張（照片的網址沒有變，瀏覽器不一定會再送一次載入失敗的事件）：記號要還在，影片仍然有看得到的大小
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await waitNoVideo(page);
      await headBtn.click();
      await waitPlaying(page);
      const again = await clipState(page);
      const againState = await page.evaluate(() => { const img = document.querySelector('#lightbox-img'); return { failed: img.complete && img.naturalWidth === 0, marked: document.querySelector('#lightbox').classList.contains('still-failed') }; });
      ok('短片（320×256）：同一張載不到的照片關掉再打開，記號還在，影片仍然有看得到的大小', againState.failed && againState.marked && again.video.shown && again.video.rect.h >= 60 && again.video.rect.w >= 40 && inView(again.video.rect), JSON.stringify([againState, again.video.rect]));
      fail = false;   // 下一張讓它正常載入
      await page.keyboard.press('ArrowRight');
      await waitNoVideo(page);
      await waitForLightboxImage(page);
      const cleared = await page.evaluate(() => { const img = document.querySelector('#lightbox-img'); return { marked: document.querySelector('#lightbox').classList.contains('still-failed'), loaded: img.complete && img.naturalWidth > 0 }; });
      ok('短片（320×256）：換到正常載入的照片之後，「照片載不到」的記號拿掉了', cleared.loaded && !cleared.marked, JSON.stringify(cleared));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await context.close();
    });

    // 橫排的版面、放大檢視第一次打開、照片還沒到：影片量不到大小，先不開始播（這裡叫「等照片」的狀態）。
    // 每一種情況都開新的頁面來試：放大檢視裡如果還留著上一張照片，量得到大小，就不會進這個狀態
    const openWaiting = async (c) => {
      let hold = false;
      const held = [];
      const { context, page } = await openCalls(browser, { width: 640, height: 360, dpr: 3 });
      await page.route((url) => /\/photos\/calls\/.*\.(webp|jpg)$/.test(url.pathname), (r) => { if (hold) { held.push(r); } else { r.continue(); } });
      const headBtn = page.locator('.calls-group').nth(c.gi).locator('.calls-group__clip-btn');
      await headBtn.scrollIntoViewIfNeeded();
      await page.waitForLoadState('networkidle');
      hold = true;
      await headBtn.click();
      await page.waitForFunction((want) => document.querySelector('#lightbox-clip-status').textContent === want, UI.callsClipLoading.ja, { timeout: 5000 });
      await page.waitForFunction(() => { const v = document.querySelector('.calls-clip__video'); return !!v && v.readyState >= 3; }, null, { timeout: 15000 });
      const s = await clipState(page);
      // 前提：照片的請求被扣住了，影片的資料已經夠播，但還沒開始播、也還沒有大小
      const waiting = held.length >= 1 && s.video.paused && s.video.time === 0 && s.video.attr[0] === '0' && s.status === UI.callsClipLoading.ja;
      const release = async () => {
        hold = false;
        for (const r of held) { await r.continue().catch(() => null); }
        await waitForLightboxImage(page);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      };
      return { context, page, waiting, release, detail: [held.length, s.video.paused, s.video.time, s.video.attr, s.status] };
    };

    await clipStep('clips waiting: pause', async () => {
      // 還在等照片的時候按暫停：回到可以按播放的狀態。照片到了也不會自己開始播，再按一次才播
      const { context, page, waiting, release, detail } = await openWaiting(CLIPS[0]);
      await page.keyboard.press('Space');   // 焦點在播放鈕上
      await waitButton(page, UI.callsClipPlay.ja);
      let s = await clipState(page);
      ok('短片：還在等照片的時候按暫停，回到播放鈕，載入中的字拿掉，沒有變成失敗', waiting && s.video.paused && s.video.time === 0 && s.status === '' && s.live === UI.callsClipPaused.ja && s.videos === 1, JSON.stringify([detail, s.video.paused, s.video.time, s.status, s.live]));
      await release();
      s = await clipState(page);
      ok('短片：照片到了之後不會自己開始播（已經按了暫停），影片對齊照片', s.video.paused && s.video.time === 0 && s.button === UI.callsClipPlay.ja && sameBox(s), JSON.stringify([s.video.paused, s.video.time, s.button, s.video.rect, s.img]));
      await page.keyboard.press('Space');
      await waitPlaying(page);
      s = await clipState(page);
      ok('短片：再按一次就開始播', !s.video.paused && s.video.shown && sameBox(s), JSON.stringify([s.video.paused, s.video.shown]));
      ok('短片（等照片時暫停）：console 沒有錯誤或警告', page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    await clipStep('clips waiting: background', async () => {
      // 還在等照片的時候頁面被切到背景：照片到了也不可以開始播；回到前景也不會自己播，要再按一次
      const { context, page, waiting, release, detail } = await openWaiting(CLIPS[CLIPS.length - 1]);
      await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
      await waitButton(page, UI.callsClipPlay.ja);
      await release();
      let s = await clipState(page);
      ok('短片：還在等照片時頁面被切到背景，照片到了也沒有開始播', waiting && s.video.paused && s.video.time === 0 && s.button === UI.callsClipPlay.ja, JSON.stringify([detail, s.video.paused, s.video.time, s.button]));
      await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
      s = await clipState(page);
      ok('短片：回到前景也不會自己播，要再按一次', s.video.paused && s.video.time === 0 && s.button === UI.callsClipPlay.ja, JSON.stringify([s.video.paused, s.video.time, s.button]));
      await page.keyboard.press('Space');
      await waitPlaying(page);
      ok('短片（等照片時切到背景）：再按一次就開始播，console 沒有錯誤或警告', page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    await clipStep('clips waiting: gesture required', async () => {
      // 等照片的那條路，是照片到了才由程式開始播。瀏覽器如果規定要點按才能播而把它擋下來（NotAllowedError，例如 iPhone 的低耗電模式），
      // 不可以顯示成載入失敗：回到可以按播放的狀態，再按一次就會播。這裡把那支影片的 play() 換成一律拒絕來模擬，不是實機的結果
      const { context, page, waiting, release, detail } = await openWaiting(CLIPS[0]);
      await page.evaluate(() => { const v = document.querySelector('.calls-clip__video'); v.play = () => Promise.reject(new DOMException('play() needs a user gesture', 'NotAllowedError')); });
      await release();
      await waitButton(page, UI.callsClipPlay.ja);
      let s = await clipState(page);
      ok('短片：照片到了之後瀏覽器不讓程式自己開始播，回到播放鈕，沒有顯示成載入失敗', waiting && s.button === UI.callsClipPlay.ja && s.status === '' && s.live !== UI.callsClipError.ja && s.video.paused && s.videos === 1, JSON.stringify([detail, s.button, s.status, s.live, s.video.paused]));
      await page.evaluate(() => { delete document.querySelector('.calls-clip__video').play; });
      await page.keyboard.press('Space');
      const played = await waitPlaying(page).then(() => true, () => false);
      s = await clipState(page);
      ok('短片：這時候再按一次就開始播', played && s.video.shown && sameBox(s), JSON.stringify([played, s.video.shown]));
      ok('短片（要求點按才能播）：console 沒有錯誤或警告', page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    await clipStep('clips waiting: blocked on direct play', async () => {
      // 對照：直接按播放（在使用者的點按裡）還是被瀏覽器拒絕時，再按也沒有用，所以照樣顯示成失敗、可以重新載入，不是悄悄回到播放鈕
      const c = CLIPS[0];
      const { context, page } = await openCalls(browser, { width: 1280, height: 800 });
      await openClipPhoto(page, c);
      // play 是 HTMLMediaElement.prototype 自己的屬性：先把原本的留著，之後放回去（直接 delete 會把它整個拿掉）
      await page.evaluate(() => { window.__nativePlay = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { return Promise.reject(new DOMException('play() is not allowed', 'NotAllowedError')); }; });
      await page.click('#lightbox-clip-btn');
      await waitButton(page, UI.callsClipRetry.ja);
      let s = await clipState(page);
      ok('短片：直接按播放卻被瀏覽器拒絕時，顯示成失敗並可以重新載入', s.button === UI.callsClipRetry.ja && s.status === UI.callsClipError.ja && !s.video.shown, JSON.stringify([s.button, s.status, s.video.shown]));
      await page.evaluate(() => { HTMLMediaElement.prototype.play = window.__nativePlay; delete window.__nativePlay; });
      await page.click('#lightbox-clip-btn');
      const played = await waitPlaying(page).then(() => true, () => false);
      s = await clipState(page);
      ok('短片：瀏覽器不再拒絕之後，按重新載入就開始播', played && s.video.shown && s.status === '', JSON.stringify([played, s.video.shown, s.status]));
      await context.close();
    });

    await clipStep('clips waiting: pause then play', async () => {
      // 還在等照片的時候先按暫停、再按一次播放：回到載入中繼續等，照片到了就開始播（不可以卡在一開頭）
      const { context, page, waiting, release, detail } = await openWaiting(CLIPS[Math.min(1, CLIPS.length - 1)]);
      await page.keyboard.press('Space');
      await waitButton(page, UI.callsClipPlay.ja);
      await page.keyboard.press('Space');
      await waitButton(page, UI.callsClipPause.ja);
      let s = await clipState(page);
      const waitingAgain = s.status === UI.callsClipLoading.ja && s.video.paused && s.video.time === 0 && s.video.hidden;
      await release();
      const played = await waitPlaying(page).then(() => true, () => false);
      s = await clipState(page);
      ok('短片：等照片時按暫停再按播放，回到載入中繼續等，照片到了就開始播', waiting && waitingAgain && played && sameBox(s), JSON.stringify([detail, waitingAgain, played, s.video.time, s.status]));
      ok('短片（等照片時暫停再播放）：console 沒有錯誤或警告', page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    // 矮又窄的視窗加上文字 200%：放不下，放大檢視可以上下捲動。從小標下的按鈕進來（焦點在播放鈕上）時，
    // 播放鈕要在畫面裡而且按得到（不被固定在底部的三顆按鈕蓋住），沒有橫向捲軸；捲回最上面看得到影片
    // 像素密度 3 的那幾組：放大檢視用的照片和格子裡的不是同一張，打開之後才下載，會比焦點晚到，把播放鈕往下推（手機實際的情況）
    for (const size of [{ width: 320, height: 256 }, { width: 320, height: 454 }, { width: 320, height: 256, dpr: 3 }, { width: 320, height: 454, dpr: 3 }, { width: 375, height: 460, dpr: 3 }]) {
      await clipStep(`clips short viewport zoom ${size.width}x${size.height}${size.dpr ? ` dpr${size.dpr}` : ''}`, async () => {
        const c = CLIPS[0];
        const label = `${size.width}×${size.height}（文字 200%${size.dpr ? `、像素密度 ${size.dpr}` : ''}）`;
        const { context, page } = await openCalls(browser, { width: size.width, height: size.height, dpr: size.dpr });
        await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
        await page.locator('.calls-group').nth(c.gi).locator('.calls-group__clip-btn').click();
        await waitPlaying(page);
        await waitForLightboxImage(page);
        let s = await clipState(page);
        const inView = (r) => r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= s.view.w + 0.5 && r.y + r.h <= s.view.h + 0.5;
        ok(`短片（${label}）：焦點在播放鈕上，播放鈕在畫面裡而且按得到，沒有被底部的按鈕蓋住，沒有橫向捲軸`, s.focusId === 'lightbox-clip-btn' && inView(s.buttonRect) && s.buttonHit && s.nav.every((n) => !overlap(s.buttonRect, n)) && s.overflowX <= 0, JSON.stringify([s.focusId, s.buttonRect, s.buttonHit, s.nav, s.view, s.overflowX]));
        // 捲到最底：日期、播放鈕、秒數那一行都要能捲到底部三顆按鈕的上面（中間那一塊被壓縮的話，下面的字會留在按鈕後面，捲不到）
        const reach = await page.evaluate(() => {
          const lb = document.querySelector('#lightbox'); lb.scrollTop = lb.scrollHeight;
          return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve({ captionBottom: document.querySelector('.lightbox__caption').getBoundingClientRect().bottom, navTop: document.querySelector('.lightbox__nav').getBoundingClientRect().top, scrollTop: lb.scrollTop }))));
        });
        ok(`短片（${label}）：捲到最底時，日期、播放鈕與秒數那一行都在底部按鈕的上面，沒有捲不到的地方`, reach.captionBottom <= reach.navTop + 1, JSON.stringify(reach));
        await page.evaluate(() => { document.querySelector('#lightbox').scrollTop = 0; return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
        s = await clipState(page);
        ok(`短片（${label}）：捲回最上面，影片蓋在照片上，上緣在畫面裡`, s.video.shown && sameBox(s) && s.video.rect.y >= -0.5 && s.video.rect.x >= -0.5 && s.video.rect.x + s.video.rect.w <= s.view.w + 0.5 && s.video.rect.h >= 40, JSON.stringify([s.video.rect, s.img, s.view]));
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#lightbox').open);
        await context.close();
      });
    }

    await step('no clips in data', async () => {
      // 資料裡一支短片都沒有的時候（把 calls-data.js 裡的 clip 欄位拿掉來模擬）：頁面照常，沒有播放鈕，放大檢視和原本一樣
      const { context, page } = await openCalls(browser, { width: 375, route: (p) => p.route('**/calls-data.js', async (r) => {
        const res = await r.fetch();
        const body = (await res.text()).replace(/,\s*clip:\s*\{[^}]*\}/g, '');
        await r.fulfill({ response: res, body });
      }) });
      const none = await page.evaluate(() => ({ heads: document.querySelectorAll('.calls-group__clip-btn').length, tiles: document.querySelectorAll('.calls-tile__btn').length }));
      ok('沒有短片的資料：小標下沒有播放鈕，照片照常都在', none.heads === 0 && none.tiles === GROUPS.reduce((n, g) => n + g.items.length, 0), JSON.stringify(none));
      await page.locator('.calls-tile__btn').first().click();
      await waitForLightboxImage(page);
      const lb = await lightboxState(page);
      const row = await page.evaluate(() => ({ hidden: document.querySelector('#lightbox-clip').hidden, hasClip: document.querySelector('#lightbox').classList.contains('has-clip'), videos: document.querySelectorAll('video').length, live: document.querySelector('#lightbox-clip-live').textContent }));
      for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowRight'); }
      const after = await lightboxState(page);
      ok('沒有短片的資料：放大檢視照常開啟與切換，播放鈕那一列收著，沒有影片', lb.open && row.hidden && !row.hasClip && row.videos === 0 && row.live === '' && after.counter.startsWith('4 / '), JSON.stringify([lb.counter, row, after.counter]));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      ok('沒有短片的資料：沒有請求影片檔，console 沒有錯誤或警告', page.__requests.filter((u) => /\.mp4/i.test(u)).length === 0 && page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    await clipStep('clips pointer and repeat', async () => {
      const c = CLIPS[0];
      const total = c.group.items.length;
      const { context, page } = await openCalls(browser, { width: 1280 });
      const headBtn = page.locator('.calls-group').nth(c.gi).locator('.calls-group__clip-btn');
      // 連按兩下：第二下落在剛打開的放大檢視上，不可以把它關掉
      const spot = await headBtn.evaluate((b) => { const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
      await headBtn.click({ clickCount: 2 });
      await waitPlaying(page);
      let lb = await lightboxState(page);
      let s = await clipState(page);
      // 第二下落在哪裡：要是「點了會關閉」的暗色區域，這一項才有意義
      const under = await page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); return !!el && (el.id === 'lightbox' || el.id === 'lightbox-stage' || el.classList.contains('lightbox__figure')); }, spot);
      ok('短片：連按兩下小標下的按鈕，放大檢視開著並開始播放（第二下落在暗色區域上，但沒有把它關掉）', under && lb.open && lb.locked && s.videos === 1 && !s.video.paused, JSON.stringify([under, lb.open, lb.locked, s.videos]));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await waitNoVideo(page);
      // 第二下也可能落在剛出現的影片上（有的瀏覽器影片出現得比較快）：一樣不算，短片不會一開始播就被暫停。
      // 這裡按一下打開，再直接對影片送出「同一個位置、連按第二下」的 click（detail 是 2）來模擬寄達的順序
      await headBtn.click();
      await waitPlaying(page);
      const nearClick = (p) => page.evaluate(({ x, y }) => {
        document.querySelector('.calls-clip__video').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2, clientX: x, clientY: y }));
        return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, p);
      await nearClick(spot);
      s = await clipState(page);
      ok('短片：連按的第二下如果落在影片上（位置和打開時相同），剛開始的短片不會被暫停', !s.video.paused && s.button === UI.callsClipPause.ja, JSON.stringify([s.video.paused, s.button]));
      // 只擋打開之後的第一次：同樣的點按再來一次，就是一般的操作（暫停）
      await nearClick(spot);
      await waitButton(page, UI.callsClipPlay.ja);
      s = await clipState(page);
      ok('短片：只擋打開之後的第一次，之後同樣的點按照常暫停', s.video.paused, JSON.stringify([s.video.paused, s.button]));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await waitNoVideo(page);
      // 觸控的連點：第二下的 detail 是 1，靠的是「剛打開 0.4 秒內」。按一下打開之後，馬上對影片送出同一個位置、detail 是 1 的 click
      const tapAgain = (p) => page.evaluate(({ x, y }) => { document.querySelector('.calls-clip__video').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y })); }, p);
      await headBtn.click();
      await tapAgain(spot);
      const startedAnyway = await waitPlaying(page).then(() => true, () => false);
      s = await clipState(page);
      ok('短片：打開後 0.4 秒內、同一個位置的點按（觸控連點的第二下）不算，短片照常開始播', startedAnyway && !s.video.paused && s.button === UI.callsClipPause.ja, JSON.stringify([startedAnyway, s.video.paused, s.button]));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await waitNoVideo(page);
      // 同一個位置，但已經過了 0.4 秒：是另一次操作，照常暫停
      await headBtn.click();
      await waitPlaying(page);
      await page.waitForTimeout(450);
      await tapAgain(spot);
      await waitButton(page, UI.callsClipPlay.ja);
      s = await clipState(page);
      ok('短片：過了 0.4 秒之後，同一個位置的點按照常暫停', s.video.paused, JSON.stringify([s.video.paused, s.button]));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await waitNoVideo(page);
      // 不是連按的情況不可以被擋：點開之後馬上在別的位置按播放鈕（兩次點按接著做，中間不等）
      await page.locator('.calls-group').nth(c.gi).locator('.calls-tile__btn').nth(c.index).click();
      await page.click('#lightbox-clip-btn');
      await waitPlaying(page);
      s = await clipState(page);
      ok('短片：從格子點開之後馬上按播放鈕（位置不同），照常開始播', !s.video.paused && s.video.shown, JSON.stringify([s.video.paused, s.video.shown]));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await waitNoVideo(page);
      await headBtn.click();
      await page.click('#lightbox-clip-btn');
      await waitButton(page, UI.callsClipPlay.ja);
      s = await clipState(page);
      ok('短片：從小標下的按鈕打開之後馬上按暫停（位置不同），照常暫停', s.video.paused && s.videos === 1, JSON.stringify([s.video.paused, s.videos]));
      await page.click('#lightbox-clip-btn');
      await waitPlaying(page);
      // 用滑鼠點影片暫停：焦點不會跑到影片上，接著方向鍵連按兩次都有效
      await page.locator('.calls-clip__video').click();
      await waitButton(page, UI.callsClipPlay.ja);
      s = await clipState(page);
      ok('短片：用滑鼠點影片可以暫停，焦點沒有跑到影片上', s.video.paused && !s.video.focused && s.focusInside, JSON.stringify([s.video.paused, s.video.focused, s.focusId]));
      await page.keyboard.press('ArrowRight');
      await waitNoVideo(page);
      await page.keyboard.press('ArrowRight');
      lb = await lightboxState(page);
      s = await clipState(page);
      ok('短片：點過影片之後，方向鍵連按兩次都有效（焦點還在放大檢視裡）', lb.counter === `${((c.index + 2) % total) + 1} / ${total}` && s.focusInside, JSON.stringify([lb.counter, s.focusId, s.focusInside]));
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      await waitForLightboxImage(page);
      // 點過影片之後讓它播完：影片藏起來時，焦點也還在放大檢視裡
      await page.click('#lightbox-clip-btn');
      await waitPlaying(page);
      await page.locator('.calls-clip__video').click();
      await waitButton(page, UI.callsClipPlay.ja);
      await page.locator('.calls-clip__video').click();
      await waitButton(page, UI.callsClipReplay.ja, (c.clip.duration + 10) * 1000);
      s = await clipState(page);
      ok('短片：點過影片之後播完，影片藏起來，焦點還在放大檢視裡', s.video.hidden && s.focusInside, JSON.stringify([s.video.hidden, s.focusId, s.focusInside]));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await waitNoVideo(page);
      // 按住 Enter 不放：重複送出的那幾下不會讓短片一直暫停又播放
      await headBtn.focus();
      await page.evaluate(() => { window.__clicks = 0; document.querySelector('#lightbox-clip-btn').addEventListener('click', () => { window.__clicks++; }); });
      await page.keyboard.down('Enter');
      for (let i = 0; i < 5; i++) { await page.keyboard.down('Enter'); }
      await page.keyboard.up('Enter');
      await waitPlaying(page);
      s = await clipState(page);
      const clicks = await page.evaluate(() => window.__clicks);
      ok('短片：按住 Enter 不放，短片照常播放，播放鈕沒有被重複按下', clicks === 0 && !s.video.paused && s.button === UI.callsClipPause.ja, JSON.stringify([clicks, s.video.paused, s.button]));
      // 這一次是用鍵盤打開的：點暗色區域照常關閉，影片拿掉
      await page.mouse.click(spot.x, spot.y);
      const closed = await page.waitForFunction(() => !document.querySelector('#lightbox').open, null, { timeout: 3000 }).then(() => true, () => false);
      await waitNoVideo(page);
      ok('短片：不是連按的時候點暗色區域，放大檢視照常關閉，影片拿掉', closed, String(closed));
      ok('短片（滑鼠與按住按鍵）：console 沒有錯誤或警告', page.__errors.length === 0, page.__errors.join(' / '));
      await context.close();
    });

    await clipStep('clips reduced motion and resize', async () => {
      const c = CLIPS[0];
      const { context, page } = await openCalls(browser, { width: 1024, height: 768, reducedMotion: 'reduce' });
      await openClipPhoto(page, c);
      let s = await clipState(page);
      ok('短片（減少動態效果）：打開有短片的照片不會自己播', s.videos === 0 && mp4Requests(page).length === 0, JSON.stringify([s.videos, mp4Requests(page)]));
      await page.click('#lightbox-clip-btn');
      await waitPlaying(page);
      s = await clipState(page);
      ok('短片（減少動態效果）：按下播放照樣可以播', s.video.shown && !s.video.paused, JSON.stringify([s.video.shown, s.video.paused]));
      // 視窗大小改變：影片跟著照片的大小走
      for (const size of [{ width: 700, height: 900 }, { width: 900, height: 420 }, { width: 360, height: 640 }]) {
        await page.setViewportSize(size);
        const matched = await page.waitForFunction(() => {
          const v = document.querySelector('.calls-clip__video');
          const img = document.querySelector('#lightbox-img');
          if (!v) { return false; }
          const a = v.getBoundingClientRect();
          const b = img.getBoundingClientRect();
          return b.width > 0 && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
        }, null, { timeout: 5000 }).then(() => true, () => false);
        s = await clipState(page);
        ok(`短片：視窗改成 ${size.width}×${size.height} 之後，影片仍然剛好蓋在照片上`, matched, JSON.stringify([s.video && s.video.rect, s.img]));
      }
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#lightbox').open);
      await context.close();
    });

    // 各種寬度與文字放大：播放鈕那一列不超出畫面、不蓋到照片與其他按鈕
    for (const view of [{ width: 280, height: 653 }, { width: 320, height: 568 }, { width: 375, height: 667 }, { width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 1440, height: 900 }, { width: 320, height: 568, zoom: 2 }, { width: 375, height: 667, zoom: 2 }, { width: 1024, height: 768, zoom: 2 }, { width: 1440, height: 900, zoom: 2 }, { width: 900, height: 480, zoom: 2 }, { width: 640, height: 360 }]) {
      for (const lang of ['ja', 'zh']) {
        await clipStep(`clips layout ${view.width}x${view.height}${view.zoom ? ' zoom' : ''} ${lang}`, async () => {
          const label = `${view.width}×${view.height}${view.zoom ? '（文字 200%）' : ''} ${lang}`;
          // 影片檔一律擋掉：這一步只量版面，最後順便量「載入失敗」時那一行比較長的字
          const { context, page } = await openCalls(browser, { width: view.width, height: view.height, lang, route: (p) => p.route('**/*.mp4', (r) => r.abort()) });
          // 文字放大：把根字級調成 200% 來模擬（不是瀏覽器實際的文字縮放）
          if (view.zoom) { await page.evaluate((z) => { document.documentElement.style.fontSize = (z * 100) + '%'; return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); }, view.zoom); }
          const c = CLIPS[0];
          const head = await page.evaluate((gi) => { const b = document.querySelectorAll('.calls-group')[gi].querySelector('.calls-group__clip-btn'); const r = b.getBoundingClientRect(); return { left: r.left, right: r.right, vw: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }; }, c.gi);
          ok(`短片版面 ${label}：小標下的按鈕沒有超出畫面，頁面沒有橫向捲軸`, head.left >= 0 && head.right <= head.vw + 0.5 && head.scroll <= head.vw, JSON.stringify(head));
          await openClipPhoto(page, c);
          const s = await clipState(page);
          const vw = view.width;
          const short = view.height < 480;   // 矮視窗的放大檢視可以上下捲動，按鈕列在照片下面，要捲到才看得到
          ok(`短片版面 ${label}：放大檢視裡的播放鈕整顆在畫面裡，沒有橫向捲軸`, s.rowShown && s.buttonRect.x >= 0 && s.buttonRect.x + s.buttonRect.w <= vw + 0.5 && s.buttonRect.y >= 0 && s.buttonRect.y + s.buttonRect.h <= view.height + 0.5 && s.overflowX <= 0, JSON.stringify([s.buttonRect, s.view, s.overflowX]));
          ok(`短片版面 ${label}：播放鈕沒有蓋到照片${short ? '' : '與其他按鈕'}，夠大`, s.buttonRect.w >= 44 && s.buttonRect.h >= 44 && !overlap(s.buttonRect, s.img) && (short || s.nav.every((n) => !overlap(s.buttonRect, n))), JSON.stringify([s.buttonRect, s.img, s.nav]));
          const tileH = await page.evaluate(() => document.querySelector('.calls-tile__btn').getBoundingClientRect().height);
          ok(`短片版面 ${label}：操作提示沒有壓到播放鈕，播放鈕的正中央按得到`, s.hints.every((h) => !overlap(h, s.buttonRect)) && s.buttonHit, JSON.stringify([s.hints, s.buttonRect, s.buttonHit]));
          // 照片大小的下限：很矮的寬視窗再加上文字 200%（這裡的 900×480）放不下，照片會比格子裡的縮圖小，README 記在已知的限制裡，這一項不看它
          const cramped = !!view.zoom && view.height < 560 && view.width >= 900;
          if (!(short || cramped)) { ok(`短片版面 ${label}：有短片的照片沒有被播放鈕那一列壓得太小（高度至少是格子的 1.4 倍）`, s.img.h >= tileH * 1.4, JSON.stringify([s.img.h, tileH])); }
          // 載入失敗：那一行字比較長，按鈕的字也換了
          await page.click('#lightbox-clip-btn');
          await waitButton(page, UI.callsClipRetry[lang]);
          const e = await clipState(page);
          const line = await page.evaluate(() => { const r = document.querySelector('#lightbox-clip-status').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
          ok(`短片版面 ${label}：載入失敗時，那一行字與按鈕都沒有超出畫面、沒有蓋到照片，沒有橫向捲軸`, line.w > 0 && line.x >= -0.5 && line.x + line.w <= vw + 0.5 && e.buttonRect.x >= -0.5 && e.buttonRect.x + e.buttonRect.w <= vw + 0.5 && e.buttonRect.y >= 0 && e.buttonRect.y + e.buttonRect.h <= view.height + 0.5 && line.y + line.h <= view.height + 0.5 && e.overflowX <= 0 && !overlap(e.buttonRect, e.img) && !overlap(line, e.img) && e.hints.every((h) => !overlap(h, e.buttonRect) && !overlap(h, line)), JSON.stringify([line, e.buttonRect, e.img, e.hints, e.overflowX]));
          if (!(short || cramped)) { ok(`短片版面 ${label}：載入失敗時照片沒有被壓得太小（高度至少是格子的 1.2 倍）`, e.img.h >= tileH * 1.2, JSON.stringify([e.img.h, tileH])); }
          await context.close();
        });
      }
    }

    /* ---------- 11. 導覽、選單與鍵盤焦點：檢查都在 scripts/qa-nav.js ---------- */
    await step('nav', async () => {
      await require('./qa-nav.js').calls({ browser, baseUrl, outDir, ok, report, axeSource });
    });
  } catch (e) {
    report.fail.push('runner crashed: ' + (e.stack || e.message));
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`PASS ${report.pass.length}  FAIL ${report.fail.length}  WARN ${report.warn.length}`);
  for (const f of report.fail) console.log('FAIL ' + f);
  for (const w of report.warn) console.log('WARN ' + w);
  process.exit(report.fail.length ? 1 : 0);
})();
