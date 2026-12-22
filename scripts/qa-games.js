// 小遊戲頁（games.html）的品質檢查（headless Chromium + Playwright），寫法和 scripts/qa.js 相同。
// 先在另一個終端機執行 python3 -m http.server 8000 --bind 127.0.0.1，接著：
//   node scripts/qa-games.js http://127.0.0.1:8000/ qa-output/games
// 無法下載 Playwright 內建的瀏覽器時：QA_CHROME_PATH=/path/to/chrome node scripts/qa-games.js …
// 截圖與 report.json 會放在指定的資料夾。
//
// 測試怎麼知道哪兩張牌是一對：和玩家一樣，把牌翻開之後才看它是哪張照片（讀翻開的牌上那張 <img> 的檔名）。
// 正式的程式沒有為測試留任何後門：背面朝上的牌在畫面與 DOM 裡都沒有照片的線索（這支腳本也會檢查這一點）。
//
// 每一局的牌都是隨機洗的，所以這裡的檢查都不假設「哪兩張是不是一對」：
// 需要錯配時用 makeMismatch() 一組一組翻到出現為止；連點的檢查只看不變量（未配對而翻開的牌不超過 2 張、
// 回合數＝實際翻開第二張的次數、畫面上的數字和牌的狀態一致）。組數也不寫死：PAIRS＝data.js 的照片張數。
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
const PAIRS = PHOTO_IDS.length;          // 組數＝照片張數（預設 6；改 data.js 就會跟著變）
const CARDS = PAIRS * 2;
const of = (n) => `${n}／${PAIRS}`;      // 畫面上的「已配對 n／總組數」
const colsFor = (width) => (width < 600 ? 3 : width < 1000 ? 4 : 6);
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
  await made.page.waitForFunction((n) => document.querySelectorAll('.memory-card').length === n, CARDS, { timeout: 10000 });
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
    const vis = (el) => !!el && !el.closest('[hidden]') && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== 'hidden';
    const text = (sel) => { const el = document.querySelector(sel); return el ? el.textContent.trim() : null; };
    return {
      pairs: text('#memory-pairs'), turns: text('#memory-turns'), live: text('#memory-live'),
      pairsShown: vis(document.querySelector('#memory-pairs')), doneShown: vis(document.querySelector('#memory-done')),
      doneText: text('.memory-done__text'), doneTurns: text('#memory-done-turns'), restart: text('#memory-restart'),
      restartShown: vis(document.querySelector('#memory-restart')), restartPrimary: document.querySelector('#memory-restart').classList.contains('is-primary'),
      footH: Math.round(document.querySelector('#memory-foot').getBoundingClientRect().height),
      focus: document.activeElement ? (document.activeElement.id || (document.activeElement.classList.contains('memory-card') ? 'card' + Array.from(document.querySelectorAll('.memory-card')).indexOf(document.activeElement) : document.activeElement.tagName)) : null,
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
/** 翻出一組「不同的兩張」：把還蓋著的牌兩張兩張翻，直到出現錯配；回傳 { a, b }（這時兩張都還翻開著）。
    呼叫時不可以有翻開到一半的牌。整副牌剛好都是相鄰成對（機率極低）時會玩完，就重新開始再找。 */
async function makeMismatch(page) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const cs = await cardsState(page);
    const down = cs.map((c, i) => (!c.up && !c.matched ? i : -1)).filter((i) => i !== -1);
    for (let k = 0; k + 1 < down.length; k += 2) {
      const pa = await clickFlip(page, down[k]);
      const pb = await clickFlip(page, down[k + 1]);
      if (pa !== pb) { return { a: down[k], b: down[k + 1] }; }
    }
    await page.waitForTimeout(900);
    await page.click('#memory-restart');
  }
  throw new Error('makeMismatch: no mismatch found');
}
/** 數「實際翻開了幾張」：看牌的 class 從沒有 is-up 變成有 is-up 的次數（程式接受了那一次翻牌才會發生）。
    回合數應該等於這個次數除以 2 取整數（每翻開第二張算一回合）。 */
