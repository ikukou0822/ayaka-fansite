// 小遊戲頁（games.html）的品質檢查（headless Chromium + Playwright），寫法和 scripts/qa.js 相同。
// 先在另一個終端機執行 python3 -m http.server 8000 --bind 127.0.0.1，接著：
//   node scripts/qa-games.js http://127.0.0.1:8000/ qa-output/games
// 無法下載 Playwright 內建的瀏覽器時：QA_CHROME_PATH=/path/to/chrome node scripts/qa-games.js …
// 截圖與 report.json 會放在指定的資料夾。
//
// 測試怎麼知道哪兩張牌是一對：和玩家一樣，把牌翻開之後才看它是哪張照片（讀翻開的牌上那張 <img> 的檔名）。
// 正式的程式沒有為測試留任何後門：背面朝上的牌在畫面與 DOM 裡都沒有照片的線索（這支腳本也會檢查這一點）。
'use strict';
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const baseUrl = (process.argv[2] || 'http://127.0.0.1:8000/').replace(/\/?$/, '/');
const outDir = process.argv[3] || path.join(__dirname, '..', 'qa-output', 'games');
const gamesUrl = baseUrl + 'games.html';
const origin = new URL(baseUrl).origin;
fs.mkdirSync(outDir, { recursive: true });

let axeSource = null;
try { axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'); } catch (e) { /* optional */ }

// data.js（文字與設定）：和頁面上的結果比對用
global.window = {};
require(path.join(__dirname, '..', 'data.js'));
const DATA = global.window.SITE_DATA;
const UI = DATA.ui;
const PHOTO_IDS = DATA.games.memory.photos.map((src) => src.match(/ayaka-(\d\d)/)[1]);
const CAPTIONS = { ja: {}, zh: {} };
for (const src of DATA.games.memory.photos) {
  const photo = DATA.photos.find((p) => p.src === src);
  const id = src.match(/ayaka-(\d\d)/)[1];
  CAPTIONS.ja[id] = photo.alt_ja; CAPTIONS.zh[id] = photo.alt_zh;
}
const MISMATCH_MS = DATA.games.memory.mismatchMs;
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; upgrade-insecure-requests; require-trusted-types-for 'script'; trusted-types 'none'";

const report = { baseUrl, pass: [], fail: [], warn: [], info: {}, screenshots: [] };
const ok = (name, cond, detail) => { (cond ? report.pass : report.fail).push(detail ? `${name}: ${detail}` : name); return !!cond; };

async function newPage(browser, opts = {}) {
  const context = await browser.newContext({
    viewport: { width: opts.width || 375, height: opts.height || ((opts.width || 375) < 700 ? 812 : 900) },
    deviceScaleFactor: 1,
    colorScheme: opts.colorScheme || 'light',
    reducedMotion: opts.reducedMotion || 'no-preference',
    hasTouch: !!opts.hasTouch,
    isMobile: !!opts.isMobile,
    javaScriptEnabled: opts.javaScriptEnabled !== false,
    locale: 'ja-JP',
    timezoneId: 'Asia/Taipei',
    bypassCSP: !!opts.bypassCSP,
  });
  const page = await context.newPage();
  page.__errors = [];
  page.__requests = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') page.__errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => page.__errors.push('pageerror: ' + e.message));
  page.on('request', (r) => page.__requests.push(r.url()));
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations.push(e.violatedDirective + ' blocked ' + (e.blockedURI || 'inline') + ' @' + e.sourceFile + ':' + e.lineNumber);
    });
  });
  return { context, page };
}
async function openGames(browser, opts = {}) {
  const made = await newPage(browser, opts);
  await made.page.goto(gamesUrl, { waitUntil: 'load' });
  await made.page.waitForFunction(() => document.querySelectorAll('.memory-card').length === 12, null, { timeout: 10000 });
  if (opts.lang === 'zh') { await switchLang(made.page, 'zh'); }
  return made;
}
async function switchLang(page, lang) {
  await page.click(`.lang-switch__btn[data-lang="${lang}"]`);
  await page.waitForFunction((want) => document.documentElement.lang === want, lang === 'zh' ? 'zh-Hant' : 'ja');
}

/** 每張牌現在的樣子：只讀畫面上本來就有的東西（class、aria-label、翻開的牌上的 <img>） */
function cardsState(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('.memory-card')).map((btn) => {
    const img = btn.querySelector('img');
    const m = img && ((img.currentSrc || '') + ' ' + (img.getAttribute('src') || '')).match(/ayaka-(\d\d)/);
    return {
      label: btn.getAttribute('aria-label') || '', up: btn.classList.contains('is-up'), matched: btn.classList.contains('is-matched'),
      disabled: btn.getAttribute('aria-disabled'), photo: m ? m[1] : null, imgs: btn.querySelectorAll('img').length,
    };
  }));
}
function statusState(page) {
  return page.evaluate(() => {
    const vis = (el) => !!el && !el.closest('[hidden]') && el.getBoundingClientRect().width > 0;
    const text = (sel) => { const el = document.querySelector(sel); return el ? el.textContent.trim() : null; };
    return {
      pairs: text('#memory-pairs'), turns: text('#memory-turns'), live: text('#memory-live'),
      pairsShown: vis(document.querySelector('#memory-pairs')), doneShown: vis(document.querySelector('#memory-done')),
      doneText: text('.memory-status__done-text'), doneTurns: text('#memory-done-turns'), restart: text('#memory-restart'),
      blooms: document.querySelectorAll('#memory-blooms .bloom.is-on').length, bloomsTotal: document.querySelectorAll('#memory-blooms .bloom').length,
      errorShown: vis(document.querySelector('#memory-error')), lang: document.documentElement.lang,
    };
  });
}
/** 翻開第 i 張（滑鼠），回傳翻開後看到的是哪張照片 */
async function clickFlip(page, i) {
  const before = (await cardsState(page))[i];
  if (before.matched) { return before.photo; }   // 已配對的牌照片本來就看得到，不用再點
  await page.locator('.memory-card').nth(i).click();
  return (await cardsState(page))[i].photo;
}
function waitBack(page) {
  return page.waitForFunction(() => !document.querySelector('.memory-card.is-up:not(.is-matched)'), null, { timeout: 4000 });
}
/** 把還沒配對的牌兩張兩張翻過一次，記下每個位置是哪張照片（翻了才知道；已配對的直接看）。
    呼叫時不可以有翻開到一半的牌。回傳 { order, turns, natural } */
async function explore(page, flip) {
  const now = await cardsState(page);
  const order = now.map((c) => (c.matched ? c.photo : null));
  const rest = now.map((c, i) => (c.matched ? -1 : i)).filter((i) => i !== -1);
  let natural = 0;
  for (let k = 0; k < rest.length; k += 2) {
    const a = rest[k], b = rest[k + 1];
    order[a] = await flip(page, a);
    order[b] = await flip(page, b);
    if (order[a] === order[b]) { natural++; } else { await waitBack(page); }
  }
  return { order, turns: rest.length / 2, natural };
}
/** 依記下來的位置把還沒配對的配完（最多 limit 組）。回傳多花了幾回合 */
async function finish(page, order, flip, limit = 99) {
  const byPhoto = {};
  order.forEach((photo, i) => { (byPhoto[photo] = byPhoto[photo] || []).push(i); });
  let turns = 0;
  for (const [a, b] of Object.values(byPhoto)) {
    if (turns >= limit) { break; }
    const now = await cardsState(page);
    if (now[a].matched) { continue; }
    await flip(page, a);
    await flip(page, b);
    turns++;
  }
  return turns;
}
async function shot(page, name) {
  const file = path.join(outDir, name + '.png');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: file, fullPage: true });
  report.screenshots.push(name + '.png');
}
async function runAxe(page, name) {
  if (!axeSource) { report.warn.push('axe-core not installed: ' + name); return; }
  await page.evaluate(axeSource);
  const res = await page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, target: v.nodes[0] && v.nodes[0].target }));
  });
  report.info['axe ' + name] = res;
  ok(`axe: no violations (${name})`, res.length === 0, JSON.stringify(res));
}

