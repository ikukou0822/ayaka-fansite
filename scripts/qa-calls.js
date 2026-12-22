// 視訊回憶頁（calls.html）的品質檢查（headless Chromium + Playwright），寫法和 scripts/qa-games.js 相同。
// 先在另一個終端機執行 python3 -m http.server 8000 --bind 127.0.0.1，接著：
//   node scripts/qa-calls.js http://127.0.0.1:8000/ qa-output/calls
// 無法下載 Playwright 內建的瀏覽器時：QA_CHROME_PATH=/path/to/chrome node scripts/qa-calls.js …
// 截圖與 report.json 會放在指定的資料夾（qa-output/ 已在 .gitignore；截圖裡有照片，不要放進 repo）。
//
// 檢查的重點：小標的寫法和網站主人指定的相同；每一組的張數與順序和資料相同；格子裡沒有圖說；
// 版面沒有裁掉任何一張的畫面、挑到的 WebP 不比 JPEG 大；放大檢視的鍵盤、觸控與宣告；
// 日文／中文、深色模式、各種寬度不出現橫向捲軸；CSP 實測、不連到別的網站；noindex, noimageindex；停用 JavaScript 與資料壞掉時的畫面；axe。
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
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; upgrade-insecure-requests; require-trusted-types-for 'script'; trusted-types 'none'";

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
      ok('CSP 和首頁相同', meta === CSP, meta);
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

    /* ---------- 10. 導覽、選單與鍵盤焦點：檢查都在 scripts/qa-nav.js ---------- */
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