function watchFlips(page) {
  return page.evaluate(() => {
    const board = document.querySelector('.memory-board');
    window.__flipCount = 0;
    const has = (v) => /(^|\s)is-up(\s|$)/.test(v || '');
    // 每張牌：這一批紀錄的 oldValue 依序排好，最後接上現在的 class，數「沒有 is-up → 有 is-up」的次數
    const eat = (records) => {
      const byCard = new Map();
      for (const r of records) {
        if (r.type !== 'attributes' || !r.target.classList || !r.target.classList.contains('memory-card')) { continue; }
        if (!byCard.has(r.target)) { byCard.set(r.target, []); }
        byCard.get(r.target).push(has(r.oldValue));
      }
      byCard.forEach((olds, card) => {
        const seq = olds.concat([card.classList.contains('is-up')]);
        for (let i = 1; i < seq.length; i++) { if (!seq[i - 1] && seq[i]) { window.__flipCount++; } }
      });
    };
    const mo = new MutationObserver(eat);
    mo.observe(board, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
    window.__readFlips = () => { eat(mo.takeRecords()); return window.__flipCount; };
  });
}
/** 每個大段落各自攔下例外：一段出錯（例如等某個狀態逾時）只記一條失敗，後面的段落照常執行，
    不會整支只剩一行「runner crashed」。出錯那一段開著的分頁留到最後由 browser.close() 一起關掉 */
async function section(title, fn) {
  try { await fn(); } catch (e) { report.fail.push(`section crashed — ${title}: ${(e && (e.stack || e.message)) || e}`); }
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
    await section('1. 各種寬度、兩種語言：版面', async () => {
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
          const restart = document.querySelector('#memory-restart');
          // 2026-12-08：頁首加了導覽。1100px 以上最右邊是語言鈕；比它窄的時候最右邊是選單鈕（語言鈕在它左邊）
          const menuBtn = document.getElementById('site-menu-toggle').getBoundingClientRect();
          const langBtn = menuBtn.width > 0 ? menuBtn : document.querySelector('.lang-switch').getBoundingClientRect();
          const top = (sel) => { const el = document.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : null; };
          const rowTops = Array.from(new Set(rects.map((r) => Math.round(r.top)))).sort((a, b) => a - b);
          const game = document.querySelector('.game');
          const hint = document.querySelector('.game__hint');
          return {
            sw: document.documentElement.scrollWidth, iw: window.innerWidth, bodyOverflowX: getComputedStyle(document.body).overflowX,
            n: cards.length, allButtons: cards.every((c) => c.tagName === 'BUTTON' && c.type === 'button'), cols, rows,
            minW: Math.min(...rects.map((r) => r.width)), minH: Math.min(...rects.map((r) => r.height)),
            ratio: rects.map((r) => r.width / r.height),
            boardH: Math.round(board.height), statusToBoardBottom: Math.round(board.bottom - status.top), vh: window.innerHeight,
            statusToSecondRowBottom: Math.round((rowTops[Math.min(1, rowTops.length - 1)] + rects[0].height) - status.top),
            statusH: Math.round(status.height), statusRows: new Set(Array.from(document.querySelectorAll('.memory-status > *')).filter((el) => el.getBoundingClientRect().height > 0).map((el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2))).size,
            statusCenters: Array.from(document.querySelectorAll('.memory-status > *')).filter((el) => el.getBoundingClientRect().height > 0).map((el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)),
            boardTop: Math.round(board.top + window.scrollY), boardRight: Math.round(board.right),
            order: [top('h1'), top('.game h2'), top('.game__rule'), top('.memory-status'), top('.memory-board')],
            lead: document.querySelectorAll('.games__lead, [data-ui="gamesLead"]').length,
            gameBg: getComputedStyle(game).backgroundColor, gameBorder: getComputedStyle(game).borderTopWidth, gameShadow: getComputedStyle(game).boxShadow,
            boardBg: getComputedStyle(document.querySelector('.memory-board')).backgroundColor, boardBorder: getComputedStyle(document.querySelector('.memory-board')).borderTopWidth,
            mainCols: getComputedStyle(game).display,
            restartHidden: restart.hidden && restart.getBoundingClientRect().height === 0, footH: Math.round(document.querySelector('#memory-foot').getBoundingClientRect().height),
            boardToBack: Math.round(document.querySelector('.games__back').getBoundingClientRect().top - board.bottom),
            hintShown: hint.getBoundingClientRect().height > 2, finePointer: window.matchMedia('(hover: hover) and (pointer: fine)').matches,
            langRight: Math.round(langBtn.right),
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
        ok(`${CARDS} cards, every card is a <button type="button"> @${width} (${lang})`, m.n === CARDS && m.allButtons, JSON.stringify({ n: m.n, b: m.allButtons }));
        const wantCols = colsFor(width); const wantRows = Math.ceil(CARDS / wantCols);
        ok(`grid is ${wantCols} columns × ${wantRows} rows @${width} (${lang})`, m.cols === wantCols && m.rows === wantRows, `${m.cols}×${m.rows}`);
        ok(`page reads top to bottom: page title → game title → rule → status → cards; no lead paragraph @${width} (${lang})`, m.order.every((y, i) => y !== null && (i === 0 || y > m.order[i - 1])) && m.lead === 0, JSON.stringify({ order: m.order, lead: m.lead }));
        ok(`cards sit directly on the page background: no band, card, frame or shadow around the game; not a two-column layout @${width} (${lang})`, m.gameBg === 'rgba(0, 0, 0, 0)' && m.boardBg === 'rgba(0, 0, 0, 0)' && m.gameBorder === '0px' && m.boardBorder === '0px' && m.gameShadow === 'none' && m.mainCols === 'block', JSON.stringify({ g: m.gameBg, b: m.boardBg, d: m.mainCols }));
        if (PAIRS <= 6) { ok(`status (blooms, pairs, turns) is a single row @${width} (${lang})`, m.statusRows === 1 && m.statusH <= 34, JSON.stringify({ rows: m.statusCenters, h: m.statusH })); }
        ok(`before the first flip there is no restart button and no space kept for it @${width} (${lang})`, m.restartHidden && m.footH === 0 && m.boardToBack <= 40, JSON.stringify({ hidden: m.restartHidden, footH: m.footH, gap: m.boardToBack }));
        ok(`keyboard hint is visible only with mouse + keyboard (hover and fine pointer) @${width} (${lang})`, m.hintShown === m.finePointer, JSON.stringify({ shown: m.hintShown, fine: m.finePointer }));
        if (width === 375) { ok(`the board starts within 380px of the top @375×812 even with the keyboard hint showing (${lang})`, m.boardTop <= 380, String(m.boardTop)); report.info[`boardTop 375 ${lang} (hint ${m.hintShown ? 'shown' : 'hidden'})`] = m.boardTop; }
        report.info[`layout ${width} ${lang}`] = { cols: m.cols, rows: m.rows, card: `${Math.round(m.minW)}×${Math.round(m.minH)}`, boardTop: m.boardTop };
        ok(`cards are large enough to see and tap (>= 88×110) @${width} (${lang})`, m.minW >= 88 && m.minH >= 110, `${Math.round(m.minW)}×${Math.round(m.minH)}`);
        ok(`cards are 4:5 like the photos @${width} (${lang})`, m.ratio.every((r) => Math.abs(r - 0.8) < 0.01), JSON.stringify(m.ratio.slice(0, 2)));
        if (PAIRS <= 6) { ok(`status row and the whole board fit in one screen @${width} (${lang})`, m.statusToBoardBottom <= m.vh, JSON.stringify({ need: m.statusToBoardBottom, vh: m.vh })); }
        ok(`cards are not so large that two rows no longer fit on one screen @${width} (${lang})`, m.statusToSecondRowBottom <= m.vh, JSON.stringify({ need: m.statusToSecondRowBottom, vh: m.vh }));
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
    });

    // ---------- 1b. 手機橫向（視窗很矮）：六欄兩排，整副牌放得進一個畫面 ----------
    await section('1b. 手機橫向（視窗很矮）：六欄兩排，整副牌放得進一個畫面', async () => {
    if (PAIRS <= 6) {
      for (const [width, height] of [[844, 390], [667, 375], [932, 430]]) {
        const { context, page } = await openGames(browser, { width, height });
        const m = await page.evaluate(() => {
          const rects = Array.from(document.querySelectorAll('.memory-card')).map((c) => c.getBoundingClientRect());
          const board = document.querySelector('.memory-board').getBoundingClientRect();
          return {
            sw: document.documentElement.scrollWidth, iw: window.innerWidth, vh: window.innerHeight,
            cols: new Set(rects.map((r) => Math.round(r.left))).size, rows: new Set(rects.map((r) => Math.round(r.top))).size,
            boardH: Math.round(board.height), minW: Math.round(Math.min(...rects.map((r) => r.width))), minH: Math.round(Math.min(...rects.map((r) => r.height))),
            ratio: rects.map((r) => r.width / r.height),
          };
        });
        ok(`landscape phone ${width}×${height}: no horizontal overflow`, m.sw <= m.iw, JSON.stringify({ sw: m.sw, iw: m.iw }));
        ok(`landscape phone ${width}×${height}: 6 columns × ${Math.ceil(CARDS / 6)} rows`, m.cols === 6 && m.rows === Math.ceil(CARDS / 6), `${m.cols}×${m.rows}`);
        ok(`landscape phone ${width}×${height}: the whole board fits in one screen`, m.boardH <= m.vh, JSON.stringify({ boardH: m.boardH, vh: m.vh }));
        ok(`landscape phone ${width}×${height}: cards stay large enough to tap (>= 88×110) and keep the 4:5 shape`, m.minW >= 88 && m.minH >= 110 && m.ratio.every((r) => Math.abs(r - 0.8) < 0.01), `${m.minW}×${m.minH}`);
        // 方向鍵依實際的欄數移動
        await page.focus('.memory-board__cell:nth-child(1) .memory-card');
        await page.keyboard.press('ArrowDown');
        const down = await page.evaluate(() => Array.from(document.querySelectorAll('.memory-card')).indexOf(document.activeElement));
        ok(`landscape phone ${width}×${height}: ArrowDown moves one row (6 cards) down`, down === 6, String(down));
        if (width === 844) { await page.evaluate(() => document.querySelector('.memory-status').scrollIntoView({ block: 'start' })); await shot(page, 'landscape-844x390'); }
        report.info[`landscape ${width}×${height}`] = { card: `${m.minW}×${m.minH}`, boardH: m.boardH };
        await context.close();
      }
    }
    });

    // ---------- 2. 安全設定、網路請求、沒有答案的線索 ----------
    await section('2. 安全設定、網路請求、沒有答案的線索', async () => {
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
      // 照片的請求順序＝照片清單的順序（和洗牌無關）：看網路請求的人不會因此知道牌的排列
      {
        const firstSeen = [];
        page.__requests.forEach((u) => { const hit = /photos\/ayaka-(\d\d)[-.]/.exec(u); if (hit && firstSeen.indexOf(hit[1]) === -1) { firstSeen.push(hit[1]); } });
        ok('photo requests are issued in the order of the photo list, not in the order of the cards', JSON.stringify(firstSeen) === JSON.stringify(PHOTO_IDS), JSON.stringify({ requested: firstSeen, list: PHOTO_IDS }));
      }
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
      ok(`exactly the ${PAIRS} configured photos are requested`, JSON.stringify(requestedPhotos) === JSON.stringify(PHOTO_IDS.slice().sort()), JSON.stringify(requestedPhotos));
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
          photoInHtml: /ayaka-\d\d/.test(html),
          down: down.length,
          bg: new Set(down.map((b) => getComputedStyle(b.querySelector('.memory-card__back')).backgroundColor)).size,
        };
      }, Object.values(CAPTIONS.ja).concat(Object.values(CAPTIONS.zh)));
      const l0 = await leak();
      ok('face-down cards carry no photo, caption, data-* or id in the DOM at the start', l0.down === CARDS && l0.imgsInDown === 0 && l0.dataAttrs === 0 && l0.downLabelsWithCaption === 0 && l0.downText === 0 && !l0.photoInHtml, JSON.stringify(l0));
      ok('all face-down cards have identical markup (apart from "card N") and the same back colour', l0.distinctDownMarkup === 1 && l0.bg === 1, JSON.stringify(l0));
      const tilts = await page.evaluate(() => Array.from(document.querySelectorAll('.memory-card')).map((b) => getComputedStyle(b).getPropertyValue('--g-tilt').trim()));
      const first = await clickFlip(page, 0);
      const s1 = await cardsState(page);
      ok('after flipping one card, only that card has a photo in the DOM', s1[0].imgs === 1 && s1.filter((c) => c.imgs > 0).length === 1 && PHOTO_IDS.includes(first), JSON.stringify(s1.map((c) => c.imgs)));
      // 再翻一張：不論是不是一對，等翻開而未配對的牌都翻回去（剛好是一對時就再翻出一組錯配）
      const second = await clickFlip(page, 1);
      if (second === first) { await makeMismatch(page); }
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
    });

    // ---------- 3. 完整玩完一局（滑鼠）、播報、完成畫面、照片不被裁切 ----------
    await section('3. 完整玩完一局（滑鼠）、播報、完成畫面、照片不被裁切', async () => {
    for (const width of [375, 1280]) {
      const { context, page } = await openGames(browser, { width });
      const s0 = await statusState(page);
      ok(`start: ${of(0)} pairs, 0 turns, ${PAIRS} empty blooms, no completion message, no restart button, live region empty @${width}`, s0.pairs === of(0) && s0.turns === '0' && s0.blooms === 0 && s0.bloomsTotal === PAIRS && !s0.doneShown && !s0.restartShown && s0.live === '' && !s0.errorShown, JSON.stringify(s0));
      const liveAttrs = await page.evaluate(() => { const el = document.querySelector('#memory-live'); const st = document.querySelector('#memory-status'); return { live: el.getAttribute('aria-live'), role: el.getAttribute('role'), statusLive: st.getAttribute('aria-live'), nested: !!st.querySelector('[aria-live]'), liveCount: document.querySelectorAll('main [aria-live]').length }; });
      ok(`one polite live region; the visible status is not announced twice @${width}`, liveAttrs.live === 'polite' && liveAttrs.role === 'status' && !liveAttrs.statusLive && !liveAttrs.nested && liveAttrs.liveCount === 1, JSON.stringify(liveAttrs));

      // 第一張
      const p0 = await clickFlip(page, 0);
      let st = await statusState(page);
      let cs = await cardsState(page);
      ok(`first card: face up, labelled with its photo, announced by caption only; no turn counted yet @${width}`, cs[0].up && !cs[0].matched && cs[0].label === UI.memoryCardUp.ja.replace('{n}', '1').replace('{caption}', CAPTIONS.ja[p0]) && st.live === CAPTIONS.ja[p0] && st.turns === '0', JSON.stringify({ c: cs[0], st }));
      const boardTopNow = await page.evaluate(() => Math.round(document.querySelector('.memory-board').getBoundingClientRect().top + window.scrollY));
      const restartBox = await page.evaluate(() => { const r = document.querySelector('#memory-restart').getBoundingClientRect(); const b = document.querySelector('.memory-board').getBoundingClientRect(); return { h: Math.round(r.height), below: r.top >= b.bottom, right: Math.round(r.right), iw: window.innerWidth }; });
      const boardTop0 = report.info[`layout ${width} ja`].boardTop;
      ok(`after the first flip the restart button appears below the cards (>= 40px tall, quiet style) and the cards do not move @${width}`, st.restartShown && !st.restartPrimary && st.restart === UI.memoryRestart.ja && restartBox.h >= 40 && restartBox.below && restartBox.right <= restartBox.iw && boardTopNow === boardTop0, JSON.stringify({ st: st.restartShown, restartBox, boardTopNow, boardTop0 }));
      // 把其餘的翻完（從第二張繼續）
      const order = [p0];
      order[1] = await clickFlip(page, 1);
      st = await statusState(page);
      if (order[0] === order[1]) {
        ok(`second card (same photo): announced as a match @${width}`, st.live === UI.memorySayMatch.ja.replace('{caption}', CAPTIONS.ja[order[1]]).replace('{matched}', '1').replace('{total}', String(PAIRS)) && st.pairs === of(1) && st.turns === '1', JSON.stringify(st));
        // （兩種情況的檢查數目相同，總數才不會隨洗牌結果變動）
        await page.waitForTimeout(MISMATCH_MS + 300);
        const kept = await cardsState(page); const st2 = await statusState(page);
        ok(`a matched pair stays face up after the mismatch delay and is not announced again @${width}`, kept[0].up && kept[0].matched && kept[1].up && kept[1].matched && st2.live === st.live, st2.live);
      } else {
        ok(`second card (different photo): announced as a miss, one turn counted, no pair @${width}`, st.live === UI.memorySayMiss.ja.replace('{caption}', CAPTIONS.ja[order[1]]) && st.pairs === of(0) && st.turns === '1', JSON.stringify(st));
        await waitBack(page);
        const st2 = await statusState(page);
        ok(`flipping back is not announced again @${width}`, st2.live === st.live, st2.live);
      }
      let natural = order[0] === order[1] ? 1 : 0;
      for (let i = 2; i < CARDS; i += 2) {
        order[i] = await clickFlip(page, i);
        order[i + 1] = await clickFlip(page, i + 1);
        if (order[i] === order[i + 1]) { natural++; } else { await waitBack(page); }
      }
      const counts = {};
      order.forEach((p) => { counts[p] = (counts[p] || 0) + 1; });
      ok(`the deck has each of the ${PAIRS} configured photos exactly twice @${width}`, Object.keys(counts).sort().join() === PHOTO_IDS.slice().sort().join() && Object.values(counts).every((n) => n === 2), JSON.stringify(order));
      st = await statusState(page);
      ok(`after turning over all ${CARDS} once: ${PAIRS} turns, as many pairs and blooms as happened to match @${width}`, st.turns === String(PAIRS) && st.pairs === of(natural) && st.blooms === natural, JSON.stringify({ st, natural }));

      // 配到剩最後一組之前，看一次「配對成功」的畫面
      const before = natural;
      const used = await finish(page, order, clickFlip, 1);
      st = await statusState(page);
      cs = await cardsState(page);
      {
        // 這時已配對 before + used 組（自然配到的＋剛才照記下的位置配的那一組）；全部剛好都自然配完時 used 是 0
        const pairsNow = before + used;
        const matchedNow = cs.filter((c) => c.matched);
        ok(`matched cards stay face up, marked matched (label + aria-disabled); one bloom per pair @${width}`, matchedNow.length === pairsNow * 2 && matchedNow.every((c) => c.up && c.disabled === 'true' && c.label.endsWith('（そろいました）') && c.imgs === 1) && st.blooms === pairsNow && st.pairs === of(pairsNow), JSON.stringify({ st, n: matchedNow.length, pairsNow }));
        if (pairsNow < PAIRS) {
          await page.waitForTimeout(800);   // 小花在牌翻好之後才出現
          const mark = await page.evaluate(() => Array.from(document.querySelectorAll('.memory-card')).map((btn) => {
            const badge = btn.querySelector('.memory-card__badge'); const b = btn.getBoundingClientRect(); const s = getComputedStyle(btn);
            const after = getComputedStyle(btn, '::after'); const before = getComputedStyle(btn, '::before');
            const r = badge ? badge.getBoundingClientRect() : null;
            return {
              matched: btn.classList.contains('is-matched'), badges: btn.querySelectorAll('.memory-card__badge').length,
              opacity: badge ? getComputedStyle(badge).opacity : null, fill: badge ? getComputedStyle(badge).getPropertyValue('--bloom-fill').trim() : null,
              inCorner: r ? (r.left >= b.left + b.width / 2 && r.top >= b.top + b.height / 2 && r.right <= b.right && r.bottom <= b.bottom) : null,
              size: r ? Math.round(r.width) : 0,
              frame: s.boxShadow !== 'none' || s.borderTopWidth !== '0px' || (after.content !== 'none' && after.content !== 'normal') || (before.content !== 'none' && before.content !== 'normal'),
            };
          }));
          const mm = mark.filter((c) => c.matched); const um = mark.filter((c) => !c.matched);
          ok(`while playing: each matched card has one small bloom in its bottom-right corner in the pair's colour, and no frame (no box-shadow, border or pseudo-element); unmatched cards have none @${width}`, mm.length === pairsNow * 2 && mm.every((c) => c.badges === 1 && c.opacity === '1' && c.inCorner && c.size >= 20 && c.size <= 32 && /^#/.test(c.fill) && !c.frame) && um.every((c) => c.badges === 0 && !c.frame), JSON.stringify(mark.filter((c) => c.matched).slice(0, 2)));
        } else {
          // 極少數的洗牌結果會讓每一組都一次配中，這時沒有「進行中」的狀態可以量：記成警告（不算通過），完成後的檢查照常執行
          report.warn.push(`while playing: matched-card bloom check skipped — every pair happened to match on the first pass @${width}`);
        }
      }
      const more = await finish(page, order, clickFlip);
      const expectedTurns = PAIRS + used + more;
      await page.waitForTimeout(900);
      st = await statusState(page);
      cs = await cardsState(page);
      ok(`finished: completion message, turn count and restart button (now the primary button) match data.js exactly; all ${PAIRS} blooms open @${width}`, st.doneShown && st.doneText === UI.memoryDone.ja && st.doneTurns === UI.memoryDoneTurns.ja.replace('{turns}', String(expectedTurns)) && st.restart === UI.memoryRestart.ja && st.restartShown && st.restartPrimary && !st.pairsShown && st.blooms === PAIRS, JSON.stringify(st));
      ok(`finished: turns counted correctly (${expectedTurns}) @${width}`, st.turns === String(expectedTurns), st.turns);
      ok(`finished: the live region announces completion once, with the turn count @${width}`, st.live.includes(UI.memoryDone.ja) && st.live.includes(String(expectedTurns)), st.live);
      ok(`finished: all ${CARDS} cards stay face up and say which photo they are and that they are matched @${width}`, cs.every((c, i) => c.up && c.matched && c.photo === order[i] && c.label === UI.memoryCardMatched.ja.replace('{n}', String(i + 1)).replace('{caption}', CAPTIONS.ja[order[i]])), JSON.stringify(cs.map((c) => c.label)));
      const focusAfter = await page.evaluate(() => { const d = document.querySelector('#memory-done').getBoundingClientRect(); const r = document.querySelector('#memory-restart').getBoundingClientRect(); const b = document.querySelector('.memory-board').getBoundingClientRect(); return { id: document.activeElement && document.activeElement.id, describedby: document.activeElement && document.activeElement.getAttribute('aria-describedby'), doneTop: Math.round(d.top), restartBottom: Math.round(r.bottom), vh: window.innerHeight, below: d.top >= b.bottom, boardTop: Math.round(b.top + window.scrollY) }; });
      ok(`finished: focus moves to the restart button (described by the completion message); message and button are below the cards and on screen; the cards did not move @${width}`, focusAfter.id === 'memory-restart' && focusAfter.describedby === 'memory-done' && focusAfter.below && focusAfter.doneTop >= 0 && focusAfter.restartBottom <= focusAfter.vh && focusAfter.boardTop === boardTop0, JSON.stringify(focusAfter));
      // 完成後牌上只剩照片：小花淡出，沒有任何外框
      await page.waitForTimeout(1000);
      const album = await page.evaluate(() => Array.from(document.querySelectorAll('.memory-card')).map((btn) => {
        const badge = btn.querySelector('.memory-card__badge'); const s = getComputedStyle(btn); const after = getComputedStyle(btn, '::after'); const before = getComputedStyle(btn, '::before');
        const inner = getComputedStyle(btn.querySelector('.memory-card__inner')); const face = getComputedStyle(btn.querySelector('.memory-card__face'));
        return { badgeOpacity: badge ? getComputedStyle(badge).opacity : '0', shadow: s.boxShadow, border: s.borderTopWidth, after: after.content, before: before.content, innerShadow: inner.boxShadow, faceShadow: face.boxShadow, faceBorder: face.borderTopWidth, focused: btn === document.activeElement };
      }));
      const plain = (c) => c.badgeOpacity === '0' && c.shadow === 'none' && c.border === '0px' && (c.after === 'none' || c.after === 'normal') && (c.before === 'none' || c.before === 'normal') && c.innerShadow === 'none' && c.faceShadow === 'none' && c.faceBorder === '0px';
      ok(`finished: the cards show only the photos — every little bloom has faded out and no card has a frame (box-shadow, border, pseudo-element) @${width}`, album.length === CARDS && album.every(plain), JSON.stringify(album.filter((c) => !plain(c)).slice(0, 2)));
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
    });

    // ---------- 4. 錯配：停留約一秒後翻回；等待期間點第三張沒有反應 ----------
    await section('4. 錯配：停留約一秒後翻回；等待期間點第三張沒有反應', async () => {
    {
      const { context, page } = await openGames(browser, { width: 375 });
      const { a, b } = await makeMismatch(page);
      const t0 = Date.now();
      const third = (await cardsState(page)).findIndex((c, i) => !c.up && !c.matched && i !== a && i !== b);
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
    });

    // ---------- 5. 快速連點、重複點同一張 ----------
    await section('5. 快速連點、重複點同一張', async () => {
    {
      const { context, page } = await openGames(browser, { width: 375 });
      await watchFlips(page);
      const flips = () => page.evaluate(() => window.__readFlips());
      // 狀態自洽：未配對而翻開的牌不超過 2 張；已配對的張數是偶數；畫面上的組數、花的數目和已配對的牌一致；
      // 回合數＝實際翻開第二張的次數（翻開的總次數除以 2 取整數）
      const selfConsistent = (list, st, flipCount) => {
        const up = list.filter((c) => c.up && !c.matched).length; const matched = list.filter((c) => c.matched).length;
        return up <= 2 && matched % 2 === 0 && st.pairs === of(matched / 2) && st.blooms === matched / 2 && Number(st.turns) === Math.floor(flipCount / 2) && list.filter((c) => c.matched).every((c) => c.up);
      };
      await page.locator('.memory-card').nth(4).dblclick();
      let cs = await cardsState(page); let st = await statusState(page);
      ok('double-click on one card: it is just the first card (not matched with itself, no turn)', cs[4].up && !cs[4].matched && cs.filter((c) => c.up).length === 1 && st.turns === '0', JSON.stringify(st));
      for (let i = 0; i < 6; i++) { await page.locator('.memory-card').nth(4).click({ delay: 0 }); }
      st = await statusState(page);
      ok('clicking the same card 6 more times: still one card up, 0 turns, exactly one flip happened', (await cardsState(page)).filter((c) => c.up).length === 1 && st.turns === '0' && (await flips()) === 1, JSON.stringify(st));
      // 同一瞬間把每一張都按下去兩輪（比任何手指都快）。不假設哪幾張是一對：只看不變量。
      // 這一瞬間裡計時器不會跑，所以一旦翻出錯配，後面的點擊都會被忽略：
      // 結束時如果有 2 張未配對的牌翻開著，回合數＝已配對組數＋1；否則回合數＝已配對組數。
      await page.evaluate(() => { document.querySelectorAll('.memory-card').forEach((b) => b.click()); document.querySelectorAll('.memory-card').forEach((b) => b.click()); });
      cs = await cardsState(page); st = await statusState(page);
      let flipCount = await flips();
      const snap = (list) => list.map((c) => (c.matched ? 'M' : c.up ? 'U' : '-')).join('');
      const upNow = cs.filter((c) => c.up && !c.matched).length; const pairsNow = cs.filter((c) => c.matched).length / 2;
      ok(`pressing all ${CARDS} cards twice in the same instant: at most two unmatched cards face up; counters agree with the cards; turns = flips ÷ 2`, selfConsistent(cs, st, flipCount) && Number(st.turns) === pairsNow + (upNow === 2 ? 1 : 0) && Number(st.turns) >= 1, JSON.stringify({ cards: snap(cs), st: { pairs: st.pairs, turns: st.turns, blooms: st.blooms }, flipCount }));
      // 連續 40 次亂點，中間不等待（計時器可能在中途把錯配的牌翻回去）；每 5 次檢查一次不變量
      let rapidOk = true; let rapidDetail = '';
      for (let i = 0; i < 40; i++) {
        await page.evaluate((n) => document.querySelectorAll('.memory-card')[n].click(), (i * 7) % CARDS);
        if (i % 5 === 0) {
          const snapshot = await page.evaluate(() => ({ flips: window.__readFlips(), turns: document.querySelector('#memory-turns').textContent, pairs: document.querySelector('#memory-pairs').textContent, blooms: document.querySelectorAll('#memory-blooms .bloom.is-on').length, cards: Array.from(document.querySelectorAll('.memory-card')).map((b) => ({ up: b.classList.contains('is-up'), matched: b.classList.contains('is-matched') })) }));
          if (!selfConsistent(snapshot.cards, snapshot, snapshot.flips)) { rapidOk = false; rapidDetail = JSON.stringify({ i, cards: snap(snapshot.cards), turns: snapshot.turns, pairs: snapshot.pairs, flips: snapshot.flips }); break; }
        }
      }
      ok('rapid random clicks keep the state consistent at every check', rapidOk, rapidDetail);
      await page.waitForTimeout(MISMATCH_MS + 700);
      cs = await cardsState(page); st = await statusState(page); flipCount = await flips();
      const openNow = cs.filter((c) => c.up && !c.matched).length;
      ok('after rapid random clicks settle: counters agree with the cards; turns = flips ÷ 2; at most one card left open; face-down cards hold no photo', selfConsistent(cs, st, flipCount) && openNow <= 1 && openNow === flipCount % 2 && cs.filter((c) => !c.up).every((c) => c.imgs === 0), JSON.stringify({ st: { pairs: st.pairs, turns: st.turns, blooms: st.blooms }, flipCount, cards: snap(cs) }));
      // 之後還能正常玩完
      const up = cs.findIndex((c) => c.up && !c.matched);
      if (up !== -1) { const other = cs.findIndex((c, i) => !c.up && i !== up); await clickFlip(page, other); await page.waitForTimeout(MISMATCH_MS + 700); }
      const order = [];
      const now = await cardsState(page);
      for (let i = 0; i < CARDS; i++) { if (now[i].matched) { order[i] = now[i].photo; } }
      const rest = now.map((c, i) => (c.matched ? -1 : i)).filter((i) => i !== -1);
      for (let k = 0; k < rest.length; k += 2) {
        order[rest[k]] = await clickFlip(page, rest[k]); order[rest[k + 1]] = await clickFlip(page, rest[k + 1]);
        if (order[rest[k]] !== order[rest[k + 1]]) { await waitBack(page); }
      }
      await finish(page, order, clickFlip);
      st = await statusState(page);
      ok('after rapid clicking the game can still be completed normally (and turns still = flips ÷ 2)', st.doneShown && st.blooms === PAIRS && Number(st.turns) === Math.floor((await flips()) / 2), JSON.stringify(st));
      ok('no console errors or warnings while rapid clicking', page.__errors.length === 0, JSON.stringify(page.__errors));
      await context.close();
    }
    });

    // ---------- 6. 遊戲進行中切換語言：只換文字，不重置、不重新洗牌 ----------
    await section('6. 遊戲進行中切換語言：只換文字，不重置、不重新洗牌', async () => {
    {
      const { context, page } = await openGames(browser, { width: 375 });
      const ex = await explore(page, clickFlip);
      await finish(page, ex.order, clickFlip, 1);             // 至少一組已配對
      const left = (await cardsState(page)).findIndex((c) => !c.matched);
      await clickFlip(page, left);                             // 再翻開一張（還沒配對）
      // 剛翻回背面的牌，要等翻轉動畫結束（約半秒）才把照片從 DOM 拿掉。先等這件事做完，再記下「切換前」的樣子：
      // 不等的話，機器忙的時候照片可能剛好在兩次讀取之間被拿掉，會被誤判成切換語言改了牌的狀態（和語言無關）
      await page.waitForFunction(() => !document.querySelector('.memory-card:not(.is-up) img'), null, { timeout: 4000 });
      const beforeCards = await cardsState(page);
      const beforeSt = await statusState(page);
      // 記下切換語言時播報區被寫進了什麼（螢幕閱讀器會唸的是「新增的文字」）
      await page.evaluate(() => {
        window.__liveWrites = [];
        new MutationObserver(() => { window.__liveWrites.push(document.querySelector('#memory-live').textContent); }).observe(document.querySelector('#memory-live'), { childList: true, characterData: true, subtree: true });
      });
      await switchLang(page, 'zh');
      await page.waitForTimeout(100);
      const zhCards = await cardsState(page);
      const zhSt = await statusState(page);
      const liveWrites = await page.evaluate(() => window.__liveWrites);
      const same = (x, y) => x.every((c, i) => c.up === y[i].up && c.matched === y[i].matched && c.photo === y[i].photo && c.imgs === y[i].imgs);
      ok('language switch mid-game: every card keeps its side, photo and matched state; counters unchanged', same(beforeCards, zhCards) && zhSt.pairs === beforeSt.pairs && zhSt.turns === beforeSt.turns && zhSt.blooms === beforeSt.blooms, JSON.stringify({ beforeSt, zhSt }));
      const labelsOk = zhCards.every((c, i) => c.label === (c.matched ? UI.memoryCardMatched.zh : c.up ? UI.memoryCardUp.zh : UI.memoryCardDown.zh).replace('{n}', String(i + 1)).replace('{caption}', c.photo ? CAPTIONS.zh[c.photo] : ''));
      ok('language switch mid-game: card labels and static text switch to Chinese', labelsOk && zhSt.restart === UI.memoryRestart.zh && zhSt.lang === 'zh-Hant', JSON.stringify({ labels: zhCards.map((c) => c.label).slice(0, 4) }));
      ok('language switch mid-game: the last announcement is not written into the live region again (it is only cleared), so a screen reader does not repeat it', beforeSt.live !== '' && zhSt.live === '' && liveWrites.every((text) => text === ''), JSON.stringify({ before: beforeSt.live, after: zhSt.live, liveWrites }));
      const zhStatic = await page.evaluate(() => ({ h1: document.querySelector('h1').textContent, h2: document.querySelector('.game h2').textContent, rule: document.querySelector('.game__rule').textContent, pairsLabel: document.querySelector('.memory-status__item--pairs .memory-status__label').textContent, turnsLabel: document.querySelector('.memory-status__item--turns .memory-status__label').textContent, board: document.querySelector('.memory-board').getAttribute('aria-label'), pressed: Array.from(document.querySelectorAll('.lang-switch__btn')).map((b) => b.getAttribute('data-lang') + '=' + b.getAttribute('aria-pressed')).join(), stored: localStorage.getItem('ayaka-fansite:lang'), keys: Object.keys(localStorage), kana: Array.from(document.querySelectorAll('main *')).filter((el) => !el.children.length && /[ぁ-ヿ]/.test(el.textContent)).map((el) => el.textContent) }));
      ok('Chinese texts come from data.js; choice saved with the existing key only; no kana left in the page body', zhStatic.h1 === UI.gamesTitle.zh && zhStatic.h2 === UI.memoryTitle.zh && zhStatic.rule === UI.memoryRule.zh && zhStatic.pairsLabel === UI.memoryPairs.zh && zhStatic.turnsLabel === UI.memoryTurns.zh && zhStatic.board === UI.memoryBoardLabel.zh && zhStatic.pressed === 'ja=false,zh=true' && zhStatic.stored === 'zh' && zhStatic.keys.length === 1 && zhStatic.kana.length === 0, JSON.stringify(zhStatic));
      await switchLang(page, 'ja');
      const jaCards = await cardsState(page);
      ok('switching back to Japanese also keeps the game', same(beforeCards, jaCards) && jaCards.every((c, i) => c.label === beforeCards[i].label));
      await switchLang(page, 'zh');
      // 剩下的照原本記下的位置配完：能配完就表示順序沒有變
      const partner = ex.order.findIndex((p, i) => p === ex.order[left] && i !== left);
      await clickFlip(page, partner);
      const afterFlipSt = await statusState(page);
      ok('the next flip after switching is announced in the new language', afterFlipSt.live.indexOf(CAPTIONS.zh[ex.order[partner]] + '。') !== -1 && /^照片：/.test(afterFlipSt.live) && !/[ぁ-ヿ]/.test(afterFlipSt.live), afterFlipSt.live);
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
    });

    // ---------- 7. 重新開始：清掉計時器、重新洗牌 ----------
    await section('7. 重新開始：清掉計時器、重新洗牌', async () => {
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
        ok(`restart #${round + 1}: all ${CARDS} face down with no photos, ${of(0)}, 0 turns, completion message gone, announced`, cs.length === CARDS && cs.every((c) => !c.up && !c.matched && c.imgs === 0 && c.disabled === null) && st.pairs === of(0) && st.turns === '0' && !st.doneShown && st.pairsShown && st.blooms === 0 && st.live === UI.memorySayNew.ja, JSON.stringify(st));
        const badgesLeft = await page.evaluate(() => document.querySelectorAll('.memory-card__badge').length + (document.querySelector('.memory-board').classList.contains('is-done') ? 100 : 0));
        ok(`restart #${round + 1}: the restart button disappears again (nothing to restart yet), keeps no space, and focus moves to the first card`, !st.restartShown && st.footH === 0 && st.focus === 'card0' && badgesLeft === 0, JSON.stringify({ shown: st.restartShown, footH: st.footH, focus: st.focus, badgesLeft }));
      }
      ok('restart reshuffles: three games in a row have different layouts', new Set(orders).size === 3, JSON.stringify(orders));
      report.info.shuffles = orders;

      // 錯配還在等待翻回時按重新開始：舊的計時器不會動到新的一局
      const { a, b } = await makeMismatch(page);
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
    });

    // ---------- 8. 減少動態效果：不做翻轉動畫，但錯配仍然停留 ----------
    await section('8. 減少動態效果：不做翻轉動畫，但錯配仍然停留', async () => {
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
      const pa = (await cardsState(page))[a].photo; const pb = await clickFlip(page, b);
      if (pa === pb) { const pair = await makeMismatch(page); a = pair.a; b = pair.b; }   // 前兩張剛好是一對：再翻出一組錯配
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
    });

    // ---------- 9. 深色模式 ----------
    await section('9. 深色模式', async () => {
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
          bloomOff: getComputedStyle(document.querySelector('.games-page')).getPropertyValue('--g-bloom-off').trim(),
          bloomOffUsed: getComputedStyle(document.querySelector('.bloom:not(.is-on)')).getPropertyValue('--bloom-fill').trim(),
        };
      });
      ok('dark mode: page and card backs are dark, no band behind the game; text is light', lum(dark.body) < 0.15 && dark.band === 'rgba(0, 0, 0, 0)' && lum(dark.back) < 0.3 && lum(dark.back) > lum(dark.body) && lum(dark.text) > 0.7, JSON.stringify(dark));
      // 還沒開的空花：和底色的對比至少 3:1（WCAG 1.4.11 對圖形的要求）
      const rel = (rgb) => { const c = rgb.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
      const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
      const bodyRgb = dark.body.match(/\d+/g).slice(0, 3).map(Number);
      const ratio = /^#[0-9a-f]{6}$/i.test(dark.bloomOff) ? (Math.max(rel(hex(dark.bloomOff)), rel(bodyRgb)) + 0.05) / (Math.min(rel(hex(dark.bloomOff)), rel(bodyRgb)) + 0.05) : 0;
      ok('dark mode: blooms that have not opened yet are clearly visible (>= 3:1 against the page)', ratio >= 3 && dark.bloomOffUsed === dark.bloomOff, JSON.stringify({ colour: dark.bloomOff, ratio: Math.round(ratio * 100) / 100 }));
      ok('dark mode: its own flower colours (not the light palette) and photos dimmed like the gallery', dark.petal.toLowerCase() === '#c4849a' && /brightness\(0\.9\)/.test(dark.imgFilter), JSON.stringify({ p: dark.petal, f: dark.imgFilter }));
      ok('dark mode: no console errors or warnings', page.__errors.length === 0, JSON.stringify(page.__errors));
      await context.close();
    }
    });

    // ---------- 10. 只用鍵盤玩完一局 ----------
    await section('10. 只用鍵盤玩完一局', async () => {
    for (const width of [375, 1280]) {
      const { context, page } = await openGames(browser, { width });
      const cols = colsFor(width);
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
      // 2026-12-08：頁首多了導覽——窄畫面是一顆選單鈕，1100px 以上是八個項目；翻第一張牌之前沒有「再玩一次」
      ok(`keyboard: Tab reaches the first card right after skip link, brand, the two language buttons and ${width < 1100 ? 'the menu button' : 'the eight navigation items'} (no restart button yet) @${width}`, tabStops[tabStops.length - 1] === 'card' && (await focusIndex()) === 0 && tabStops.length === (width < 1100 ? 6 : 13), JSON.stringify(tabStops));
      const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return { style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor, visible: document.activeElement.matches(':focus-visible') }; });
      ok(`keyboard: the focused card has a clear 3px focus ring @${width}`, ring.visible && ring.style === 'solid' && ring.width === '3px', JSON.stringify(ring));
      // 方向鍵
      // 方向鍵不該捲動頁面：看程式有沒有擋掉按鍵原本的行為（preventDefault）。
      // 不比較 scrollY：焦點移到畫面外的牌時瀏覽器本來就會把它捲進來，比較位置會隨版面與捲動動畫而不穩定。
      await page.evaluate(() => { window.__keys = []; window.addEventListener('keydown', (e) => { window.__keys.push([e.key, e.defaultPrevented]); }); });
      const trail = [];
      for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowUp', 'ArrowLeft', 'End', 'ArrowRight', 'ArrowDown', 'Home']) { await page.keyboard.press(key); trail.push(await focusIndex()); }
      ok(`keyboard: arrow keys move between cards (${cols} per row), stop at the edges, Home/End jump to first/last @${width}`, JSON.stringify(trail) === JSON.stringify([1, 1 + cols, cols, 0, 0, 0, CARDS - 1, CARDS - 1, CARDS - 1, 0]), JSON.stringify(trail));
      const keys = await page.evaluate(() => window.__keys);
      ok(`keyboard: arrow keys, Home and End never scroll the page (default action prevented every time) @${width}`, keys.length === 10 && keys.every((k) => k[1] === true), JSON.stringify(keys));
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
      ok(`keyboard: a whole game can be finished with the keyboard only; focus lands on the restart button @${width}`, st.doneShown && st.blooms === PAIRS && focusId === 'memory-restart', JSON.stringify({ st, focusId }));
      await page.keyboard.press('Enter');
      const st2 = await statusState(page);
      const cs2 = await cardsState(page);
      await page.waitForTimeout(700);   // 第一張牌在畫面外時，瀏覽器會把它捲進來（可能有捲動動畫）
      const ring2 = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); const r = document.activeElement.getBoundingClientRect(); return { visible: document.activeElement.matches(':focus-visible'), width: s.outlineWidth, onScreen: r.top >= 0 && r.bottom <= window.innerHeight }; });
      ok(`keyboard: Enter on the restart button starts a new game; the button goes away, focus moves to the first card (visible ring, on screen) and the restart is announced @${width}`, !st2.doneShown && st2.pairs === of(0) && cs2.every((c) => !c.up) && !st2.restartShown && st2.focus === 'card0' && st2.live === UI.memorySayNew.ja && ring2.visible && ring2.width === '3px' && ring2.onScreen, JSON.stringify({ st2, ring2 }));
      // 新的一局可以直接用鍵盤繼續
      await page.keyboard.press('Enter');
      const cs3 = await cardsState(page); const st3 = await statusState(page);
      ok(`keyboard: …and Enter turns that first card over straight away; the restart button is back @${width}`, cs3[0].up && cs3.filter((c) => c.up).length === 1 && st3.restartShown && !st3.restartPrimary, JSON.stringify({ up: cs3.map((c) => c.up), shown: st3.restartShown }));
      const hint = await page.evaluate(() => { const el = document.querySelector('.game__hint'); return { shown: el.getBoundingClientRect().height > 0, text: el.textContent }; });
      ok(`keyboard: how to move and flip is explained on the page @${width}`, hint.shown && hint.text === UI.memoryKeysHint.ja, JSON.stringify(hint));
      ok(`keyboard: no console errors or warnings @${width}`, page.__errors.length === 0, JSON.stringify(page.__errors));
      await context.close();
    }
    });

    // ---------- 11. 觸控手機 ----------
    await section('11. 觸控手機', async () => {
    {
      const { context, page } = await openGames(browser, { width: 390, height: 844, hasTouch: true, isMobile: true });
      await page.locator('.memory-card').nth(0).tap();
      await page.locator('.memory-card').nth(0).tap();
      const cs = await cardsState(page);
      const info = await page.evaluate(() => {
        const hint = document.querySelector('.game__hint'); const r = hint.getBoundingClientRect(); const s = getComputedStyle(hint);
        const rule = document.querySelector('.game__rule').getBoundingClientRect(); const status = document.querySelector('.memory-status').getBoundingClientRect();
        return {
          hintW: Math.round(r.width), hintH: Math.round(r.height), position: s.position, display: s.display, visibility: s.visibility, ariaHidden: hint.closest('[aria-hidden="true"]') !== null, text: hint.textContent,
          gap: Math.round(status.top - rule.bottom), fine: window.matchMedia('(hover: hover) and (pointer: fine)').matches,
          touchAction: getComputedStyle(document.querySelector('.memory-card')).touchAction, sw: document.documentElement.scrollWidth, iw: window.innerWidth,
        };
      });
      ok('touch: tapping turns a card (double tap does not break it); no overflow', cs[0].up && cs.filter((c) => c.up).length === 1 && info.touchAction === 'manipulation' && info.sw <= info.iw, JSON.stringify(info));
      ok('touch: the keyboard hint is not shown and takes no room (1px, out of the flow) — but it stays in the page for screen readers (not display:none, not aria-hidden)', !info.fine && info.hintW <= 1 && info.hintH <= 1 && info.position === 'absolute' && info.gap <= 20 && info.display !== 'none' && info.visibility === 'visible' && !info.ariaHidden && info.text === UI.memoryKeysHint.ja, JSON.stringify(info));
      await context.close();
    }
    // 手機上牌要早一點出現：375×812 牌桌頂端在 380px 以內；320×640 至少看得到第一列牌的大半
    for (const size of [{ width: 375, height: 812 }, { width: 320, height: 640 }]) {
      for (const lang of ['ja', 'zh']) {
        const { context, page } = await openGames(browser, { width: size.width, height: size.height, hasTouch: true, isMobile: true, lang });
        // headless Chromium 的 hover／pointer 媒體查詢跟著最近一次的輸入方式變：先點一下標題，和真的手機一樣是觸控
        await page.locator('h1').tap();
        await page.waitForTimeout(150);
        const top = await page.evaluate(() => { const b = document.querySelector('.memory-board').getBoundingClientRect(); const c = document.querySelector('.memory-card').getBoundingClientRect(); return { boardTop: Math.round(b.top), cardH: Math.round(c.height), firstRowVisible: Math.round(Math.max(0, Math.min(window.innerHeight, c.bottom) - c.top) / c.height * 100), vh: window.innerHeight, hintShown: document.querySelector('.game__hint').getBoundingClientRect().height > 2 }; });
        report.info[`phone ${size.width}×${size.height} ${lang}`] = top;
        if (size.width === 375) { ok(`phone 375×812 (${lang}): the board starts within 380px of the top`, top.boardTop <= 380, JSON.stringify(top)); }
        else { ok(`phone 320×640 (${lang}): at least most of the first row of cards is on the first screen`, top.firstRowVisible >= 60, JSON.stringify(top)); }
        await context.close();
      }
    }
    });

    // ---------- 12. 照片載入失敗：一行說明＋「重新載入」，只重新載入失敗的照片，遊戲不重置 ----------
    await section('12. 照片載入失敗：一行說明＋「重新載入」，只重新載入失敗的照片，遊戲不重置', async () => {
    {
      const { context, page } = await newPage(browser, { width: 375 });
      const victim = PHOTO_IDS[2];
      const pattern = new RegExp(`photos/ayaka-${victim}`);
      await page.route(pattern, (route) => route.abort());
      await page.goto(gamesUrl, { waitUntil: 'load' });
      await page.waitForFunction((n) => document.querySelectorAll('.memory-card').length === n, CARDS);
      await page.waitForFunction(() => !document.querySelector('#memory-error').hidden, null, { timeout: 5000 }).catch(() => {});
      const e0 = await page.evaluate(() => { const box = document.querySelector('#memory-error'); const btn = document.querySelector('#memory-retry'); return { shown: !box.hidden, text: box.querySelector('span').textContent, btnTag: btn.tagName, btnType: btn.type, btnText: btn.textContent, lines: Math.round(box.getBoundingClientRect().height / parseFloat(getComputedStyle(box).lineHeight)) }; });
      ok('image failure: one line of explanation and a "もう一度読み込む" text button appear above the cards', e0.shown && e0.text === UI.memoryImageError.ja && e0.btnTag === 'BUTTON' && e0.btnType === 'button' && e0.btnText === UI.memoryImageRetry.ja && e0.btnText === 'もう一度読み込む' && e0.lines <= 2, JSON.stringify(e0));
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
      // 記下說明有沒有在重試的過程中被收起來過（哪怕只是一瞬間）
      await page.evaluate(() => { window.__errorHidden = 0; new MutationObserver(() => { if (document.querySelector('#memory-error').hidden) { window.__errorHidden++; } }).observe(document.querySelector('#memory-error'), { attributes: true, attributeFilter: ['hidden'] }); });
      await page.click('#memory-retry');
      const focusRightAway = await page.evaluate(() => document.activeElement && document.activeElement.id);
      await page.waitForTimeout(600);
      const stillSt = await statusState(page);
      const retried0 = page.__requests.slice(mark0);
      const hiddenTimes = await page.evaluate(() => window.__errorHidden);
      ok('image failure: retrying while it still fails keeps the notice; only the failed photo is requested again', stillSt.errorShown && retried0.length >= 1 && retried0.every((u) => pattern.test(u)), JSON.stringify(retried0.map((u) => u.split('/').pop())));
      ok('image failure: retrying while it still fails does not move focus away from the retry button, and the notice never disappears in between', focusRightAway === 'memory-retry' && stillSt.focus === 'memory-retry' && hiddenTimes === 0, JSON.stringify({ focusRightAway, focus: stillSt.focus, hiddenTimes }));
      const stillCards = await cardsState(page);
      ok('image failure: a failed retry does not change the game either', stillCards.every((c, i) => c.up === before.cards[i].up && c.matched === before.cards[i].matched) && stillSt.turns === before.st.turns && stillSt.pairs === before.st.pairs, JSON.stringify({ turns: [before.st.turns, stillSt.turns] }));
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
      ok(`after retrying, the game completes with all ${CARDS} photos shown`, endSt.doneShown && allLoaded, JSON.stringify(endSt));
      const errs = page.__errors.filter((e) => !/Failed to load resource|net::ERR_FAILED/.test(e));
      ok('image failure: no script errors (only the expected failed-resource messages)', errs.length === 0, JSON.stringify(errs));
      await context.close();
    }
    });

    // ---------- 12b. 只有 WebP 載不到（JPEG 沒問題）：重試會改用 JPEG ----------
    await section('12b. 只有 WebP 載不到（JPEG 沒問題）：重試會改用 JPEG', async () => {
    if (DATA.site.webp) {
      const { context, page } = await newPage(browser, { width: 375 });
      await page.route(/photos\/ayaka-\d\d-\d+\.webp/, (route) => route.abort());
      await page.goto(gamesUrl, { waitUntil: 'load' });
      await page.waitForFunction((n) => document.querySelectorAll('.memory-card').length === n, CARDS);
      const shown = await page.waitForFunction(() => !document.querySelector('#memory-error').hidden, null, { timeout: 5000 }).then(() => true).catch(() => false);
      ok('webp-only failure: the notice and the retry button appear', shown);
      const mark = page.__requests.length;
      await page.click('#memory-retry');
      const healed = await page.waitForFunction(() => document.querySelector('#memory-error').hidden, null, { timeout: 8000 }).then(() => true).catch(() => false);
      const retried = page.__requests.slice(mark).map((u) => u.split('/').pop());
      ok('webp-only failure: retrying loads the JPEG instead, and the notice disappears', healed && retried.length === PAIRS && retried.every((n) => /^ayaka-\d\d\.jpg$/.test(n)), JSON.stringify(retried));
      await clickFlip(page, 0);
      const first = await page.evaluate(() => { const img = document.querySelector('.memory-card.is-up img'); return { loaded: !!img && img.complete && img.naturalWidth > 0, src: img ? img.currentSrc.split('/').pop() : null }; });
      ok('webp-only failure: after the retry a flipped card shows its photo (JPEG)', first.loaded && /^ayaka-\d\d\.jpg$/.test(first.src || ''), JSON.stringify(first));
      await context.close();
    }
    });

    // ---------- 12c. 照片載入很慢：兩張不同的牌要等照片出現才開始算停留時間 ----------
    await section('12c. 照片載入很慢：兩張不同的牌要等照片出現才開始算停留時間', async () => {
      // 2026-12-09：連線慢時，翻開的牌一開始是空白的。原本第二張一翻開就開始倒數，照片還沒出現牌就翻回去、回合也算了。
      // 這裡讓每張照片晚 SLOW 毫秒才回應（全新的分頁，沒有快取），開局立刻翻兩張不同的牌。
      const SLOW = 4000;
      const WAIT_MAX = Number((/PHOTO_WAIT_MAX_MS\s*=\s*(\d+)/.exec(fs.readFileSync(path.join(__dirname, '..', 'game-memory.js'), 'utf8')) || [])[1]);
      ok('slow photos: game-memory.js defines an upper limit for waiting on photos', WAIT_MAX >= 3000 && WAIT_MAX <= 30000, String(WAIT_MAX));
      const openSlow = async (handler) => {
        const made = await newPage(browser, { width: 375 });
        await made.page.route(/photos\/ayaka-\d\d/, handler);
        await made.page.goto(gamesUrl, { waitUntil: 'domcontentloaded' });
        await made.page.waitForFunction((n) => document.querySelectorAll('.memory-card').length === n, CARDS);
        return made;
      };
      const delayed = (ms) => async (route) => { await new Promise((r) => setTimeout(r, ms)); await route.continue().catch(() => {}); };
      const pair = (page, a, b) => page.evaluate(([x, y]) => {
        const cs = Array.from(document.querySelectorAll('.memory-card'));
        const loaded = (c) => { const i = c.querySelector('img'); return !!i && i.complete && i.naturalWidth > 0; };
        return { up: [cs[x], cs[y]].map((c) => c.classList.contains('is-up')), loaded: [cs[x], cs[y]].map(loaded), failed: [cs[x], cs[y]].map((c) => !!c.querySelector('.memory-card__face.is-failed')) };
      }, [a, b]);
      // 在頁面裡等翻開的兩張牌都換成說明文字（最多 limit 毫秒），等到的那一刻就回傳和 pair() 相同的狀態；等不到就回傳當時的狀態。
      // 等和讀是同一次：載入失敗的記號只放在翻開的牌上，分成兩次去問的話，中間隔太久牌已經翻回去、記號也拿掉了。
      const pairWhenFailed = (page, a, b, limit) => page.evaluate(([x, y, ms]) => new Promise((resolve) => {
        const cs = Array.from(document.querySelectorAll('.memory-card'));
        const loaded = (c) => { const i = c.querySelector('img'); return !!i && i.complete && i.naturalWidth > 0; };
        const read = () => ({ up: [cs[x], cs[y]].map((c) => c.classList.contains('is-up')), loaded: [cs[x], cs[y]].map(loaded), failed: [cs[x], cs[y]].map((c) => !!c.querySelector('.memory-card__face.is-failed')) });
        const started = performance.now();
        const tick = () => {
          const state = read();
          if ((state.failed[0] && state.failed[1]) || performance.now() - started >= ms) { resolve(state); return; }
          window.setTimeout(tick, 20);
        };
        tick();
      }), [a, b, limit]);
      // 在頁面裡記下「兩張都翻開而且照片都出現」到「翻回去」之間有多久
      const watchPair = (page, a, b) => page.evaluate(([x, y]) => {
        const cs = Array.from(document.querySelectorAll('.memory-card'));
        const loaded = (c) => { const i = c.querySelector('img'); return !!i && i.complete && i.naturalWidth > 0; };
        window.__slow = { shownAt: null, backAt: null };
        const tick = () => {
          const up = cs[x].classList.contains('is-up') && cs[y].classList.contains('is-up');
          if (up && window.__slow.shownAt === null && loaded(cs[x]) && loaded(cs[y])) { window.__slow.shownAt = performance.now(); }
          if (!up && window.__slow.backAt === null) { window.__slow.backAt = performance.now(); return; }
          window.setTimeout(tick, 20);
        };
        tick();
      }, [a, b]);
      const waitPairBack = (page, a, b, timeout) => page.waitForFunction(([x, y]) => { const cs = document.querySelectorAll('.memory-card'); return !cs[x].classList.contains('is-up') && !cs[y].classList.contains('is-up'); }, [a, b], { timeout }).then(() => true).catch(() => false);

      // (a) 照片很慢：超過原本的停留時間之後牌還翻開著；照片出現後才倒數；等待期間翻第三張沒有作用
      {
        const { context, page } = await openSlow(delayed(SLOW));
        const { a, b } = await makeMismatch(page);
        await watchPair(page, a, b);
        const turns = (await statusState(page)).turns;
        await page.waitForTimeout(MISMATCH_MS + 400);
        const mid = await pair(page, a, b);
        ok('slow photos: after the normal pause the two different cards are still face up while their photos have not arrived', mid.up[0] && mid.up[1] && !mid.loaded[0] && !mid.loaded[1], JSON.stringify(mid));
        const third = (await cardsState(page)).findIndex((c, i) => i !== a && i !== b && !c.up && !c.matched);
        await page.locator('.memory-card').nth(third).click();
        const afterThird = await cardsState(page);
        ok('slow photos: a third card clicked while waiting is ignored (still face down, turns unchanged)', !afterThird[third].up && (await statusState(page)).turns === turns, JSON.stringify({ third, up: afterThird[third].up }));
        const back = await waitPairBack(page, a, b, SLOW + MISMATCH_MS + 8000);
        await page.waitForTimeout(150);   // 讓頁面裡的紀錄跑完最後一輪（它每 20ms 看一次）
        const timing = await page.evaluate(() => window.__slow);
        const visible = timing.shownAt !== null && timing.backAt !== null ? Math.round(timing.backAt - timing.shownAt) : null;
        ok(`slow photos: once both photos are visible the cards stay up for the normal pause (${MISMATCH_MS}ms) and then turn back`, back && visible !== null && visible >= MISMATCH_MS - 200 && visible <= MISMATCH_MS + 1500, JSON.stringify({ back, visibleMs: visible }));
        ok('slow photos: the turn is counted once and no error notice appears', (await statusState(page)).turns === turns && !(await statusState(page)).errorShown, JSON.stringify(await statusState(page)));
        report.info['slow photos'] = { delayMs: SLOW, visibleMs: visible };
        ok('slow photos: no console errors', page.__errors.length === 0, page.__errors.join(' | '));
        await context.close();
      }

      // (b) 等待期間按「再玩一次」：新的一局不受上一局的等待影響
      {
        const { context, page } = await openSlow(delayed(SLOW));
        await makeMismatch(page);
        await page.click('#memory-restart');
        const fresh = await cardsState(page);
        ok('slow photos: restarting while waiting starts a clean game (all cards down, turns 0)', fresh.every((c) => !c.up && !c.matched) && (await statusState(page)).turns === '0', JSON.stringify(await statusState(page)));
        await page.waitForTimeout(SLOW + MISMATCH_MS + 800);   // 上一局的照片這時都到了、原本的倒數也該結束了
        const later = await cardsState(page);
        ok('slow photos: nothing left over from the previous game flips or counts anything later', later.every((c) => !c.up && !c.matched) && (await statusState(page)).turns === '0', JSON.stringify(await statusState(page)));
        await page.locator('.memory-card').nth(0).click();
        ok('slow photos: the new game accepts a flip', (await cardsState(page))[0].up === true);
        ok('slow photos: no console errors after restarting', page.__errors.length === 0, page.__errors.join(' | '));
        await context.close();
      }

      // (c) 等待期間切換語言：只換文字，兩張牌照樣等照片出現再翻回
      {
        const { context, page } = await openSlow(delayed(SLOW));
        const { a, b } = await makeMismatch(page);
        const turns = (await statusState(page)).turns;
        await switchLang(page, 'zh');
        const mid = await pair(page, a, b);
        const labels = (await cardsState(page)).map((c) => c.label);
        ok('slow photos: switching language while waiting keeps the two cards up and relabels them', mid.up[0] && mid.up[1] && labels[a].indexOf('第') === 0 && (await statusState(page)).turns === turns, JSON.stringify({ mid, label: labels[a] }));
        const back = await waitPairBack(page, a, b, SLOW + MISMATCH_MS + 8000);
        ok('slow photos: after the language switch the cards still turn back once the photos have been shown', back && (await statusState(page)).turns === turns && (await statusState(page)).lang === 'zh-Hant');
        await context.close();
      }

      // (d) 等待期間照片載入失敗：不會卡住——牌面改顯示說明文字、出現提示，停留之後翻回；重試仍然可用
      {
        const FAIL_AFTER = 2500;
        const { context, page } = await openSlow(async (route) => { await new Promise((r) => setTimeout(r, FAIL_AFTER)); await route.abort().catch(() => {}); });
        const { a, b } = await makeMismatch(page);
        const turns = (await statusState(page)).turns;
        const shown = await page.waitForFunction(() => !document.querySelector('#memory-error').hidden, null, { timeout: FAIL_AFTER + 6000 }).then(() => true).catch(() => false);
        // 提示在「任何一張」照片失敗時就會出現；翻開的這兩張，各自的照片可能晚一點才失敗（電腦忙的時候差得更多）。
        // 所以等兩張都換成說明文字再看（pairWhenFailed）；等不到的話，下面那一項照樣失敗。判斷條件沒有改。
        const mid = await pairWhenFailed(page, a, b, 6000);
        ok('slow photos: when the photos fail while waiting, the notice appears and the open cards show their captions', shown && mid.failed[0] && mid.failed[1], JSON.stringify(mid));
        const back = await waitPairBack(page, a, b, MISMATCH_MS + 6000);
        ok('slow photos: after a failure the cards still turn back and the game goes on', back && (await statusState(page)).turns === turns);
        await page.unroute(/photos\/ayaka-\d\d/);
        await page.click('#memory-retry');
        const healed = await page.waitForFunction(() => document.querySelector('#memory-error').hidden, null, { timeout: 8000 }).then(() => true).catch(() => false);
        ok('slow photos: the retry button still reloads the failed photos', healed);
        await context.close();
      }

      // (e) 連線卡住（照片永遠不回應）：等到上限之後照樣翻回，遊戲不會停在那裡
      if (WAIT_MAX >= 3000 && WAIT_MAX <= 30000) {
        const { context, page } = await openSlow(async () => { /* 不回應 */ });
        const { a, b } = await makeMismatch(page);
        const started = Date.now();
        const back = await waitPairBack(page, a, b, WAIT_MAX + MISMATCH_MS + 8000);
        const took = Date.now() - started;
        ok(`slow photos: if the photos never arrive, the cards turn back after the upper limit (${WAIT_MAX}ms) plus the normal pause`, back && took >= WAIT_MAX + MISMATCH_MS - 600 && took <= WAIT_MAX + MISMATCH_MS + 5000, String(took));
        const next = (await cardsState(page)).findIndex((c) => !c.up && !c.matched);
        await page.locator('.memory-card').nth(next).click();
        ok('slow photos: the game accepts the next flip after the upper limit', (await cardsState(page))[next].up === true);
        await context.close();
      }
    });

    // ---------- 13. 停用 JavaScript、data.js 壞掉 ----------
    await section('13. 停用 JavaScript、data.js 壞掉', async () => {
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
    });

    // ---------- 14. 首頁的入口 ----------
    await section('14. 首頁的入口', async () => {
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
          icons: p.querySelectorAll('svg, img, picture, [class*="mark"]').length, children: p.children.length, childTags: Array.from(p.children).map((c) => c.tagName).join(),
          pseudo: [getComputedStyle(p, '::before').content, getComputedStyle(p, '::after').content, getComputedStyle(p.querySelector('.games-entry__text'), '::before').content].join(), bgImage: getComputedStyle(p).backgroundImage,
          nav: document.querySelectorAll('.site-nav__list a').length, sw: document.documentElement.scrollWidth,
        };
      });
      ok(`home: one entry line under the event photos (before the call photos) with text and link from data.js @${width}`, !!entry && entry.count === 2 /* 2026-12-08：導覽的「ゲーム」加上這一行 */ && entry.inLine === 1 && entry.inGallery && entry.afterGrid && entry.beforeCall && entry.text === UI.gamesEntryText.ja && entry.cta === UI.gamesEntryCta.ja && entry.href === 'games.html', JSON.stringify(entry));
      ok(`home: the entry is a plain line (not a card), tappable (>= 40px), within the page; navigation has 8 items @${width}`, !!entry && !entry.isCard && entry.linkH >= 40 && entry.right <= entry.iw && entry.sw <= entry.iw && entry.nav === 8, JSON.stringify(entry));
      ok(`home: the entry has no icon — only the sentence and the link @${width}`, !!entry && entry.icons === 0 && entry.children === 2 && entry.childTags === 'SPAN,A' && entry.pseudo === 'none,none,none' && entry.bgImage === 'none', JSON.stringify(entry && { icons: entry.icons, tags: entry.childTags, pseudo: entry.pseudo }));
      ok(`home: the entry text is the agreed wording @${width}`, !!entry && entry.text === 'イベントの写真を使った、絵合わせのゲームもあります。' && entry.cta === '写真の絵合わせで遊ぶ', JSON.stringify(entry && [entry.text, entry.cta]));
      const loaded = page.__requests.filter((u) => /games\.css|games\.js|game-memory/.test(u));
      ok(`home: does not load any game JS or CSS @${width}`, loaded.length === 0, JSON.stringify(loaded));
      await page.click('.lang-switch__btn[data-lang="zh"]');
      const zh = await page.evaluate(() => ({ text: document.querySelector('.games-entry__text').textContent, cta: document.querySelector('.games-entry a').textContent }));
      ok(`home: the entry switches language @${width}`, zh.text === UI.gamesEntryText.zh && zh.cta === UI.gamesEntryCta.zh, JSON.stringify(zh));
      await page.locator('.games-entry a').focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(/games\.html$/);
      await page.waitForFunction((n) => document.querySelectorAll('.memory-card').length === n, CARDS);
      ok(`home: the entry opens games.html in the chosen language @${width}`, (await page.evaluate(() => document.documentElement.lang)) === 'zh-Hant' && (await page.evaluate(() => document.querySelector('h1').textContent)) === UI.gamesTitle.zh);
      await page.click('.games__back a');
      const backHome = await page.waitForURL((u) => /\/(index\.html)?$/.test(u.pathname), { timeout: 10000 }).then(() => true).catch(() => false);
      ok(`games page: the back link returns to the home page @${width}`, backHome, page.url());
      ok(`home ↔ games: no console errors or warnings @${width}`, page.__errors.length === 0, JSON.stringify(page.__errors));
      await context.close();
    }
    });

    // ---------- 15. 截圖：入口、開始、翻開一張、錯配、配對成功、全部完成 ----------
    await section('15. 截圖：入口、開始、翻開一張、錯配、配對成功、全部完成', async () => {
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
        // 錯配（兩張不同）：在停留的時間內拍。前兩張剛好是一對時，再翻到出現錯配為止
        const p1 = await clickFlip(page, 1);
        if (p1 === p0) { await makeMismatch(page); }
        await page.waitForTimeout(520);
        const file = path.join(outDir, `miss-${tag}.png`);
        await page.screenshot({ path: file, fullPage: true });
        const stillUp = (await cardsState(page)).filter((c) => c.up && !c.matched).length;
        ok(`screenshot miss-${tag}: taken while the two different cards are face up`, stillUp === 2, String(stillUp));
        report.screenshots.push(`miss-${tag}.png`);
        await runAxe(page, `two cards up ${tag}`);
        await waitBack(page);
        const ex = await explore(page, clickFlip);
        // 配對成功：至少有一組已配對（自然配到的也算）
        if (ex.natural === 0 && (await cardsState(page)).every((c) => !c.matched)) { await finish(page, ex.order, clickFlip, 1); }
        await page.waitForTimeout(900);
        await shot(page, `match-${tag}`);
        await runAxe(page, `pairs matched ${tag}`);
        await finish(page, ex.order, clickFlip);
        await page.waitForTimeout(2200);
        await shot(page, `done-${tag}`);
        await runAxe(page, `done ${tag}`);
      } else {
        const ex = await explore(page, clickFlip);
        await finish(page, ex.order, clickFlip);
        await page.waitForTimeout(2200);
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
    });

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