(async () => {
  const browser = await chromium.launch(process.env.QA_CHROME_PATH ? { executablePath: process.env.QA_CHROME_PATH } : {});
  try {
    // ---------- 1. 各種寬度、兩種語言：版面 ----------
    for (const width of [320, 375, 390, 768, 1280, 1440]) {
      const { context, page } = await openGames(browser, { width });
      for (const lang of ['ja', 'zh']) {
        if (lang === 'zh') { await switchLang(page, 'zh'); }
        const m = await page.evaluate(() => {
          const cards = Array.from(document.querySelectorAll('.memory-card'));
          const rects = cards.map((c) => c.getBoundingClientRect());
          const cols = new Set(rects.map((r) => Math.round(r.left))).size;
          const rows = new Set(rects.map((r) => Math.round(r.top))).size;
          const board = document.querySelector('.memory-board').getBoundingClientRect();
          const status = document.querySelector('.memory-status').getBoundingClientRect();
          const restart = document.querySelector('#memory-restart').getBoundingClientRect();
          // 2026-12-08：頁首加了導覽。1100px 以上最右邊是語言鈕；比它窄的時候最右邊是選單鈕（語言鈕在它左邊）
          const menuBtn = document.getElementById('site-menu-toggle').getBoundingClientRect();
          const langBtn = menuBtn.width > 0 ? menuBtn : document.querySelector('.lang-switch').getBoundingClientRect();
          return {
            sw: document.documentElement.scrollWidth, iw: window.innerWidth, bodyOverflowX: getComputedStyle(document.body).overflowX,
            n: cards.length, allButtons: cards.every((c) => c.tagName === 'BUTTON' && c.type === 'button'), cols, rows,
            minW: Math.min(...rects.map((r) => r.width)), minH: Math.min(...rects.map((r) => r.height)),
            ratio: rects.map((r) => r.width / r.height),
            boardH: Math.round(board.height), statusToBoardBottom: Math.round(board.bottom - status.top), vh: window.innerHeight,
            restartH: Math.round(restart.height), restartRight: Math.round(restart.right), langRight: Math.round(langBtn.right),
            h1: document.querySelector('h1').textContent, h2: document.querySelector('.game h2').textContent, h1s: document.querySelectorAll('h1').length,
            rule: document.querySelector('.game__rule').textContent, title: document.title, lang: document.documentElement.lang,
            back: (document.querySelector('.games__back a') || {}).getAttribute ? document.querySelector('.games__back a').getAttribute('href') : null,
            brandHref: document.querySelector('.brand').getAttribute('href'), headerPosition: getComputedStyle(document.querySelector('.site-header')).position,
            footer: document.querySelector('#footer-disclaimer').textContent.length > 0 && document.querySelector('#footer-updated').textContent.length > 0,
            sections: document.querySelectorAll('main section.game').length,
          };
        });
        ok(`no horizontal overflow @${width} (${lang})`, m.sw <= m.iw, JSON.stringify({ sw: m.sw, iw: m.iw }));
        ok(`layout fits without hiding overflow on body @${width} (${lang})`, m.bodyOverflowX === 'visible', m.bodyOverflowX);
        ok(`12 cards, every card is a <button type="button"> @${width} (${lang})`, m.n === 12 && m.allButtons, JSON.stringify({ n: m.n, b: m.allButtons }));
        ok(`grid is ${width < 560 ? '3×4' : '4×3'} @${width} (${lang})`, width < 560 ? (m.cols === 3 && m.rows === 4) : (m.cols === 4 && m.rows === 3), `${m.cols}×${m.rows}`);
        ok(`cards are large enough to see and tap (>= 88×110) @${width} (${lang})`, m.minW >= 88 && m.minH >= 110, `${Math.round(m.minW)}×${Math.round(m.minH)}`);
        ok(`cards are 4:5 like the photos @${width} (${lang})`, m.ratio.every((r) => Math.abs(r - 0.8) < 0.01), JSON.stringify(m.ratio.slice(0, 2)));
        ok(`status row and the whole board fit in one screen @${width} (${lang})`, m.statusToBoardBottom <= m.vh, JSON.stringify({ need: m.statusToBoardBottom, vh: m.vh }));
        ok(`restart button is at least 40px tall and inside the viewport @${width} (${lang})`, m.restartH >= 40 && m.restartRight <= m.iw, JSON.stringify({ h: m.restartH, r: m.restartRight }));
        ok(`language switch${width < 1100 ? ' and menu button sit' : ' sits'} at the right edge of the header @${width} (${lang})`, m.langRight >= Math.min(m.iw, 1080 + (m.iw - 1080) / 2) - 40, String(m.langRight));
        ok(`page title, game title and rule come from data.js @${width} (${lang})`, m.h1 === UI.gamesTitle[lang] && m.h2 === UI.memoryTitle[lang] && m.rule === UI.memoryRule[lang] && m.title === UI.gamesDocTitle[lang] && m.h1s === 1, JSON.stringify({ h1: m.h1, h2: m.h2, rule: m.rule, title: m.title }));
        ok(`html lang follows the language @${width} (${lang})`, m.lang === (lang === 'zh' ? 'zh-Hant' : 'ja'), m.lang);
        // 2026-12-08：頁首仍然不固定；position 從 static 改成 relative，展開的選單才能貼著頁首下緣定位
        ok(`header like the letter page (brand links home, not sticky), back link and footer present @${width} (${lang})`, m.brandHref === 'index.html' && m.back === 'index.html' && (m.headerPosition === 'static' || m.headerPosition === 'relative') && m.footer, JSON.stringify({ b: m.brandHref, back: m.back, pos: m.headerPosition, f: m.footer }));
        ok(`exactly one game section, no placeholders @${width} (${lang})`, m.sections === 1, String(m.sections));
        if (lang === 'ja' && [320, 390, 768, 1440].includes(width)) { await shot(page, `start-ja-light-${width}`); }
      }
      ok(`no console errors or warnings @${width}`, page.__errors.length === 0, JSON.stringify(page.__errors));
      await context.close();
    }

    // ---------- 2. 安全設定、網路請求、沒有答案的線索 ----------
    {
      const { context, page } = await openGames(browser, { width: 375 });
      const sec = await page.evaluate(() => ({
        inlineScripts: Array.from(document.scripts).filter((s) => !s.src).length,
        styleEls: document.querySelectorAll('style').length,
        styleAttrs: document.querySelectorAll('[style]').length,
        onAttrs: Array.from(document.querySelectorAll('*')).filter((el) => Array.from(el.attributes).some((a) => /^on/i.test(a.name))).length,
        csp: (document.querySelector('meta[http-equiv="Content-Security-Policy"]') || {}).content || null,
        referrer: (document.querySelector('meta[name="referrer"]') || {}).content || null,
        scripts: Array.from(document.scripts).map((s) => s.getAttribute('src')),
        styles: Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map((l) => l.getAttribute('href')),
        storage: (() => { try { return Object.keys(localStorage); } catch (e) { return ['ERR']; } })(),
        cookies: document.cookie,
      }));
      const indexCsp = await (await context.request.get(baseUrl + 'index.html')).text();
      ok('CSP meta is identical to index.html (incl. trusted types)', sec.csp === CSP && indexCsp.includes(`content="${CSP}"`), sec.csp);
      ok('referrer policy is no-referrer', sec.referrer === 'no-referrer', sec.referrer);
      ok('no inline scripts, <style> elements, style attributes or on* attributes', sec.inlineScripts === 0 && sec.styleEls === 0 && sec.styleAttrs === 0 && sec.onAttrs === 0, JSON.stringify(sec));
      ok('scripts and styles are the expected same-site files', JSON.stringify(sec.scripts) === JSON.stringify(['data.js', 'nav.js', 'games.js', 'game-memory-core.js', 'game-memory.js']) && JSON.stringify(sec.styles) === JSON.stringify(['styles.css', 'games.css']), JSON.stringify([sec.scripts, sec.styles]));

      // 玩一整局，再看整段期間的請求、CSP 違規、console、儲存空間
      const ex = await explore(page, clickFlip);
      await finish(page, ex.order, clickFlip);
      await page.waitForTimeout(900);
      const requests = page.__requests.slice();
      const external = requests.filter((u) => !u.startsWith(origin + '/') && !u.startsWith('data:'));
      ok('no request leaves the site while loading and playing a whole game', external.length === 0, JSON.stringify(external));
      ok('only event photos are requested (no call-* screenshots, no full-size originals)', requests.every((u) => !/call-\d|-full\.webp|-1024\.webp/.test(u)) && requests.some((u) => /ayaka-\d\d-480\.webp/.test(u)), JSON.stringify(requests.filter((u) => /photos\//.test(u)).map((u) => u.split('/').pop())));
      const requestedPhotos = Array.from(new Set(requests.map((u) => (u.match(/photos\/ayaka-(\d\d)/) || [])[1]).filter(Boolean))).sort();
      ok('exactly the 6 configured photos are requested', JSON.stringify(requestedPhotos) === JSON.stringify(PHOTO_IDS.slice().sort()), JSON.stringify(requestedPhotos));
      const violations = await page.evaluate(() => window.__cspViolations);
      ok('no CSP violations during a whole game', violations.length === 0, JSON.stringify(violations));
      ok('no console errors or warnings during a whole game', page.__errors.length === 0, JSON.stringify(page.__errors));
      const after = await page.evaluate(() => ({ storage: (() => { try { return Object.entries(localStorage); } catch (e) { return [['ERR', '']]; } })(), session: (() => { try { return sessionStorage.length; } catch (e) { return -1; } })(), cookies: document.cookie }));
      ok('nothing about the game is stored (no localStorage, sessionStorage or cookies before a language is chosen)', after.storage.length === 0 && after.session === 0 && after.cookies === '', JSON.stringify(after));
      report.info.requests = requests.map((u) => u.replace(origin, ''));

      // Trusted Types：字串形式的 innerHTML 會被瀏覽器擋下來
      const tt = await page.evaluate(() => { try { document.createElement('div').innerHTML = '<b>x</b>'; return 'allowed'; } catch (e) { return e.name; } });
      ok('Trusted Types blocks string innerHTML on this page', tt === 'TypeError', tt);
      await context.close();
    }
    {
      // 背面朝上的牌：畫面與 DOM 裡都沒有它是哪張照片的線索
      const { context, page } = await openGames(browser, { width: 375 });
      const leak = async () => page.evaluate((captions) => {
        const board = document.querySelector('.memory-board');
        const html = new XMLSerializer().serializeToString(board);
        const down = Array.from(board.querySelectorAll('.memory-card:not(.is-up)'));
        const sig = (btn) => { const c = btn.cloneNode(true); c.removeAttribute('aria-label'); return new XMLSerializer().serializeToString(c); };
        return {
          imgsInDown: down.reduce((n, b) => n + b.querySelectorAll('img, picture, source').length, 0),
          dataAttrs: Array.from(board.querySelectorAll('*')).filter((el) => Array.from(el.attributes).some((a) => /^data-/.test(a.name) || a.name === 'id')).length,
          downLabelsWithCaption: down.filter((b) => captions.some((c) => (b.getAttribute('aria-label') || '').includes(c))).length,
          downText: down.map((b) => b.textContent.trim()).filter(Boolean).length,
          distinctDownMarkup: new Set(down.map(sig)).size,
          photoInHtml: /ayaka-\d\d/.test(html) && down.length === 12,
          down: down.length,
          bg: new Set(down.map((b) => getComputedStyle(b.querySelector('.memory-card__back')).backgroundColor)).size,
        };
      }, Object.values(CAPTIONS.ja).concat(Object.values(CAPTIONS.zh)));
      const l0 = await leak();
      ok('face-down cards carry no photo, caption, data-* or id in the DOM at the start', l0.down === 12 && l0.imgsInDown === 0 && l0.dataAttrs === 0 && l0.downLabelsWithCaption === 0 && l0.downText === 0 && !l0.photoInHtml, JSON.stringify(l0));
      ok('all face-down cards have identical markup (apart from "card N") and the same back colour', l0.distinctDownMarkup === 1 && l0.bg === 1, JSON.stringify(l0));
      const tilts = await page.evaluate(() => Array.from(document.querySelectorAll('.memory-card')).map((b) => getComputedStyle(b).getPropertyValue('--g-tilt').trim()));
      const first = await clickFlip(page, 0);
      const s1 = await cardsState(page);
      ok('after flipping one card, only that card has a photo in the DOM', s1[0].imgs === 1 && s1.filter((c) => c.imgs > 0).length === 1 && PHOTO_IDS.includes(first), JSON.stringify(s1.map((c) => c.imgs)));
      // 找一組錯配，等它翻回去
      let second = await clickFlip(page, 1);
      if (second === first) { await clickFlip(page, 2); const third = await clickFlip(page, 3); report.info.leakNote = 'first two cards matched; used cards 2 and 3 (' + third + ')'; }
      await waitBack(page);
      await page.waitForTimeout(700);   // 翻回去的動畫結束後，照片才從頁面拿掉
      const l1 = await leak();
      const s2 = await cardsState(page);
      ok('after a mismatch flips back, the photos are removed from the DOM again', l1.imgsInDown === 0 && l1.downLabelsWithCaption === 0 && s2.filter((c) => !c.matched).every((c) => c.imgs === 0), JSON.stringify(l1));
      // 牌背的花歪的角度只跟位置有關：重新開始（重新洗牌）之後每個位置的角度不變
      await page.click('#memory-restart');
      const tilts2 = await page.evaluate(() => Array.from(document.querySelectorAll('.memory-card')).map((b) => getComputedStyle(b).getPropertyValue('--g-tilt').trim()));
      ok('the tilt of the flower on the back depends on position only (same after reshuffling)', JSON.stringify(tilts) === JSON.stringify(tilts2), JSON.stringify(tilts2));
      await context.close();
    }

    // ---------- 3. 完整玩完一局（滑鼠）、播報、完成畫面、照片不被裁切 ----------
    for (const width of [375, 1280]) {
      const { context, page } = await openGames(browser, { width });
      const s0 = await statusState(page);
      ok(`start: 0／6 pairs, 0 turns, 6 empty blooms, no completion message, live region empty @${width}`, s0.pairs === '0／6' && s0.turns === '0' && s0.blooms === 0 && s0.bloomsTotal === 6 && !s0.doneShown && s0.live === '' && !s0.errorShown, JSON.stringify(s0));
      const liveAttrs = await page.evaluate(() => { const el = document.querySelector('#memory-live'); const st = document.querySelector('#memory-status'); return { live: el.getAttribute('aria-live'), role: el.getAttribute('role'), statusLive: st.getAttribute('aria-live'), nested: !!st.querySelector('[aria-live]'), liveCount: document.querySelectorAll('main [aria-live]').length }; });
      ok(`one polite live region; the visible status is not announced twice @${width}`, liveAttrs.live === 'polite' && liveAttrs.role === 'status' && !liveAttrs.statusLive && !liveAttrs.nested && liveAttrs.liveCount === 1, JSON.stringify(liveAttrs));

      // 第一張
      const p0 = await clickFlip(page, 0);
      let st = await statusState(page);
      let cs = await cardsState(page);
      ok(`first card: face up, labelled with its photo, announced by caption only; no turn counted yet @${width}`, cs[0].up && !cs[0].matched && cs[0].label === UI.memoryCardUp.ja.replace('{n}', '1').replace('{caption}', CAPTIONS.ja[p0]) && st.live === CAPTIONS.ja[p0] && st.turns === '0', JSON.stringify({ c: cs[0], st }));
      // 把其餘的翻完（從第二張繼續）
      const order = [p0];
      order[1] = await clickFlip(page, 1);
      st = await statusState(page);
      if (order[0] === order[1]) {
        ok(`second card (same photo): announced as a match @${width}`, st.live === UI.memorySayMatch.ja.replace('{caption}', CAPTIONS.ja[order[1]]).replace('{matched}', '1').replace('{total}', '6') && st.pairs === '1／6' && st.turns === '1', JSON.stringify(st));
      } else {
        ok(`second card (different photo): announced as a miss, one turn counted, no pair @${width}`, st.live === UI.memorySayMiss.ja.replace('{caption}', CAPTIONS.ja[order[1]]) && st.pairs === '0／6' && st.turns === '1', JSON.stringify(st));
        await waitBack(page);
        const st2 = await statusState(page);
        ok(`flipping back is not announced again @${width}`, st2.live === st.live, st2.live);
      }
      let natural = order[0] === order[1] ? 1 : 0;
      for (let i = 2; i < 12; i += 2) {
        order[i] = await clickFlip(page, i);
        order[i + 1] = await clickFlip(page, i + 1);
        if (order[i] === order[i + 1]) { natural++; } else { await waitBack(page); }
      }
      const counts = {};
      order.forEach((p) => { counts[p] = (counts[p] || 0) + 1; });
      ok(`the deck has each of the 6 configured photos exactly twice @${width}`, Object.keys(counts).sort().join() === PHOTO_IDS.slice().sort().join() && Object.values(counts).every((n) => n === 2), JSON.stringify(order));
      st = await statusState(page);
      ok(`after turning over all 12 once: 6 turns, ${natural} pair(s) @${width}`, st.turns === '6' && st.pairs === `${natural}／6` && st.blooms === natural, JSON.stringify(st));

      // 配到剩最後一組之前，看一次「配對成功」的畫面
      const before = natural;
      const used = await finish(page, order, clickFlip, 1);
      st = await statusState(page);
      cs = await cardsState(page);
      if (before < 6 && used === 1) {
        const matchedNow = cs.filter((c) => c.matched);
        ok(`a match: both cards stay face up, marked matched (label + aria-disabled), a bloom opens @${width}`, matchedNow.length === (before + 1) * 2 && matchedNow.every((c) => c.up && c.disabled === 'true' && c.label.endsWith('（そろいました）') && c.imgs === 1) && st.blooms === before + 1 && st.pairs === `${before + 1}／6`, JSON.stringify({ st, n: matchedNow.length }));
      }
      const more = await finish(page, order, clickFlip);
      const expectedTurns = 6 + used + more;
      await page.waitForTimeout(900);
      st = await statusState(page);
      cs = await cardsState(page);
      ok(`finished: completion message, turn count and restart button match data.js exactly @${width}`, st.doneShown && st.doneText === UI.memoryDone.ja && st.doneTurns === UI.memoryDoneTurns.ja.replace('{turns}', String(expectedTurns)) && st.restart === UI.memoryRestart.ja && !st.pairsShown && st.blooms === 6, JSON.stringify(st));
      ok(`finished: turns counted correctly (${expectedTurns}) @${width}`, st.turns === String(expectedTurns), st.turns);
      ok(`finished: the live region announces completion once, with the turn count @${width}`, st.live.includes(UI.memoryDone.ja) && st.live.includes(String(expectedTurns)), st.live);
      ok(`finished: all 12 cards stay face up and say which photo they are and that they are matched @${width}`, cs.every((c, i) => c.up && c.matched && c.photo === order[i] && c.label === UI.memoryCardMatched.ja.replace('{n}', String(i + 1)).replace('{caption}', CAPTIONS.ja[order[i]])), JSON.stringify(cs.map((c) => c.label)));
      const focusAfter = await page.evaluate(() => ({ id: document.activeElement && document.activeElement.id, describedby: document.activeElement && document.activeElement.getAttribute('aria-describedby'), statusTop: Math.round(document.querySelector('#memory-status').getBoundingClientRect().top), vh: window.innerHeight }));
      ok(`finished: focus moves to the restart button (described by the completion message) and the message is on screen @${width}`, focusAfter.id === 'memory-restart' && focusAfter.describedby === 'memory-done' && focusAfter.statusTop >= 0 && focusAfter.statusTop < focusAfter.vh, JSON.stringify(focusAfter));
      // 照片完整：整張照片都在牌裡（牌與照片同比例，object-fit 不會裁到），而且真的載入了
      const crop = await page.evaluate(() => Array.from(document.querySelectorAll('.memory-card')).map((btn) => {
        const img = btn.querySelector('img'); const r = img.getBoundingClientRect(); const b = btn.getBoundingClientRect();
        const scale = Math.max(r.width / img.naturalWidth, r.height / img.naturalHeight);   // object-fit: cover
        return {
          loaded: img.complete && img.naturalWidth > 0, src: (img.currentSrc || '').split('/').pop(),
          cutX: Math.round(img.naturalWidth * scale - r.width), cutY: Math.round(img.naturalHeight * scale - r.height),
          fills: Math.abs(r.width - b.width) < 1 && Math.abs(r.height - b.height) < 1, fit: getComputedStyle(img).objectFit,
          enough: img.naturalWidth >= r.width * (window.devicePixelRatio || 1),
        };
      }));
      ok(`photos are shown whole: nothing is cropped (≤1px), each fills its card @${width}`, crop.every((c) => c.loaded && c.cutX <= 1 && c.cutY <= 1 && c.fills), JSON.stringify(crop.filter((c) => !(c.loaded && c.cutX <= 1 && c.cutY <= 1 && c.fills))));
      ok(`photos use the WebP thumbnails and are sharp enough for the card size @${width}`, crop.every((c) => /-(480|800)\.webp$/.test(c.src) && c.enough), JSON.stringify(crop.map((c) => c.src)));
      // 已配對的牌再點也沒有反應
      await page.locator('.memory-card').nth(0).click({ force: true });
      const st3 = await statusState(page);
      ok(`clicking a matched card after the game is over changes nothing @${width}`, st3.turns === st.turns && st3.doneShown, JSON.stringify(st3));
      ok(`no console errors or warnings in a full game @${width}`, page.__errors.length === 0, JSON.stringify(page.__errors));
      await context.close();
    }

    // ---------- 4. 錯配：停留約一秒後翻回；等待期間點第三張沒有反應 ----------
    {
      const { context, page } = await openGames(browser, { width: 375 });
      let a = 0, b = 1;
      let pa = await clickFlip(page, a), pb = await clickFlip(page, b);
      if (pa === pb) { a = 2; b = 3; pa = await clickFlip(page, a); pb = await clickFlip(page, b); }
      if (pa === pb) { a = 4; b = 5; pa = await clickFlip(page, a); pb = await clickFlip(page, b); }
      const t0 = Date.now();
      const third = [6, 7, 8].find((i) => i !== a && i !== b);
      await page.locator('.memory-card').nth(third).click();
      await page.locator('.memory-card').nth(a).click();   // 翻開中的牌再點一次
      const during = await cardsState(page);
      const stDuring = await statusState(page);
      const turnsBefore = stDuring.turns;
      ok('mismatch: both cards stay up for a moment; a third card clicked while waiting stays face down', during[a].up && during[b].up && !during[third].up && during[third].imgs === 0 && during.filter((c) => c.up && !c.matched).length === 2, JSON.stringify(during.map((c) => c.up)));
      await waitBack(page);
      const elapsed = Date.now() - t0;
      ok(`mismatch: cards flip back after about ${MISMATCH_MS}ms (measured from just after the second click)`, elapsed >= MISMATCH_MS - 250 && elapsed <= MISMATCH_MS + 500, elapsed + 'ms');
      const afterBack = await cardsState(page);
      const stAfter = await statusState(page);
      ok('mismatch: after flipping back both are face down with neutral labels; turns unchanged by the ignored clicks', !afterBack[a].up && !afterBack[b].up && afterBack[a].label === UI.memoryCardDown.ja.replace('{n}', String(a + 1)) && stAfter.turns === turnsBefore, JSON.stringify({ stAfter, la: afterBack[a].label }));
      // 翻回去之後可以正常繼續
      const again = await clickFlip(page, third);
      ok('mismatch: play continues normally afterwards', !!again && (await cardsState(page))[third].up);
      await context.close();
    }

    // ---------- 5. 快速連點、重複點同一張 ----------
    {
      const { context, page } = await openGames(browser, { width: 375 });
      await page.locator('.memory-card').nth(4).dblclick();
      let cs = await cardsState(page); let st = await statusState(page);
      ok('double-click on one card: it is just the first card (not matched with itself, no turn)', cs[4].up && !cs[4].matched && cs.filter((c) => c.up).length === 1 && st.turns === '0', JSON.stringify(st));
      for (let i = 0; i < 6; i++) { await page.locator('.memory-card').nth(4).click({ delay: 0 }); }
      st = await statusState(page);
      ok('clicking the same card 6 more times: still one card up, 0 turns', (await cardsState(page)).filter((c) => c.up).length === 1 && st.turns === '0', JSON.stringify(st));
      // 同一瞬間把 12 張都按下去（比任何手指都快）
      await page.evaluate(() => { document.querySelectorAll('.memory-card').forEach((b) => b.click()); document.querySelectorAll('.memory-card').forEach((b) => b.click()); });
      cs = await cardsState(page); st = await statusState(page);
      const upNow = cs.filter((c) => c.up).length;
      const consistent = (list) => { const up = list.filter((c) => c.up && !c.matched).length; const matched = list.filter((c) => c.matched).length; return up <= 2 && matched % 2 === 0; };
      ok('pressing all 12 cards in the same instant: state stays consistent (never more than two unmatched cards face up)', consistent(cs) && Number(st.turns) >= 1 && upNow <= 12, JSON.stringify({ up: cs.map((c) => (c.matched ? 'M' : c.up ? 'U' : '-')).join(''), st }));
      // 連續 40 次亂點，中間不等待
      for (let i = 0; i < 40; i++) {
        await page.evaluate((n) => document.querySelectorAll('.memory-card')[n].click(), (i * 7) % 12);
        if (i % 5 === 0) { const now = await cardsState(page); if (!consistent(now)) { ok('rapid random clicks keep the state consistent', false, JSON.stringify(now)); break; } }
      }
      await page.waitForTimeout(MISMATCH_MS + 700);
      cs = await cardsState(page); st = await statusState(page);
      const matchedPairs = cs.filter((c) => c.matched).length / 2;
      ok('after rapid random clicks: counters agree with the cards; unmatched cards hold no photo', consistent(cs) && st.pairs === `${matchedPairs}／6` && st.blooms === matchedPairs && cs.filter((c) => !c.up).every((c) => c.imgs === 0), JSON.stringify({ st, cards: cs.map((c) => (c.matched ? 'M' : c.up ? 'U' : '-')).join('') }));
      // 之後還能正常玩完
      const up = cs.findIndex((c) => c.up && !c.matched);
      if (up !== -1) { const other = cs.findIndex((c, i) => !c.up && i !== up); await clickFlip(page, other); await page.waitForTimeout(MISMATCH_MS + 700); }
      const order = [];
      const now = await cardsState(page);
      for (let i = 0; i < 12; i++) { if (now[i].matched) { order[i] = now[i].photo; } }
      const rest = now.map((c, i) => (c.matched ? -1 : i)).filter((i) => i !== -1);
      for (let k = 0; k < rest.length; k += 2) {
        order[rest[k]] = await clickFlip(page, rest[k]); order[rest[k + 1]] = await clickFlip(page, rest[k + 1]);
        if (order[rest[k]] !== order[rest[k + 1]]) { await waitBack(page); }
      }
      await finish(page, order, clickFlip);
      st = await statusState(page);
      ok('after rapid clicking the game can still be completed normally', st.doneShown && st.blooms === 6, JSON.stringify(st));
      ok('no console errors or warnings while rapid clicking', page.__errors.length === 0, JSON.stringify(page.__errors));
      await context.close();
    }

    // ---------- 6. 遊戲進行中切換語言：只換文字，不重置、不重新洗牌 ----------
    {
      const { context, page } = await openGames(browser, { width: 375 });
      const ex = await explore(page, clickFlip);
      await finish(page, ex.order, clickFlip, 1);             // 至少一組已配對
      const left = (await cardsState(page)).findIndex((c) => !c.matched);
      await clickFlip(page, left);                             // 再翻開一張（還沒配對）
      const beforeCards = await cardsState(page);
      const beforeSt = await statusState(page);
      await switchLang(page, 'zh');
      const zhCards = await cardsState(page);
      const zhSt = await statusState(page);
      const same = (x, y) => x.every((c, i) => c.up === y[i].up && c.matched === y[i].matched && c.photo === y[i].photo && c.imgs === y[i].imgs);
      ok('language switch mid-game: every card keeps its side, photo and matched state; counters unchanged', same(beforeCards, zhCards) && zhSt.pairs === beforeSt.pairs && zhSt.turns === beforeSt.turns && zhSt.blooms === beforeSt.blooms, JSON.stringify({ beforeSt, zhSt }));
      const labelsOk = zhCards.every((c, i) => c.label === (c.matched ? UI.memoryCardMatched.zh : c.up ? UI.memoryCardUp.zh : UI.memoryCardDown.zh).replace('{n}', String(i + 1)).replace('{caption}', c.photo ? CAPTIONS.zh[c.photo] : ''));
      ok('language switch mid-game: card labels, live region and static text switch to Chinese', labelsOk && zhSt.live === CAPTIONS.zh[zhCards[left].photo] && zhSt.restart === UI.memoryRestart.zh && zhSt.lang === 'zh-Hant', JSON.stringify({ live: zhSt.live, labels: zhCards.map((c) => c.label).slice(0, 4) }));
      const zhStatic = await page.evaluate(() => ({ h1: document.querySelector('h1').textContent, h2: document.querySelector('.game h2').textContent, rule: document.querySelector('.game__rule').textContent, pairsLabel: document.querySelector('.memory-status__item--pairs .memory-status__label').textContent, turnsLabel: document.querySelector('.memory-status__item--turns .memory-status__label').textContent, board: document.querySelector('.memory-board').getAttribute('aria-label'), pressed: Array.from(document.querySelectorAll('.lang-switch__btn')).map((b) => b.getAttribute('data-lang') + '=' + b.getAttribute('aria-pressed')).join(), stored: localStorage.getItem('ayaka-fansite:lang'), keys: Object.keys(localStorage), kana: Array.from(document.querySelectorAll('main *')).filter((el) => !el.children.length && /[ぁ-ヿ]/.test(el.textContent)).map((el) => el.textContent) }));
      ok('Chinese texts come from data.js; choice saved with the existing key only; no kana left in the page body', zhStatic.h1 === UI.gamesTitle.zh && zhStatic.h2 === UI.memoryTitle.zh && zhStatic.rule === UI.memoryRule.zh && zhStatic.pairsLabel === UI.memoryPairs.zh && zhStatic.turnsLabel === UI.memoryTurns.zh && zhStatic.board === UI.memoryBoardLabel.zh && zhStatic.pressed === 'ja=false,zh=true' && zhStatic.stored === 'zh' && zhStatic.keys.length === 1 && zhStatic.kana.length === 0, JSON.stringify(zhStatic));
      await switchLang(page, 'ja');
      const jaCards = await cardsState(page);
      ok('switching back to Japanese also keeps the game', same(beforeCards, jaCards) && jaCards.every((c, i) => c.label === beforeCards[i].label));
      await switchLang(page, 'zh');
      // 剩下的照原本記下的位置配完：能配完就表示順序沒有變
      const partner = ex.order.findIndex((p, i) => p === ex.order[left] && i !== left);
      await clickFlip(page, partner);
      await finish(page, ex.order, clickFlip);
      await page.waitForTimeout(800);
      const endSt = await statusState(page);
      const endCards = await cardsState(page);
      ok('the positions noted before switching still hold: the game completes, in Chinese, with the exact completion text', endSt.doneShown && endSt.doneText === UI.memoryDone.zh && endSt.restart === UI.memoryRestart.zh && endCards.every((c, i) => c.photo === ex.order[i]) && /^回合數：\d+$/.test(endSt.doneTurns), JSON.stringify(endSt));
      // 語言設定和首頁共用
      await page.goto(baseUrl, { waitUntil: 'load' });
      ok('the language chosen on the game page is used on the home page too', (await page.evaluate(() => document.documentElement.lang)) === 'zh-Hant');
      await page.goto(gamesUrl, { waitUntil: 'load' });
      ok('the game page opens in the saved language', (await page.evaluate(() => document.documentElement.lang)) === 'zh-Hant' && (await page.title()) === UI.gamesDocTitle.zh);
      await context.close();
    }

    // ---------- 7. 重新開始：清掉計時器、重新洗牌 ----------
    {
      const { context, page } = await openGames(browser, { width: 375 });
      const orders = [];
      for (let round = 0; round < 3; round++) {
        const ex = await explore(page, clickFlip);
        await finish(page, ex.order, clickFlip);
        orders.push(ex.order.join(''));
        await page.waitForTimeout(700);
        await page.click('#memory-restart');
        const cs = await cardsState(page); const st = await statusState(page);
        ok(`restart #${round + 1}: all 12 face down with no photos, 0／6, 0 turns, completion message gone`, cs.length === 12 && cs.every((c) => !c.up && !c.matched && c.imgs === 0 && c.disabled === null) && st.pairs === '0／6' && st.turns === '0' && !st.doneShown && st.pairsShown && st.blooms === 0 && st.live === UI.memorySayNew.ja, JSON.stringify(st));
      }
      ok('restart reshuffles: three games in a row have different layouts', new Set(orders).size === 3, JSON.stringify(orders));
      report.info.shuffles = orders;

      // 錯配還在等待翻回時按重新開始：舊的計時器不會動到新的一局
      let a = 0, b = 1;
      let pa = await clickFlip(page, a), pb = await clickFlip(page, b);
      if (pa === pb) { a = 2; b = 3; pa = await clickFlip(page, a); pb = await clickFlip(page, b); }
      if (pa === pb) { a = 4; b = 5; pa = await clickFlip(page, a); pb = await clickFlip(page, b); }
      await page.waitForTimeout(MISMATCH_MS - 400);
      await page.click('#memory-restart');
      await clickFlip(page, a);                 // 新的一局馬上翻開同一個位置
      await page.waitForTimeout(MISMATCH_MS + 600);   // 舊的計時器早該到了
      const cs = await cardsState(page); const st = await statusState(page);
      ok('restart while a mismatch is waiting: the old timer is cleared (a card turned over in the new game stays up)', cs[a].up && cs[a].imgs === 1 && cs.filter((c) => c.up).length === 1 && st.turns === '0', JSON.stringify({ cards: cs.map((c) => (c.up ? 'U' : '-')).join(''), st }));
      const p2 = await clickFlip(page, b);
      const st2 = await statusState(page);
      ok('…and the new game goes on normally', st2.turns === '1' && !!p2, JSON.stringify(st2));
      ok('no console errors or warnings across restarts', page.__errors.length === 0, JSON.stringify(page.__errors));
      await context.close();
    }

    // ---------- 8. 減少動態效果：不做翻轉動畫，但錯配仍然停留 ----------
    {
      const { context, page } = await openGames(browser, { width: 375, reducedMotion: 'reduce' });
      const motion = await page.evaluate(() => {
        const inner = document.querySelector('.memory-card__inner');
        return { transition: getComputedStyle(inner).transitionDuration, bloom: getComputedStyle(document.querySelector('.bloom')).animationName };
      });
      ok('reduced motion: the card has no flip transition', /^0s(, 0s)*$/.test(motion.transition), motion.transition);
      let a = 0, b = 1;
      await page.locator('.memory-card').nth(a).click();
      const instant = await page.evaluate(() => getComputedStyle(document.querySelector('.memory-card .memory-card__inner')).transform);
      ok('reduced motion: a clicked card shows its photo at once (already fully turned)', /^matrix3d\(-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0/.test(instant), instant);
      let pa = (await cardsState(page))[a].photo, pb = await clickFlip(page, b);
      if (pa === pb) { a = 2; b = 3; pa = await clickFlip(page, a); pb = await clickFlip(page, b); }
      const t0 = Date.now();
      await page.waitForTimeout(MISMATCH_MS - 350);
      const mid = await cardsState(page);
      ok('reduced motion: mismatched cards still stay face up to be looked at', mid[a].up && mid[b].up && mid[a].imgs === 1, JSON.stringify(mid.map((c) => c.up)));
      await waitBack(page);
      const elapsed = Date.now() - t0;
      ok(`reduced motion: they turn back after about ${MISMATCH_MS}ms, same as with motion`, elapsed >= MISMATCH_MS - 250 && elapsed <= MISMATCH_MS + 500, elapsed + 'ms');
      const after = await cardsState(page);
      ok('reduced motion: photos are removed from the DOM immediately when cards turn back', after[a].imgs === 0 && after[b].imgs === 0, JSON.stringify(after.map((c) => c.imgs)));
      const ex = await explore(page, clickFlip);
      await finish(page, ex.order, clickFlip);
      await page.waitForTimeout(200);
      const st = await statusState(page);
      const anim = await page.evaluate(() => ({ bloom: getComputedStyle(document.querySelector('.bloom.is-on')).animationName, badge: getComputedStyle(document.querySelector('.memory-card__badge')).animationName, focus: document.activeElement.id }));
      ok('reduced motion: the game completes; blooms and badges do not animate; focus still moves to restart', st.doneShown && anim.bloom === 'none' && anim.badge === 'none' && anim.focus === 'memory-restart', JSON.stringify(anim));
      await context.close();
    }

    // ---------- 9. 深色模式 ----------
    {
      const { context, page } = await openGames(browser, { width: 375, colorScheme: 'dark' });
      const lum = (rgb) => { const m = rgb.match(/\d+(\.\d+)?/g).map(Number); return (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255; };
      await clickFlip(page, 0);
      const dark = await page.evaluate(() => {
        const cs = (sel, prop) => getComputedStyle(document.querySelector(sel))[prop];
        return {
          body: cs('body', 'backgroundColor'), band: cs('.game', 'backgroundColor'), back: cs('.memory-card:not(.is-up) .memory-card__back', 'backgroundColor'),
          text: cs('.game__rule', 'color'), petal: getComputedStyle(document.querySelector('.games-page')).getPropertyValue('--g-petal').trim(),
          imgFilter: cs('.memory-card__img', 'filter'), restartBg: cs('#memory-restart', 'backgroundColor'), restartColor: cs('#memory-restart', 'color'),
        };
      });
      ok('dark mode: page, game band and card backs are dark; text is light', lum(dark.body) < 0.15 && lum(dark.band) < 0.15 && lum(dark.back) < 0.3 && lum(dark.back) > lum(dark.band) && lum(dark.text) > 0.7, JSON.stringify(dark));
      ok('dark mode: its own flower colours (not the light palette) and photos dimmed like the gallery', dark.petal.toLowerCase() === '#c4849a' && /brightness\(0\.9\)/.test(dark.imgFilter), JSON.stringify({ p: dark.petal, f: dark.imgFilter }));
      ok('dark mode: no console errors or warnings', page.__errors.length === 0, JSON.stringify(page.__errors));
      await context.close();
    }

    // ---------- 10. 只用鍵盤玩完一局 ----------
    for (const width of [375, 1280]) {
      const { context, page } = await openGames(browser, { width });
      const cols = width < 560 ? 3 : 4;
      const focusIndex = () => page.evaluate(() => Array.from(document.querySelectorAll('.memory-card')).indexOf(document.activeElement));
      // Tab 從頁面開頭走到第一張牌
      const tabStops = [];
      // 2026-12-08：頁首多了導覽。窄畫面多一站（選單鈕，收起時八個項目不在 Tab 順序裡）；1100px 以上多八站（八個項目）
      for (let i = 0; i < 18; i++) {
        await page.keyboard.press('Tab');
        const where = await page.evaluate(() => { const el = document.activeElement; return el.classList.contains('memory-card') ? 'card' : (el.id || el.className || el.tagName); });
        tabStops.push(where);
        if (where === 'card') { break; }
      }
      ok(`keyboard: Tab reaches the first card after skip link, brand, language buttons, ${width < 1100 ? 'menu button' : 'the eight navigation items'} and restart @${width}`, tabStops[tabStops.length - 1] === 'card' && (await focusIndex()) === 0 && tabStops.length === (width < 1100 ? 7 : 14), JSON.stringify(tabStops));
      const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return { style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor, visible: document.activeElement.matches(':focus-visible') }; });
      ok(`keyboard: the focused card has a clear 3px focus ring @${width}`, ring.visible && ring.style === 'solid' && ring.width === '3px', JSON.stringify(ring));
      // 方向鍵
      const y0 = await page.evaluate(() => window.scrollY);
      const trail = [];
      for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowUp', 'ArrowLeft', 'End', 'ArrowRight', 'ArrowDown', 'Home']) { await page.keyboard.press(key); trail.push(await focusIndex()); }
      ok(`keyboard: arrow keys move between cards (${cols} per row), stop at the edges, Home/End jump to first/last @${width}`, JSON.stringify(trail) === JSON.stringify([1, 1 + cols, cols, 0, 0, 0, 11, 11, 11, 0]), JSON.stringify(trail));
      ok(`keyboard: arrow keys do not scroll the page @${width}`, (await page.evaluate(() => window.scrollY)) === y0);
      // Tab 也可以在牌之間移動
      await page.keyboard.press('Tab');
      const tabNext = await focusIndex();
      await page.keyboard.press('Shift+Tab');
      ok(`keyboard: Tab / Shift+Tab also move card by card @${width}`, tabNext === 1 && (await focusIndex()) === 0);
      // 翻牌：方向鍵移到那一張，Enter 與 Space 輪流用
      let presses = 0;
      const keyFlip = async (pg, i) => {
        let cur = await focusIndex();
        if (cur === -1) { throw new Error('focus left the board'); }
        while (cur !== i) { await pg.keyboard.press(cur < i ? 'ArrowRight' : 'ArrowLeft'); cur += cur < i ? 1 : -1; }
        await pg.keyboard.press(presses++ % 2 === 0 ? 'Enter' : 'Space');
        return (await cardsState(pg))[i].photo;
      };
      const ex = await explore(page, keyFlip);
      // 已配對的牌仍然可以用鍵盤走到、讀得到
      await finish(page, ex.order, keyFlip, 1);
      const cs = await cardsState(page);
      const mi = cs.findIndex((c) => c.matched);
      let cur = await focusIndex();
      while (cur !== mi) { await page.keyboard.press(cur < mi ? 'ArrowRight' : 'ArrowLeft'); cur += cur < mi ? 1 : -1; }
      const matchedFocus = await page.evaluate(() => ({ isCard: document.activeElement.classList.contains('is-matched'), label: document.activeElement.getAttribute('aria-label'), disabledAttr: document.activeElement.disabled }));
      ok(`keyboard: a matched card can still be focused and read ("…（そろいました）"), it is not a disabled button @${width}`, matchedFocus.isCard && matchedFocus.label === UI.memoryCardMatched.ja.replace('{n}', String(mi + 1)).replace('{caption}', CAPTIONS.ja[cs[mi].photo]) && matchedFocus.disabledAttr === false, JSON.stringify(matchedFocus));
      const turnsBefore = (await statusState(page)).turns;
      await page.keyboard.press('Enter');
      ok(`keyboard: Enter on a matched card does nothing @${width}`, (await statusState(page)).turns === turnsBefore);
      await finish(page, ex.order, keyFlip);
      await page.waitForTimeout(900);
      const st = await statusState(page);
      const focusId = await page.evaluate(() => document.activeElement.id);
      ok(`keyboard: a whole game can be finished with the keyboard only; focus lands on the restart button @${width}`, st.doneShown && st.blooms === 6 && focusId === 'memory-restart', JSON.stringify({ st, focusId }));
      await page.keyboard.press('Enter');
      const st2 = await statusState(page);
      const cs2 = await cardsState(page);
      ok(`keyboard: Enter on the restart button starts a new game and focus stays on it @${width}`, !st2.doneShown && st2.pairs === '0／6' && cs2.every((c) => !c.up) && (await page.evaluate(() => document.activeElement.id)) === 'memory-restart', JSON.stringify(st2));
      const hint = await page.evaluate(() => { const el = document.querySelector('.game__hint'); return { shown: el.getBoundingClientRect().height > 0, text: el.textContent }; });
      ok(`keyboard: how to move and flip is explained on the page @${width}`, hint.shown && hint.text === UI.memoryKeysHint.ja, JSON.stringify(hint));
      ok(`keyboard: no console errors or warnings @${width}`, page.__errors.length === 0, JSON.stringify(page.__errors));
      await context.close();
    }

    // ---------- 11. 觸控手機 ----------
    {
      const { context, page } = await openGames(browser, { width: 390, height: 844, hasTouch: true, isMobile: true });
      await page.locator('.memory-card').nth(0).tap();
      await page.locator('.memory-card').nth(0).tap();
      const cs = await cardsState(page);
      const info = await page.evaluate(() => ({ hint: document.querySelector('.game__hint').getBoundingClientRect().height, touchAction: getComputedStyle(document.querySelector('.memory-card')).touchAction, sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      ok('touch: tapping turns a card (double tap does not break it); the keyboard hint is hidden; no overflow', cs[0].up && cs.filter((c) => c.up).length === 1 && info.hint === 0 && info.touchAction === 'manipulation' && info.sw <= info.iw, JSON.stringify(info));
      await context.close();
    }

    // ---------- 12. 照片載入失敗：一行說明＋「重新載入」，只重新載入失敗的照片，遊戲不重置 ----------
    {
      const { context, page } = await newPage(browser, { width: 375 });
      const victim = PHOTO_IDS[2];
      const pattern = new RegExp(`photos/ayaka-${victim}`);
      await page.route(pattern, (route) => route.abort());
      await page.goto(gamesUrl, { waitUntil: 'load' });
      await page.waitForFunction(() => document.querySelectorAll('.memory-card').length === 12);
      await page.waitForFunction(() => !document.querySelector('#memory-error').hidden, null, { timeout: 5000 }).catch(() => {});
      const e0 = await page.evaluate(() => { const box = document.querySelector('#memory-error'); const btn = document.querySelector('#memory-retry'); return { shown: !box.hidden, text: box.querySelector('span').textContent, btnTag: btn.tagName, btnType: btn.type, btnText: btn.textContent, lines: Math.round(box.getBoundingClientRect().height / parseFloat(getComputedStyle(box).lineHeight)) }; });
      ok('image failure: one line of explanation and a "reload" text button appear', e0.shown && e0.text === UI.memoryImageError.ja && e0.btnTag === 'BUTTON' && e0.btnType === 'button' && e0.btnText === UI.memoryImageRetry.ja && e0.lines <= 2, JSON.stringify(e0));
      const l0 = await page.evaluate(() => new XMLSerializer().serializeToString(document.querySelector('.memory-board')));
      ok('image failure: the notice does not reveal which cards are affected while they are face down', !/is-failed|ayaka-\d\d/.test(l0));
      // 壞掉的照片也能玩：翻開時顯示說明文字
      const ex = await explore(page, clickFlip);
      const broken = ex.order.map((p, i) => (p === victim ? i : -1)).filter((i) => i !== -1);
      if (!(await cardsState(page))[broken[0]].matched) { await clickFlip(page, broken[0]); await clickFlip(page, broken[1]); }
      const fb = await page.evaluate((i) => { const btn = document.querySelectorAll('.memory-card')[i]; const f = btn.querySelector('.memory-card__fallback'); const img = btn.querySelector('img'); return { failed: btn.querySelector('.memory-card__face').classList.contains('is-failed'), text: f.textContent, shown: f.getBoundingClientRect().height > 0, imgShown: img ? img.getBoundingClientRect().height > 0 : false, matched: btn.classList.contains('is-matched') }; }, broken[0]);
      ok('image failure: the affected cards show their caption instead of a broken image and can still be matched', broken.length === 2 && fb.failed && fb.text === CAPTIONS.ja[victim] && fb.shown && !fb.imgShown && fb.matched, JSON.stringify(fb));
      await switchLang(page, 'zh');
      const fbZh = await page.evaluate((i) => document.querySelectorAll('.memory-card')[i].querySelector('.memory-card__fallback').textContent, broken[0]);
      ok('image failure: the caption on a failed card follows the language', fbZh === CAPTIONS.zh[victim], fbZh);
      await switchLang(page, 'ja');
      // 再翻開一張別的牌，記下狀態，然後重試
      const other = (await cardsState(page)).findIndex((c) => !c.matched);
      await clickFlip(page, other);
      await page.waitForTimeout(700);   // 剛翻回去的牌，照片要等翻轉動畫結束才從頁面拿掉
      const before = { cards: await cardsState(page), st: await statusState(page) };
      // 先在還是失敗的情況下重試一次：說明還在
      const mark0 = page.__requests.length;
      await page.click('#memory-retry');
      await page.waitForTimeout(600);
      const stillSt = await statusState(page);
      const retried0 = page.__requests.slice(mark0);
      ok('image failure: retrying while it still fails keeps the notice; only the failed photo is requested again', stillSt.errorShown && retried0.length >= 1 && retried0.every((u) => pattern.test(u)), JSON.stringify(retried0.map((u) => u.split('/').pop())));
      await page.unroute(pattern);
      const mark = page.__requests.length;
      await page.click('#memory-retry');
      await page.waitForFunction(() => document.querySelector('#memory-error').hidden, null, { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(400);
      const after = { cards: await cardsState(page), st: await statusState(page) };
      const retried = page.__requests.slice(mark);
      ok('retry: the notice disappears once the photo loads', !after.st.errorShown, JSON.stringify(after.st));
      ok('retry: only the failed photo is requested again', retried.length >= 1 && retried.every((u) => pattern.test(u)), JSON.stringify(retried.map((u) => u.split('/').pop())));
      ok('retry: the game is not reset (same cards up/matched, same counters, same positions)', after.cards.every((c, i) => c.up === before.cards[i].up && c.matched === before.cards[i].matched && c.photo === before.cards[i].photo) && after.st.pairs === before.st.pairs && after.st.turns === before.st.turns, JSON.stringify({ b: before.cards.map((c) => [c.up, c.matched, c.photo].join()), a: after.cards.map((c) => [c.up, c.matched, c.photo].join()), turns: [before.st.turns, after.st.turns] }));
      const healed = await page.evaluate((i) => { const btn = document.querySelectorAll('.memory-card')[i]; const img = btn.querySelector('img'); return { failed: btn.querySelector('.memory-card__face').classList.contains('is-failed'), loaded: !!img && img.complete && img.naturalWidth > 0, h: img ? Math.round(img.getBoundingClientRect().height) : 0, focus: Array.from(document.querySelectorAll('.memory-card')).indexOf(document.activeElement) }; }, broken[0]);
      ok('retry: the matched card that had failed now shows its photo; focus moves to the first card', !healed.failed && healed.loaded && healed.h > 0 && healed.focus === 0, JSON.stringify(healed));
      // 配完剩下的
      const partner = ex.order.findIndex((p, i) => p === ex.order[other] && i !== other);
      await clickFlip(page, partner);
      await finish(page, ex.order, clickFlip);
      const endSt = await statusState(page);
      const allLoaded = await page.evaluate(() => Array.from(document.querySelectorAll('.memory-card img')).every((img) => img.complete && img.naturalWidth > 0));
      ok('after retrying, the game completes with all 12 photos shown', endSt.doneShown && allLoaded, JSON.stringify(endSt));
      const errs = page.__errors.filter((e) => !/Failed to load resource|net::ERR_FAILED/.test(e));
      ok('image failure: no script errors (only the expected failed-resource messages)', errs.length === 0, JSON.stringify(errs));
      await context.close();
    }

    // ---------- 13. 停用 JavaScript、data.js 壞掉 ----------
    {
      const { context, page } = await newPage(browser, { width: 375, javaScriptEnabled: false });
      await page.goto(gamesUrl, { waitUntil: 'load' });
      const nojs = await page.evaluate(() => ({ notice: Array.from(document.querySelectorAll('.noscript')).filter((n) => n.getBoundingClientRect().height > 0).length, main: document.querySelector('.games').getBoundingClientRect().height, footer: document.querySelector('.site-footer').getBoundingClientRect().height }));
      ok('JavaScript disabled: the notice is shown and the empty game skeleton is hidden', nojs.notice === 2 && nojs.main === 0 && nojs.footer === 0, JSON.stringify(nojs));
      await context.close();
    }
    {
      const { context, page } = await newPage(browser, { width: 375 });
      await page.route(/\/data\.js$/, (route) => route.fulfill({ contentType: 'application/javascript', body: 'window.SITE_DATA = {' }));
      await page.goto(gamesUrl, { waitUntil: 'load' });
      await page.waitForTimeout(400);
      const broken = await page.evaluate(() => ({ main: document.querySelector('.games').getBoundingClientRect().height, fallback: !!document.querySelector('head link[href="nojs.css"]:not(noscript link)') }));
      const errs = page.__errors.filter((e) => !/SyntaxError|Unexpected end of input/.test(e));
      ok('data.js broken: the page falls back to nojs.css (no empty skeleton) and the game scripts stay quiet', broken.main === 0 && broken.fallback && errs.length === 0, JSON.stringify({ broken, errs }));
      await context.close();
    }

    // ---------- 14. 首頁的入口 ----------
    for (const width of [375, 1280]) {
      const { context, page } = await newPage(browser, { width });
      await page.goto(baseUrl, { waitUntil: 'load' });
      await page.waitForFunction(() => document.querySelectorAll('#gallery img').length >= 18, null, { timeout: 15000 });
      const entry = await page.evaluate(() => {
        const p = document.querySelector('.games-entry'); if (!p) return null;
        const a = p.querySelector('a'); const r = a.getBoundingClientRect(); const pr = p.getBoundingClientRect();
        const grid = document.querySelector('#gallery-grid'); const call = document.querySelector('#gallery-call');
        return {
          count: document.querySelectorAll('a[href="games.html"]').length, inLine: document.querySelectorAll('.games-entry a[href="games.html"]').length, inGallery: !!p.closest('#gallery'),
          afterGrid: !!(grid.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING), beforeCall: !!(p.compareDocumentPosition(call) & Node.DOCUMENT_POSITION_FOLLOWING),
          text: p.querySelector('.games-entry__text').textContent, cta: a.textContent, href: a.getAttribute('href'), linkH: Math.round(r.height), w: Math.round(pr.width), right: Math.round(pr.right), iw: window.innerWidth,
          isCard: getComputedStyle(p).borderTopWidth !== '0px' || getComputedStyle(p).boxShadow !== 'none' || getComputedStyle(p).backgroundColor !== 'rgba(0, 0, 0, 0)',
          nav: document.querySelectorAll('.site-nav__list a').length, sw: document.documentElement.scrollWidth,
        };
      });
      ok(`home: one entry line under the event photos (before the call photos) with text and link from data.js @${width}`, !!entry && entry.count === 2 /* 2026-12-08：導覽的「ゲーム」加上這一行 */ && entry.inLine === 1 && entry.inGallery && entry.afterGrid && entry.beforeCall && entry.text === UI.gamesEntryText.ja && entry.cta === UI.gamesEntryCta.ja && entry.href === 'games.html', JSON.stringify(entry));
      ok(`home: the entry is a plain line (not a card), tappable (>= 40px), within the page; navigation has 8 items @${width}`, !!entry && !entry.isCard && entry.linkH >= 40 && entry.right <= entry.iw && entry.sw <= entry.iw && entry.nav === 8, JSON.stringify(entry));
      const loaded = page.__requests.filter((u) => /games\.css|games\.js|game-memory/.test(u));
      ok(`home: does not load any game JS or CSS @${width}`, loaded.length === 0, JSON.stringify(loaded));
      await page.click('.lang-switch__btn[data-lang="zh"]');
      const zh = await page.evaluate(() => ({ text: document.querySelector('.games-entry__text').textContent, cta: document.querySelector('.games-entry a').textContent }));
      ok(`home: the entry switches language @${width}`, zh.text === UI.gamesEntryText.zh && zh.cta === UI.gamesEntryCta.zh, JSON.stringify(zh));
      await page.locator('.games-entry a').focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(/games\.html$/);
      await page.waitForFunction(() => document.querySelectorAll('.memory-card').length === 12);
      ok(`home: the entry opens games.html in the chosen language @${width}`, (await page.evaluate(() => document.documentElement.lang)) === 'zh-Hant' && (await page.evaluate(() => document.querySelector('h1').textContent)) === UI.gamesTitle.zh);
      await page.click('.games__back a');
      await page.waitForURL((u) => /\/(index\.html)?$/.test(u.pathname));
      ok(`games page: the back link returns to the home page @${width}`, true);
      ok(`home ↔ games: no console errors or warnings @${width}`, page.__errors.length === 0, JSON.stringify(page.__errors));
      await context.close();
    }

    // ---------- 15. 截圖：入口、開始、翻開一張、錯配、配對成功、全部完成 ----------
    const combos = [];
    for (const width of [375, 1280]) { combos.push({ width, lang: 'ja', scheme: 'light', full: true }, { width, lang: 'zh', scheme: 'dark', full: true }, { width, lang: 'ja', scheme: 'dark', full: false }, { width, lang: 'zh', scheme: 'light', full: false }); }
    for (const combo of combos) {
      const tag = `${combo.lang}-${combo.scheme}-${combo.width}`;
      // 首頁的入口
      if (combo.full) {
        const { context, page } = await newPage(browser, { width: combo.width, colorScheme: combo.scheme });
        await page.goto(baseUrl, { waitUntil: 'load' });
        await page.waitForFunction(() => document.querySelectorAll('#gallery img').length >= 18, null, { timeout: 15000 });
        if (combo.lang === 'zh') { await page.click('.lang-switch__btn[data-lang="zh"]'); }
        await page.evaluate(async () => {
          const p = document.querySelector('.games-entry');
          const y = p.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.62;
          for (let s = 0; s <= y; s += 300) { window.scrollTo({ top: s, behavior: 'instant' }); await new Promise((r) => setTimeout(r, 80)); }
          window.scrollTo({ top: y, behavior: 'instant' });
          const pending = Array.from(document.images).filter((i) => { const r = i.getBoundingClientRect(); return r.bottom > 0 && r.top < window.innerHeight && !i.complete; });
          await Promise.race([Promise.all(pending.map((i) => new Promise((r) => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); }))), new Promise((r) => setTimeout(r, 5000))]);
        });
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(outDir, `home-entry-${tag}.png`) });
        report.screenshots.push(`home-entry-${tag}.png`);
        await context.close();
      }
      const { context, page } = await openGames(browser, { width: combo.width, colorScheme: combo.scheme, lang: combo.lang, bypassCSP: true });
      await page.waitForTimeout(300);
      await shot(page, `start-${tag}`);
      await runAxe(page, `start ${tag}`);
      if (combo.full) {
        // 翻開一張
        const p0 = await clickFlip(page, 0);
        await page.waitForTimeout(600);
        await shot(page, `one-${tag}`);
        // 錯配（兩張不同）：在停留的時間內拍
        let i = 1; let p = await clickFlip(page, i);
        const order = [p0, p];
        if (p === p0) { order[2] = await clickFlip(page, 2); order[3] = await clickFlip(page, 3); i = 3; if (order[2] === order[3]) { order[4] = await clickFlip(page, 4); order[5] = await clickFlip(page, 5); i = 5; } }
        await page.waitForTimeout(520);
        const file = path.join(outDir, `miss-${tag}.png`);
        await page.screenshot({ path: file, fullPage: true });
        const stillUp = (await cardsState(page)).filter((c) => c.up && !c.matched).length;
        ok(`screenshot miss-${tag}: taken while the two different cards are face up`, stillUp === 2, String(stillUp));
        report.screenshots.push(`miss-${tag}.png`);
        await runAxe(page, `two cards up ${tag}`);
        await waitBack(page);
        for (let k = i + 1; k < 12; k += 2) { order[k] = await clickFlip(page, k); order[k + 1] = await clickFlip(page, k + 1); if (order[k] !== order[k + 1]) { await waitBack(page); } }
        // 配對成功：配成一組之後再翻開一張
        const already = (await cardsState(page)).filter((c) => c.matched).length / 2;
        if (already === 0) { await finish(page, order, clickFlip, 1); }
        await page.waitForTimeout(900);
        await shot(page, `match-${tag}`);
        await runAxe(page, `one pair matched ${tag}`);
        await finish(page, order, clickFlip);
        await page.waitForTimeout(1500);
        await shot(page, `done-${tag}`);
        await runAxe(page, `done ${tag}`);
      } else {
        const ex = await explore(page, clickFlip);
        await finish(page, ex.order, clickFlip);
        await page.waitForTimeout(1500);
        await shot(page, `done-${tag}`);
      }
      await context.close();
    }
    // 照片載入失敗的樣子
    {
      const { context, page } = await newPage(browser, { width: 375, bypassCSP: true });
      await page.route(/photos\/ayaka-0[58]/, (route) => route.abort());
      await page.goto(gamesUrl, { waitUntil: 'load' });
      await page.waitForFunction(() => !document.querySelector('#memory-error').hidden, null, { timeout: 5000 }).catch(() => {});
      const ex = await explore(page, clickFlip);
      const i = ex.order.findIndex((p) => p === '05' || p === '08');
      const cur = await cardsState(page);
      if (!cur[i].matched) { await clickFlip(page, i); }
      await page.waitForTimeout(600);
      await shot(page, 'image-error-ja-light-375');
      await runAxe(page, 'image error ja-light-375');
      await context.close();
    }
    /* ---------- 導覽與選單（2026-12-08）：檢查都在 scripts/qa-nav.js ---------- */
    try {
      await require('./qa-nav.js').games({ browser, baseUrl, outDir, ok, report, axeSource });
    } catch (e) {
      report.fail.push('nav checks crashed: ' + (e.stack || e.message));
    }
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
