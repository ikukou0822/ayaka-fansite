// 導覽與選單、首頁「最新消息」的瀏覽器檢查（2026-12-08）。不單獨執行：
//   scripts/qa.js 會呼叫 home()（首頁的導覽、選單、最新消息）
//   scripts/qa-games.js 會呼叫 games()（遊戲頁的導覽與選單）
//   scripts/qa-calls.js 會呼叫 calls()（視訊回憶頁的導覽、選單與鍵盤焦點）
// 三支腳本各自的 report（pass／fail）照舊；這裡的檢查名稱都以「nav:」「menu:」「news:」開頭。
// 設計上的約定見 DESIGN.md 的「導覽與選單」「最新消息」。
'use strict';
const path = require('path');

global.window = global.window || {};
require(path.join(__dirname, '..', 'data.js'));
const DATA = global.window.SITE_DATA;
const UI = DATA.ui;

const WIDTHS = [320, 375, 390, 768, 1280, 1440];
const DESKTOP = 1100;                       // 這個寬度以上導覽排成一列（和 styles.css、nav.js 相同）
const TWO_ROWS = 375;                       // 這個寬度以下頁首分成兩列
// 八個項目，順序固定：[ui 代號, 首頁的 href]
const ITEMS = [['navProfile', '#profile'], ['navBirthday', '#birthday'], ['navTimeline', '#timeline'], ['navWorks', '#works'],
  ['navGallery', '#gallery'], ['navGames', 'games.html'], ['navMessages', '#messages'], ['navAbout', '#about']];
const HTML_LANG = { ja: 'ja', zh: 'zh-Hant' };
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function open(env, url, opts = {}) {
  const width = opts.width || 375;
  const context = await env.browser.newContext({
    viewport: { width, height: opts.height || (width < 700 ? 812 : 900) },
    deviceScaleFactor: 1,
    colorScheme: opts.colorScheme || 'light',
    reducedMotion: opts.reducedMotion || 'no-preference',
    hasTouch: !!opts.hasTouch,
    javaScriptEnabled: opts.javaScriptEnabled !== false,
    locale: 'ja-JP',
    timezoneId: 'Asia/Taipei',
    bypassCSP: !!opts.bypassCSP,
  });
  const page = await context.newPage();
  page.__errors = [];
  page.__outside = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') page.__errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => page.__errors.push('pageerror: ' + e.message));
  page.on('request', (r) => { const u = r.url(); if (!u.startsWith(env.baseUrl) && !u.startsWith('data:') && !u.startsWith('about:')) page.__outside.push(u); });
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => { window.__cspViolations.push(e.violatedDirective + ' blocked ' + (e.blockedURI || 'inline')); });
  });
  if (opts.route) { await opts.route(page); }
  await page.goto(url, { waitUntil: 'load' });
  if (opts.javaScriptEnabled !== false && !opts.noWait) {
    await page.waitForFunction(() => { const n = document.querySelector('.brand__name'); return !!n && n.textContent.length > 0; }, null, { timeout: 10000 });
    await page.waitForTimeout(300);
  }
  if (opts.lang === 'zh') { await setLang(page, 'zh'); }
  return { context, page };
}
async function setLang(page, lang) {
  await page.evaluate((l) => document.querySelector(`.lang-switch__btn[data-lang="${l}"]`).click(), lang);
  await page.waitForFunction((want) => document.documentElement.lang === want, HTML_LANG[lang]);
}
async function clean(env, page, name) {
  const csp = await page.evaluate(() => window.__cspViolations || []);
  env.ok(`${name}: no console errors or warnings, no CSP violations, no requests outside the site`, page.__errors.length === 0 && csp.length === 0 && page.__outside.length === 0, JSON.stringify({ errors: page.__errors.slice(0, 3), csp, outside: page.__outside.slice(0, 3) }));
}

/** 頁首現在的樣子：每個零件的位置、導覽項目、選單鈕的狀態 */
function headerState(page) {
  return page.evaluate(() => {
    const vis = (el) => { if (!el) return false; const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
    const box = (el) => { const b = el.getBoundingClientRect(); return { l: Math.round(b.left * 10) / 10, r: Math.round(b.right * 10) / 10, t: Math.round(b.top * 10) / 10, b: Math.round(b.bottom * 10) / 10, w: Math.round(b.width * 10) / 10, h: Math.round(b.height * 10) / 10 }; };
    const oneLine = (el) => { const cs = getComputedStyle(el); const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5; const r = document.createRange(); r.selectNodeContents(el); const rects = Array.from(r.getClientRects()).filter((x) => x.width > 0); const tops = new Set(rects.map((x) => Math.round(x.top / (lh * 0.6)))); return tops.size <= 1; };
    const header = document.querySelector('.site-header');
    const toggle = document.getElementById('site-menu-toggle');
    const list = document.getElementById('site-menu');
    const links = Array.from(list.querySelectorAll('a'));
    const brand = document.querySelector('.brand');
    const lang = document.querySelector('.lang-switch');
    const nav = document.querySelector('.site-nav');
    return {
      iw: window.innerWidth, sw: document.documentElement.scrollWidth, scrollY: Math.round(window.scrollY),
      header: box(header), headerPosition: getComputedStyle(header).position,
      brand: box(brand), brandHref: brand.getAttribute('href'), brandOneLine: oneLine(brand.querySelector('.brand__name')),
      lang: box(lang), langOneLine: Array.from(lang.querySelectorAll('button')).every(oneLine),
      navLabel: nav.getAttribute('aria-label'),
      toggle: { visible: vis(toggle), box: box(toggle), text: toggle.textContent.trim(), oneLine: oneLine(toggle), expanded: toggle.getAttribute('aria-expanded'), controls: toggle.getAttribute('aria-controls'), tag: toggle.tagName, type: toggle.getAttribute('type'), focused: document.activeElement === toggle },
      list: { visible: vis(list), box: box(list), id: list.id, position: getComputedStyle(list).position, animation: getComputedStyle(list).animationName, duration: parseFloat(getComputedStyle(list).animationDuration) },
      links: links.map((a) => ({
        key: a.getAttribute('data-ui'), text: a.textContent, href: a.getAttribute('href'), current: a.getAttribute('aria-current'), visible: vis(a), box: box(a), oneLine: oneLine(a),
        fontSize: parseFloat(getComputedStyle(a).fontSize), weight: getComputedStyle(a).fontWeight, color: getComputedStyle(a).color, bg: getComputedStyle(a).backgroundColor,
        lineBelow: parseFloat(getComputedStyle(a).borderBottomWidth), lineColor: getComputedStyle(a).borderBottomColor,
      })),
      bodyOverflow: getComputedStyle(document.body).overflow, htmlOverflow: getComputedStyle(document.documentElement).overflow,
      activeId: document.activeElement ? document.activeElement.id : null,
      activeInMenu: !!document.activeElement && list.contains(document.activeElement),
      dialogOpen: !!document.querySelector('dialog[open]'), ariaModal: !!document.querySelector('[aria-modal="true"]'),
    };
  });
}
const overlap = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
const visibleLinks = (s) => s.links.filter((l) => l.visible);

/** 一種寬度、一種語言的頁首：沒有橫向捲軸、零件不重疊、文字不換行、項目與順序正確 */
function checkHeaderLayout(env, s, where, width, lang, hrefs) {
  const { ok } = env;
  const tag = `${where} @${width} (${lang})`;
  ok(`nav: no horizontal scrollbar ${tag}`, s.sw <= s.iw, JSON.stringify({ sw: s.sw, iw: s.iw }));
  ok(`nav: eight items in the fixed order with texts from data.js ${tag}`, s.links.length === 8 && s.links.every((l, i) => l.key === ITEMS[i][0] && l.text === UI[ITEMS[i][0]][lang] && l.href === hrefs[i]), JSON.stringify(s.links.map((l) => [l.key, l.text, l.href])));
  const desktop = width >= DESKTOP;
  const parts = [['brand', s.brand], ['lang', s.lang]].concat(desktop ? visibleLinks(s).map((l) => [l.text, l.box]) : [['toggle', s.toggle.box]]);
  const clashes = [];
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) if (overlap(parts[i][1], parts[j][1])) clashes.push(parts[i][0] + '×' + parts[j][0]);
  const inside = parts.every((p) => p[1].l >= 0 && p[1].r <= s.iw + 0.5 && p[1].t >= s.header.t - 0.5 && p[1].b <= s.header.b + 0.5);
  ok(`nav: brand, language switch and ${desktop ? 'the eight items' : 'menu button'} do not overlap and stay inside the header ${tag}`, clashes.length === 0 && inside, JSON.stringify({ clashes, parts: parts.map((p) => [p[0], p[1].l, p[1].r, p[1].t, p[1].b]) }));
  ok(`nav: no text in the header wraps ${tag}`, s.brandOneLine && s.langOneLine && (desktop ? visibleLinks(s).every((l) => l.oneLine) : s.toggle.oneLine), JSON.stringify({ brand: s.brandOneLine, lang: s.langOneLine, toggle: s.toggle.oneLine, links: s.links.filter((l) => l.visible && !l.oneLine).map((l) => l.text) }));
  ok(`nav: the landmark is named ${tag}`, s.navLabel === UI.navLabel[lang], String(s.navLabel));
  if (desktop) {
    const tops = new Set(visibleLinks(s).map((l) => Math.round(l.box.t)));
    ok(`nav: all eight items are visible on one row; the menu button is not shown ${tag}`, visibleLinks(s).length === 8 && tops.size === 1 && !s.toggle.visible && s.header.h <= 68, JSON.stringify({ shown: visibleLinks(s).length, rows: tops.size, toggle: s.toggle.visible, h: s.header.h }));
    ok(`nav: desktop items keep a readable size (>= 13px) and sit between the brand and the language switch ${tag}`, s.links.every((l) => l.fontSize >= 13) && s.links[0].box.l >= s.brand.r && s.links[7].box.r <= s.lang.l, JSON.stringify({ font: s.links[0].fontSize, first: s.links[0].box.l, last: s.links[7].box.r, brand: s.brand.r, lang: s.lang.l }));
  } else {
    const twoRows = width < TWO_ROWS;
    ok(`menu: the button is a visible <button> with text, at least 44px tall, collapsed, controlling the list ${tag}`,
      s.toggle.visible && s.toggle.tag === 'BUTTON' && s.toggle.type === 'button' && s.toggle.text === UI.menuButton[lang] && s.toggle.box.h >= 44 && s.toggle.box.w >= 44 && s.toggle.expanded === 'false' && s.toggle.controls === s.list.id && !s.list.visible,
      JSON.stringify(s.toggle));
    ok(`menu: the header is ${twoRows ? 'two rows (brand / language + menu button)' : 'one row (brand, language, menu button)'} ${tag}`,
      twoRows ? (s.header.h > 100 && s.header.h <= 118 && s.lang.t >= s.brand.b - 1 && Math.abs((s.lang.t + s.lang.b) - (s.toggle.box.t + s.toggle.box.b)) <= 4 && s.toggle.box.l > s.lang.r)
        : (s.header.h <= 68 && s.brand.r <= s.lang.l && s.lang.r <= s.toggle.box.l && s.toggle.box.r <= s.iw),
      JSON.stringify({ h: s.header.h, brand: s.brand, lang: s.lang, toggle: s.toggle.box }));
  }
}

/** 窄畫面的選單：展開後八項、兩欄、每項一行加一條細線；Esc／點外面／再按一次／焦點離開都會收起；不是 modal。
    opts.outsideX：「點選單外面」那一步點在哪個 x（沒有指定就是畫面中間，首頁與遊戲頁照舊）。
    視訊回憶頁的畫面中間是照片，點下去會打開放大檢視，所以那一頁點在左邊的留白。 */
async function checkMenu(env, page, where, width, lang, opts = {}) {
  const { ok } = env;
  const tag = `${where} @${width} (${lang})`;
  const toggle = page.locator('#site-menu-toggle');
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));

  await toggle.click();
  await page.waitForTimeout(250);
  let s = await headerState(page);
  const shown = visibleLinks(s);
  const lefts = Array.from(new Set(shown.map((l) => Math.round(l.box.l)))).sort((a, b) => a - b);
  const tops = Array.from(new Set(shown.map((l) => Math.round(l.box.t)))).sort((a, b) => a - b);
  ok(`menu: opens below the header with aria-expanded="true" ${tag}`, s.toggle.expanded === 'true' && s.list.visible && s.list.box.t >= s.header.b - 1 && s.list.box.l === 0 && Math.abs(s.list.box.r - s.iw) <= 1, JSON.stringify({ expanded: s.toggle.expanded, list: s.list.box, header: s.header.b }));
  ok(`menu: all eight items are visible in two columns of four, one line each, inside the viewport ${tag}`, shown.length === 8 && lefts.length === 2 && tops.length === 4 && shown.every((l) => l.oneLine && l.box.l >= 0 && l.box.r <= s.iw && l.box.b <= 812), JSON.stringify({ shown: shown.length, lefts, tops, wrapped: shown.filter((l) => !l.oneLine).map((l) => l.text) }));
  ok(`menu: reading order goes down the left column, then the right ${tag}`, shown.slice(0, 4).every((l) => Math.round(l.box.l) === lefts[0]) && shown.slice(4).every((l) => Math.round(l.box.l) === lefts[1]) && shown[0].box.t < shown[1].box.t && Math.round(shown[4].box.t) === Math.round(shown[0].box.t), JSON.stringify(shown.map((l) => [l.text, l.box.l, l.box.t])));
  ok(`menu: every item is a row with a hairline below, at least 44px tall and 14px text ${tag}`, shown.every((l) => l.lineBelow >= 1 && l.box.h >= 44 && l.fontSize >= 14), JSON.stringify(shown.map((l) => [l.lineBelow, l.box.h, l.fontSize]).slice(0, 2)));
  ok(`menu: opening is not a modal — no scroll lock, focus stays on the button, no dialog ${tag}`, s.bodyOverflow !== 'hidden' && s.htmlOverflow !== 'hidden' && s.toggle.focused && !s.dialogOpen && !s.ariaModal, JSON.stringify({ body: s.bodyOverflow, focused: s.toggle.focused }));
  ok(`menu: the only motion is a fade of 150ms or less ${tag}`, s.list.duration <= 0.15, JSON.stringify({ name: s.list.animation, duration: s.list.duration }));
  ok(`menu: no horizontal scrollbar while open ${tag}`, s.sw <= s.iw, JSON.stringify({ sw: s.sw, iw: s.iw }));

  // Esc：收起，焦點回到按鈕
  await page.keyboard.press('Tab');   // 按鈕 → 第一個項目（鍵盤順序自然）
  const firstFocus = await page.evaluate(() => (document.activeElement ? document.activeElement.getAttribute('data-ui') : null));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  s = await headerState(page);
  ok(`menu: Tab goes from the button to the first item; Esc closes and returns focus to the button ${tag}`, firstFocus === ITEMS[0][0] && s.toggle.expanded === 'false' && !s.list.visible && s.toggle.focused, JSON.stringify({ firstFocus, expanded: s.toggle.expanded, focused: s.toggle.focused }));

  // 再按一次按鈕（鍵盤 Enter）：展開 → 收起，焦點留在按鈕
  await page.keyboard.press('Enter');
  await page.waitForTimeout(100);
  const reopened = (await headerState(page)).toggle.expanded;
  await page.keyboard.press('Enter');
  await page.waitForTimeout(100);
  s = await headerState(page);
  ok(`menu: the button toggles with the keyboard and keeps focus ${tag}`, reopened === 'true' && s.toggle.expanded === 'false' && s.toggle.focused, JSON.stringify({ reopened, expanded: s.toggle.expanded, focused: s.toggle.focused }));

  // 點選單外面：收起
  await toggle.click();
  await page.waitForTimeout(200);
  const listBottom = (await headerState(page)).list.box.b;
  const outside = { x: opts.outsideX === undefined ? Math.round(width / 2) : opts.outsideX, y: Math.min(listBottom + 80, 780) };
  // 指定了位置的頁面：先確認那一點底下不是連結或按鈕，點完也沒有打開別的東西（否則後面的檢查量到的不是選單）
  const plain = opts.outsideX === undefined ? true : await page.evaluate(([x, y]) => { const hit = document.elementFromPoint(x, y); return !!hit && !hit.closest('a, button, summary, input, select, textarea, dialog'); }, [outside.x, outside.y]);
  await page.mouse.click(outside.x, outside.y);
  await page.waitForTimeout(150);
  s = await headerState(page);
  ok(`menu: a click outside closes it ${tag}`, s.toggle.expanded === 'false' && !s.list.visible && plain && (opts.outsideX === undefined || !s.dialogOpen), JSON.stringify({ expanded: s.toggle.expanded, listBottom, outside, plain, dialog: s.dialogOpen }));

  // 鍵盤焦點走出選單（最後一項再按 Tab）：收起
  await toggle.focus();
  await page.keyboard.press('Enter');
  for (let i = 0; i < 9; i++) await page.keyboard.press('Tab');
  await page.waitForTimeout(150);
  s = await headerState(page);
  ok(`menu: tabbing past the last item closes it, so focus is never under the panel ${tag}`, s.toggle.expanded === 'false' && !s.activeInMenu && !s.toggle.focused, JSON.stringify({ expanded: s.toggle.expanded, active: s.activeId }));

  // 展開時仍然可以捲動頁面
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await toggle.click();
  await page.mouse.move(Math.round(width / 2), 700);
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(500);
  s = await headerState(page);
  ok(`menu: the page still scrolls while the menu is open ${tag}`, s.scrollY > 100 && s.toggle.expanded === 'true', JSON.stringify({ scrollY: s.scrollY, expanded: s.toggle.expanded }));
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(200);
}

async function runAxe(env, page, name) {
  if (!env.axeSource) { env.report.warn.push('axe-core not installed: ' + name); return; }
  await page.evaluate(env.axeSource);
  const res = await page.evaluate(async (tags) => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: tags } });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, target: v.nodes[0] && v.nodes[0].target }));
  }, AXE_TAGS);
  env.report.info['axe ' + name] = res;
  env.ok(`axe: no violations of any impact (${name})`, res.length === 0, JSON.stringify(res));
}

/** 沒有 JavaScript：導覽與選單鈕都不顯示。各區塊的內容要靠 JavaScript 填入，留著連結點了也沒有東西（和加上選單之前的作法相同） */
async function checkNoJs(env, url, where) {
  for (const width of [320, 375, 768, 1280]) {
    const { context, page } = await open(env, url, { width, javaScriptEnabled: false });
    await page.waitForTimeout(300);
    const s = await headerState(page);
    const shown = visibleLinks(s);
    env.ok(`nav: without JavaScript neither the navigation nor the menu button is shown ${where} @${width}`,
      shown.length === 0 && !s.toggle.visible && s.sw <= s.iw,
      JSON.stringify({ shown: shown.length, toggle: s.toggle.visible, sw: s.sw, iw: s.iw }));
    if (width === 375 || width === 1280) await page.screenshot({ path: path.join(env.outDir, `nav-nojs-${where}-${width}.png`) });
    await context.close();
  }
}

/** 等頁面的捲動真的停下來：scrollY 連續 400ms 沒有變。
    頁面有平滑捲動（html { scroll-behavior: smooth }），固定等幾百毫秒會量到捲到一半的位置。 */
function scrollSettled(page) {
  return page.evaluate(() => new Promise((resolve) => {
    let last = window.scrollY;
    let since = performance.now();
    const tick = () => {
      const now = performance.now();
      if (window.scrollY !== last) { last = window.scrollY; since = now; }
      if (now - since >= 400) { resolve(); } else { requestAnimationFrame(tick); }
    };
    requestAnimationFrame(tick);
  }));
}

/** 有鍵盤焦點的那個元件現在的樣子：連同焦點框是不是整個在視窗裡、有沒有被別的東西蓋住 */
function focusState(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const focusVisible = el.matches(':focus-visible');
    const ring = focusVisible && cs.outlineStyle !== 'none' ? parseFloat(cs.outlineWidth) + Math.max(0, parseFloat(cs.outlineOffset) || 0) : 0;
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    const header = document.querySelector('.site-header').getBoundingClientRect();
    const round1 = (n) => Math.round(n * 10) / 10;
    return {
      brand: el.classList.contains('brand'), lang: el.getAttribute('data-lang'), focusVisible, ring,
      top: round1(b.top), bottom: round1(b.bottom), left: round1(b.left), right: round1(b.right),
      whole: b.width > 0 && b.height > 0 && b.top - ring >= -0.5 && b.left - ring >= -0.5 && b.bottom + ring <= window.innerHeight + 0.5 && b.right + ring <= window.innerWidth + 0.5,
      onTop: !!hit && (hit === el || el.contains(hit)),
      scrollY: Math.round(window.scrollY), headerTop: round1(header.top), headerBottom: round1(header.bottom), vh: window.innerHeight,
    };
  });
}

/** 捲動之後用鍵盤往回（Shift+Tab）把焦點移到頁首的字標：焦點要看得見（連同焦點框整個在視窗裡、沒有被蓋住）。
    374px 以下頁首是兩列，字標那一列平常會捲走，是最容易出錯的寬度；375px 是對照。
    opts.ready(page)：等這一頁的內容就緒。
    opts.expect(width)：這一頁在這個寬度應該留在原地（'stay'）還是回到最上面（'top'）；不檢查就回傳 null。
    opts.fixed：這一頁的頁首固定在上方（焦點離開字標之後，兩列的頁首要回到只固定下面那一列）。 */
async function checkBrandFocus(env, url, where, opts = {}) {
  const { ok } = env;
  for (const [width, height] of [[280, 653], [320, 568], [320, 256], [360, 740], [374, 700], [375, 667]]) {
    const { context, page } = await open(env, url, { width, height });
    if (opts.ready) await opts.ready(page);
    const tag = `${where} @${width}x${height}`;
    // 先捲到下面（字標那一列已經在視窗上方），再從第一顆語言鈕出發：往回的下一個就是字標
    await page.evaluate(() => window.scrollTo({ top: Math.min(1200, document.documentElement.scrollHeight - window.innerHeight), behavior: 'instant' }));
    await scrollSettled(page);
    const before = await page.evaluate(() => Math.round(window.scrollY));
    await page.evaluate(() => document.querySelector('.lang-switch__btn').focus({ preventScroll: true }));
    await page.keyboard.press('Shift+Tab');
    await scrollSettled(page);
    const f = await focusState(page);
    ok(`nav: Shift+Tab back to the brand keeps the keyboard focus visible (whole focus ring inside the viewport, not covered) ${tag}`,
      before >= 200 && f.brand && f.focusVisible && f.ring >= 2 && f.whole && f.onTop, JSON.stringify(Object.assign({ before }, f)));
    const want = opts.expect ? opts.expect(width) : null;
    if (want === 'stay') ok(`nav: showing the brand does not move the page ${tag}`, f.scrollY === before, JSON.stringify({ before, scrollY: f.scrollY }));
    if (want === 'top') ok(`nav: the page goes back to the top to show the brand ${tag}`, f.scrollY === 0, JSON.stringify({ before, scrollY: f.scrollY }));
    // 往前一步回到語言鈕：看得見；頁首固定的頁面，兩列的頁首回到只固定下面那一列
    await page.keyboard.press('Tab');
    await scrollSettled(page);
    const g = await focusState(page);
    const secondRowOnly = opts.fixed && width < TWO_ROWS && g.scrollY > 200;
    ok(`nav: the next Tab reaches the language button, in view${opts.fixed && width < TWO_ROWS ? '; a scrolled two-row header shows only its second row again' : ''} ${tag}`,
      g.lang === 'ja' && g.top >= 0 && g.bottom <= g.vh && (!secondRowOnly || (g.headerTop < 0 && g.headerBottom <= 60)), JSON.stringify(g));
    await context.close();
  }
}

/* =====================================================================
   首頁
   ===================================================================== */
async function home(env) {
  const { ok } = env;
  const url = env.baseUrl;
  const hrefs = ITEMS.map((i) => i[1]);

  // ---- 1. 六種寬度、兩種語言：頁首的版面；窄畫面的選單 ----
  for (const width of WIDTHS.concat([1024, 1100])) {
    const { context, page } = await open(env, url, { width });
    for (const lang of ['ja', 'zh']) {
      if (lang === 'zh') await setLang(page, 'zh');
      const s = await headerState(page);
      checkHeaderLayout(env, s, 'home', width, lang, hrefs);
      ok(`nav: the brand links to the top of the home page; no item is marked current at the top home @${width} (${lang})`, s.brandHref === '#top' && s.links.every((l) => l.current === null), JSON.stringify({ brand: s.brandHref, current: s.links.filter((l) => l.current).map((l) => l.text) }));
      if (width < DESKTOP) await checkMenu(env, page, 'home', width, lang);
    }
    await clean(env, page, `nav home @${width}`);
    await context.close();
  }

  // ---- 2. 窄畫面：選了頁內項目會收起、捲到該區塊、焦點移過去；「目前所在區塊」在選單裡有標示 ----
  for (const width of [320, 375, 768, 1024]) {
    const { context, page } = await open(env, url, { width, reducedMotion: 'reduce' });
    await page.click('#site-menu-toggle');
    await page.click('#site-menu a[href="#timeline"]');
    await page.waitForTimeout(700);
    const jump = await page.evaluate(() => {
      const sec = document.getElementById('timeline'); const b = sec.getBoundingClientRect();
      const header = document.querySelector('.site-header').getBoundingClientRect();
      const title = document.getElementById('timeline-title').getBoundingClientRect();
      return { hash: location.hash, top: Math.round(b.top), headerBottom: Math.round(header.bottom), titleTop: Math.round(title.top), active: document.activeElement.id, outline: getComputedStyle(sec).outlineStyle, expanded: document.getElementById('site-menu-toggle').getAttribute('aria-expanded'), vh: window.innerHeight };
    });
    ok(`menu: choosing an in-page item closes the menu, scrolls to the section below the header and moves focus there @${width}`,
      jump.hash === '#timeline' && jump.expanded === 'false' && jump.active === 'timeline' && jump.outline === 'none' && jump.top >= jump.headerBottom - 1 && jump.top < jump.vh * 0.4 && jump.titleTop >= jump.headerBottom,
      JSON.stringify(jump));
    await page.keyboard.press('Tab');
    const next = await page.evaluate(() => !!document.activeElement.closest('#timeline'));
    ok(`menu: after choosing an item the next Tab lands inside that section @${width}`, next, String(next));
    // 捲進區塊裡，再打開選單：那一項有標示（aria-current、強調色、粗體、下面的線換成強調色）
    await page.evaluate(() => window.scrollBy({ top: 300, behavior: 'instant' }));
    await page.waitForTimeout(500);
    await page.click('#site-menu-toggle');
    await page.waitForTimeout(200);
    const s = await headerState(page);
    const cur = s.links.filter((l) => l.current);
    const other = s.links.find((l) => !l.current);
    ok(`menu: the current section is marked in the open menu (aria-current, accent colour, bold, accent rule) @${width}`,
      cur.length === 1 && cur[0].key === 'navTimeline' && cur[0].current === 'true' && cur[0].visible && Number(cur[0].weight) >= 600 && cur[0].color !== other.color && cur[0].lineColor === cur[0].color && cur[0].lineBelow >= 2,
      JSON.stringify({ cur: cur.map((l) => [l.key, l.current, l.weight, l.color, l.lineColor, l.lineBelow]), other: other.color }));
    if (width === 375) await page.screenshot({ path: path.join(env.outDir, 'nav-menu-current-375.png') });
    // 「ゲーム」是一般連結：連到 games.html
    await page.click('#site-menu a[href="games.html"]');
    await page.waitForURL(/games\.html$/, { timeout: 8000 }).catch(() => {});
    ok(`menu: the games item is an ordinary link to games.html @${width}`, /games\.html$/.test(page.url()), page.url());
    await context.close();
  }

  // ---- 3. 捲動後頁首固定的方式；語言鈕按下時頁面不會跳回頂端 ----
  for (const [width, height] of [[320, 568], [375, 667], [390, 844], [768, 1024]]) {
    const { context, page } = await open(env, url, { width, height, hasTouch: true });
    await page.evaluate(() => window.scrollTo({ top: 1500, behavior: 'instant' }));
    await page.waitForTimeout(400);
    let s = await headerState(page);
    const inView = (b) => b.t >= 0 && b.b <= height;
    if (width < TWO_ROWS) ok(`nav: after scrolling only the second row (language + menu button) stays fixed @${width}`, s.header.t < 0 && s.header.b <= 60 && inView(s.toggle.box) && inView(s.lang) && s.brand.b <= 2, JSON.stringify({ header: s.header, toggle: s.toggle.box, brand: s.brand }));
    else ok(`nav: after scrolling the one-row header stays fixed at the top @${width}`, s.headerPosition === 'sticky' && s.header.t === 0 && s.header.h <= 68 && inView(s.toggle.box) && inView(s.brand) && inView(s.lang), JSON.stringify({ header: s.header, pos: s.headerPosition }));
    await page.waitForTimeout(600);   // 上方延遲載入的照片排好之後再量
    const before = (await headerState(page)).scrollY;
    await page.click('#site-menu-toggle');
    await page.waitForTimeout(200);
    s = await headerState(page);
    ok(`menu: opens right under the fixed header when the page is scrolled, without moving the page @${width}`, s.toggle.expanded === 'true' && visibleLinks(s).length === 8 && Math.abs(s.list.box.t - s.header.b) <= 1.5 && before > 1000 && s.scrollY === before && visibleLinks(s).every((l) => l.box.b <= height), JSON.stringify({ list: s.list.box, header: s.header.b, before, scrollY: s.scrollY }));
    await page.keyboard.press('Escape');
    await setLang(page, 'zh');
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => Math.round(window.scrollY));
    ok(`nav: switching language from the fixed header does not jump back to the top @${width}`, after > 600, String(after));
    await context.close();
  }

  // ---- 3b. 捲動後用鍵盤往回移到字標：焦點看得見（374px 以下頁面會捲回最上面，app.js 的 revealHeader；375px 以上字標本來就在畫面上，頁面不動） ----
  await checkBrandFocus(env, url, 'home', { expect: (width) => (width < TWO_ROWS ? 'top' : 'stay'), fixed: true });

  // ---- 4. 很矮的視窗（放大 400% 的 320×256、橫向手機）：選單自己可以捲，最後一項也碰得到 ----
  for (const [width, height] of [[320, 256], [667, 375]]) {
    const { context, page } = await open(env, url, { width, height });
    await page.click('#site-menu-toggle');
    await page.waitForTimeout(200);
    await page.evaluate(() => document.querySelector('#site-menu li:last-child a').focus());
    await page.waitForTimeout(200);
    const r = await page.evaluate(() => { const a = document.querySelector('#site-menu li:last-child a').getBoundingClientRect(); const l = document.getElementById('site-menu'); return { top: Math.round(a.top), bottom: Math.round(a.bottom), vh: window.innerHeight, sw: document.documentElement.scrollWidth, iw: window.innerWidth, listBottom: Math.round(l.getBoundingClientRect().bottom) }; });
    ok(`menu: in a short viewport every item can still be reached (the panel scrolls inside itself) @${width}x${height}`, r.top >= 0 && r.bottom <= r.vh && r.listBottom <= r.vh + 20 && r.sw <= r.iw, JSON.stringify(r));
    await context.close();
  }

  // ---- 5. 視窗從窄變寬、再變窄：選單收起，桌機那一列正常 ----
  {
    const { context, page } = await open(env, url, { width: 768, height: 900 });
    await page.click('#site-menu-toggle');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(300);
    let s = await headerState(page);
    const rows = new Set(visibleLinks(s).map((l) => Math.round(l.box.t))).size;
    ok('nav: widening the window with the menu open closes it and shows the one-row navigation', s.toggle.expanded === 'false' && !s.toggle.visible && visibleLinks(s).length === 8 && rows === 1 && s.list.position === 'static' && s.header.h <= 68, JSON.stringify({ expanded: s.toggle.expanded, rows, pos: s.list.position, h: s.header.h }));
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(300);
    s = await headerState(page);
    ok('nav: narrowing it again shows the menu button, collapsed', s.toggle.visible && s.toggle.expanded === 'false' && !s.list.visible && s.sw <= s.iw, JSON.stringify({ toggle: s.toggle.visible, expanded: s.toggle.expanded, list: s.list.visible }));
    // 手機轉成橫向（667×375）
    await page.click('#site-menu-toggle');
    await page.setViewportSize({ width: 667, height: 375 });
    await page.waitForTimeout(300);
    s = await headerState(page);
    ok('menu: rotating a phone keeps the layout intact (no overflow, header one row)', s.sw <= s.iw && s.header.h <= 68 && s.toggle.visible, JSON.stringify({ sw: s.sw, iw: s.iw, h: s.header.h, expanded: s.toggle.expanded }));
    await context.close();
  }

  // ---- 6. 桌機：「目前所在區塊」的標示；點項目後焦點移到區塊 ----
  for (const width of [1100, 1280, 1440]) {
    const { context, page } = await open(env, url, { width, reducedMotion: 'reduce' });
    const seen = [];
    for (const [key, href] of ITEMS.filter((i) => i[1].startsWith('#'))) {
      // 「目前所在」的判定線在視窗高度 40% 的地方（app.js 的 rootMargin）：把區塊的中間（很長的區塊取上緣往下 200px）捲到那條線上
      await page.evaluate((sel) => { const el = document.querySelector(sel); const b = el.getBoundingClientRect(); window.scrollTo({ top: b.top + window.scrollY + Math.min(b.height / 2, 200) - window.innerHeight * 0.4, behavior: 'instant' }); }, href);
      await page.waitForTimeout(350);
      const s = await headerState(page);
      const cur = s.links.filter((l) => l.current);
      seen.push({ key, cur: cur.map((l) => l.key + '=' + l.current), pill: cur.length === 1 && cur[0].bg !== 'rgba(0, 0, 0, 0)' && cur[0].bg !== s.links.find((l) => !l.current).bg });
    }
    ok(`nav: scrolling marks the section in view, one at a time, as a pill @${width}`, seen.every((x) => x.cur.length === 1 && x.cur[0] === x.key + '=true' && x.pill), JSON.stringify(seen.filter((x) => !(x.cur.length === 1 && x.cur[0] === x.key + '=true' && x.pill))));
    await page.evaluate(() => { const el = document.querySelector('#news'); window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 200, behavior: 'instant' }); });
    await page.waitForTimeout(400);
    const atNews = (await headerState(page)).links.filter((l) => l.current).map((l) => l.key);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForTimeout(400);
    const atTop = (await headerState(page)).links.filter((l) => l.current).map((l) => l.key);
    ok(`nav: nothing is marked in the hero or the news block; the games item is never marked on the home page @${width}`, atNews.length === 0 && atTop.length === 0 && seen.every((x) => !x.cur.some((c) => c.startsWith('navGames'))), JSON.stringify({ atNews, atTop }));
    await page.click('#site-menu a[href="#works"]');
    await page.waitForTimeout(600);
    const jump = await page.evaluate(() => { const sec = document.getElementById('works'); return { active: document.activeElement.id, top: Math.round(sec.getBoundingClientRect().top), header: Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom) }; });
    ok(`nav: clicking a desktop item scrolls to the section and moves focus there @${width}`, jump.active === 'works' && jump.top >= jump.header - 1 && jump.top < 200, JSON.stringify(jump));
    if (width === 1280) await page.locator('.site-header').screenshot({ path: path.join(env.outDir, 'nav-desktop-current-1280.png') });
    await context.close();
  }

  // ---- 7. 減少動態效果：選單沒有淡入 ----
  {
    const { context, page } = await open(env, url, { width: 375, reducedMotion: 'reduce' });
    await page.click('#site-menu-toggle');
    const s = await headerState(page);
    ok('menu: with reduced motion the menu appears without any animation', s.list.visible && s.list.animation === 'none', JSON.stringify(s.list));
    await context.close();
  }

  // ---- 8. 最新消息 ----
  const expected = DATA.news.map((item, index) => ({ item, index })).sort((a, b) => (a.item.date < b.item.date ? 1 : (a.item.date > b.item.date ? -1 : a.index - b.index))).slice(0, DATA.site.newsCount).map((x) => x.item);
  const fmt = (d, lang) => { const [y, m, da] = d.split('-').map(Number); return lang === 'zh' ? `${y} 年 ${m} 月 ${da} 日` : `${y}年${m}月${da}日`; };
  const srcName = (id, lang) => { const n = DATA.sources[id].name; return typeof n === 'string' ? n : n[lang]; };
  const newsState = (page) => page.evaluate(() => {
    const txt = (el) => (el ? el.textContent.trim() : '');
    const own = (el) => Array.from(el.childNodes).filter((n) => n.nodeType === 3 || !n.classList || !n.classList.contains('visually-hidden')).map((n) => n.textContent).join('').trim();
    const box = document.getElementById('news');
    const vw = document.documentElement.clientWidth;
    const main = Array.from(document.querySelectorAll('main > section')).map((s) => s.id);
    const items = Array.from(box.querySelectorAll('#news-list > li'));
    const fancy = Array.from(box.querySelectorAll('#news-list, #news-list *')).filter((n) => { if (n.closest('.visually-hidden')) return false; const cs = getComputedStyle(n); return parseFloat(cs.borderTopLeftRadius) > 0 || cs.boxShadow !== 'none' || cs.backgroundImage !== 'none' || cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.animationName !== 'none'; }).map((n) => n.className);
    return {
      hidden: box.hidden, order: main.slice(0, 3), title: txt(box.querySelector('h2')), lead: txt(box.querySelector('.section__lead')), headings: box.querySelectorAll('h1, h2, h3, h4, h5, h6').length,
      listTag: document.getElementById('news-list').tagName, role: document.getElementById('news-list').getAttribute('role'),
      items: items.map((li) => {
        const time = li.querySelector('time');
        return {
          datetime: time ? time.getAttribute('datetime') : null, date: txt(time), nums: time ? getComputedStyle(time).fontVariantNumeric : '', dateLeft: time ? Math.round(time.getBoundingClientRect().left) : null,
          text: txt(li.querySelector('.news__text')), line: parseFloat(getComputedStyle(li).borderBottomWidth),
          links: Array.from(li.querySelectorAll('a')).map((a) => ({ href: a.getAttribute('href'), text: own(a), target: a.target, rel: a.rel, hint: txt(a.querySelector('.visually-hidden')), h: Math.round(a.getBoundingClientRect().height) })),
        };
      }),
      fancy, media: box.querySelectorAll('img, picture, svg, iframe, video, canvas').length,
      newLabels: /\bNEW\b|新着|最新！/.test(document.getElementById('news-list').textContent),
      out: Array.from(box.querySelectorAll('*')).filter((n) => !n.closest('.visually-hidden')).filter((n) => { const b = n.getBoundingClientRect(); return b.width > 0 && (b.right > vw + 0.5 || b.left < -0.5); }).length,
      sw: document.documentElement.scrollWidth, vw,
      inNav: document.querySelectorAll('.site-nav a[href*="news"]').length,
      headBox: (() => { const h = box.querySelector('.section__head').getBoundingClientRect(); const l = document.getElementById('news-list').getBoundingClientRect(); return { headRight: Math.round(h.right), headBottom: Math.round(h.bottom), listLeft: Math.round(l.left), listTop: Math.round(l.top) }; })(),
    };
  });
  const checkNews = (n, lang, tag, want) => {
    ok(`news: the block sits right after the hero and before the profile, titled and introduced ${tag}`, !n.hidden && n.order.join() === 'top,news,profile' && n.title === UI.newsTitle[lang] && n.lead === UI.newsLead[lang] && n.headings === 1 && n.inNav === 0, JSON.stringify({ order: n.order, title: n.title, lead: n.lead, inNav: n.inNav }));
    ok(`news: shows the latest ${want.length} items, newest first, as a list ${tag}`, n.items.length === want.length && n.items.length === Math.min(DATA.site.newsCount, DATA.news.length + 9) && n.listTag === 'OL' && n.role === 'list' && n.items.map((i) => i.datetime).join() === want.map((w) => w.date).join() && n.items.map((i) => i.datetime).join() === n.items.map((i) => i.datetime).slice().sort().reverse().join(), JSON.stringify(n.items.map((i) => i.datetime)));
    ok(`news: every item shows its date in the site's format with tabular figures and the sentence from data.js ${tag}`, n.items.every((i, k) => i.date === fmt(want[k].date, lang) && /tabular-nums/.test(i.nums) && i.text === want[k].text[lang]), JSON.stringify(n.items.map((i) => [i.date, i.nums, i.text.slice(0, 16)])));
    ok(`news: every item links to its source by name (https, new tab, rel, screen-reader hint, easy to tap) ${tag}`, n.items.every((i, k) => i.links.length === want[k].sources.length && i.links.length >= 1 && i.links.every((l, j) => l.href === DATA.sources[want[k].sources[j]].url && /^https:\/\//.test(l.href) && l.text === srcName(want[k].sources[j], lang) && l.target === '_blank' && /\bnoopener\b/.test(l.rel) && /\bnoreferrer\b/.test(l.rel) && l.hint.length > 6 && l.h >= 24)), JSON.stringify(n.items.map((i) => i.links)));
    ok(`news: rows are separated by hairlines only — no cards, badges, fills, shadows, images or "NEW" labels ${tag}`, n.items.every((i) => i.line >= 1) && n.fancy.length === 0 && n.media === 0 && !n.newLabels, JSON.stringify({ fancy: n.fancy.slice(0, 4), media: n.media, lines: n.items.map((i) => i.line) }));
    ok(`news: nothing sticks out of the viewport ${tag}`, n.out === 0 && n.sw <= n.vw, JSON.stringify({ out: n.out, sw: n.sw, vw: n.vw }));
  };
  for (const width of WIDTHS) {
    const { context, page } = await open(env, url, { width });
    for (const lang of ['ja', 'zh']) {
      if (lang === 'zh') await setLang(page, 'zh');
      const n = await newsState(page);
      const tag = `@${width} (${lang})`;
      checkNews(n, lang, tag, expected);
      if (width >= 1100) ok(`news: heading on the left, list on the right like the other sections ${tag}`, n.headBox.headRight <= n.headBox.listLeft && Math.abs(n.headBox.listTop - (n.headBox.headBottom - 1)) < 400, JSON.stringify(n.headBox));
      else ok(`news: heading above the list ${tag}`, n.headBox.headBottom <= n.headBox.listTop, JSON.stringify(n.headBox));
      if (width >= 600) ok(`news: dates line up in one column ${tag}`, new Set(n.items.map((i) => i.dateLeft)).size === 1, JSON.stringify(n.items.map((i) => i.dateLeft)));
    }
    // 切回日文：文字與日期格式都換回來
    const zh = await newsState(page);
    await setLang(page, 'ja');
    const ja = await newsState(page);
    ok(`news: switching language changes the title, lead, dates, sentences and source names @${width}`, ja.title !== zh.title && ja.lead !== zh.lead && ja.items.every((i, k) => i.date !== zh.items[k].date && i.text !== zh.items[k].text && i.links[0].text !== zh.items[k].links[0].text && i.links[0].href === zh.items[k].links[0].href), JSON.stringify({ ja: ja.items[0], zh: zh.items[0] }));
    if (width === 375 || width === 1280) { await page.locator('#news').scrollIntoViewIfNeeded(); await page.locator('#news').screenshot({ path: path.join(env.outDir, `news-ja-${width}.png`) }); }
    await clean(env, page, `news @${width}`);
    await context.close();
  }
  {
    // 在 data.js 加一筆比較新的（放在陣列最後面）：自動排到最上面，仍然只顯示 site.newsCount 則
    const extra = { date: '2027-01-15', text: { ja: 'QA用の新しいお知らせです。', zh: 'QA 用的新消息。' }, sources: ['niziu-official-profile'] };
    const route = (page) => page.route('**/data.js', async (r) => {
      const res = await r.fetch();
      await r.fulfill({ response: res, body: (await res.text()) + `\n;window.SITE_DATA.news.push(${JSON.stringify(extra)});` });
    });
    const { context, page } = await open(env, url, { width: 375, route });
    const n = await newsState(page);
    const want = [extra].concat(expected).slice(0, DATA.site.newsCount);
    ok('news: a newer item added at the end of data.js appears at the top; the count stays at site.newsCount', n.items.length === DATA.site.newsCount && n.items[0].datetime === extra.date && n.items[0].text === extra.text.ja && n.items[0].links[0].href === DATA.sources[extra.sources[0]].url && n.items.map((i) => i.datetime).join() === want.map((w) => w.date).join(), JSON.stringify(n.items.map((i) => [i.datetime, i.text.slice(0, 12)])));
    await context.close();
    // 設定值改成 2、或資料清空
    const route2 = (page) => page.route('**/data.js', async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, body: (await res.text()) + '\n;window.SITE_DATA.site.newsCount = 2;' }); });
    const two = await open(env, url, { width: 375, route: route2 });
    const n2 = await newsState(two.page);
    ok('news: site.newsCount decides how many items are shown', n2.items.length === 2 && n2.items.map((i) => i.datetime).join() === expected.slice(0, 2).map((w) => w.date).join(), JSON.stringify(n2.items.map((i) => i.datetime)));
    await two.context.close();
    const route3 = (page) => page.route('**/data.js', async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, body: (await res.text()) + '\n;window.SITE_DATA.news = [];' }); });
    const none = await open(env, url, { width: 375, route: route3 });
    const hidden = await none.page.evaluate(() => { const b = document.getElementById('news'); return { hidden: b.hidden, h: b.getBoundingClientRect().height }; });
    ok('news: with no items the whole block is hidden (no empty heading)', hidden.hidden && hidden.h === 0, JSON.stringify(hidden));
    await none.context.close();
  }
  {
    // 文字填入前先佔好高度：個人資料不會先出現在第一屏再被推下去（768×1024）
    const probe = () => { const b = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return Math.round(r.top); }; return { profileTop: b('#profile'), newsTop: b('#news'), vh: window.innerHeight }; };
    const states = {};
    for (const mode of ['skeleton', 'filled']) {
      const { context, page } = await open(env, url, { width: 768, height: 1024, reducedMotion: 'reduce', noWait: mode === 'skeleton', route: mode === 'skeleton' ? (p) => p.route('**/app.js', (r) => r.abort()) : null });
      await page.waitForTimeout(400);
      states[mode] = await page.evaluate(probe);
      await context.close();
    }
    ok('news: before the text is filled in, the profile is not in the first viewport and the news block keeps its place', states.skeleton.profileTop >= states.skeleton.vh && Math.abs(states.skeleton.newsTop - states.filled.newsTop) <= 2, JSON.stringify(states));
  }

  // ---- 9. axe：選單收起與展開、淺色與深色（整頁，任何等級都不能有） ----
  for (const scheme of ['light', 'dark']) {
    for (const width of [375, 1280]) {
      const { context, page } = await open(env, url, { width, colorScheme: scheme, bypassCSP: true, reducedMotion: 'reduce' });
      await page.waitForTimeout(300);
      await runAxe(env, page, `home, menu ${width < DESKTOP ? 'closed' : 'as a row'}, ${scheme} @${width}`);
      if (width < DESKTOP) {
        await page.click('#site-menu-toggle');
        await page.waitForTimeout(200);
        await runAxe(env, page, `home, menu open, ${scheme} @${width}`);
        await page.screenshot({ path: path.join(env.outDir, `nav-menu-open-${scheme}-${width}.png`) });
      }
      await context.close();
    }
  }

  // ---- 10. 沒有 JavaScript ----
  await checkNoJs(env, url, 'home');
}

/* =====================================================================
   遊戲頁
   ===================================================================== */
async function games(env) {
  const { ok } = env;
  const url = env.baseUrl + 'games.html';
  const hrefs = ITEMS.map((i) => (i[1].startsWith('#') ? 'index.html' + i[1] : i[1]));

  // 首頁的導覽（拿來比對兩頁是不是同一條）
  const homeNav = {};
  {
    const { context, page } = await open(env, env.baseUrl, { width: 1280 });
    for (const lang of ['ja', 'zh']) {
      if (lang === 'zh') await setLang(page, 'zh');
      const s = await headerState(page);
      homeNav[lang] = { texts: s.links.map((l) => l.text), keys: s.links.map((l) => l.key), firstLeft: s.links[0].box.l, lastRight: s.links[7].box.r, top: s.links[0].box.t, brand: s.brand, lang: s.lang, label: s.navLabel };
    }
    await context.close();
  }

  for (const width of WIDTHS.concat([1024, 1100])) {
    const { context, page } = await open(env, url, { width });
    for (const lang of ['ja', 'zh']) {
      if (lang === 'zh') await setLang(page, 'zh');
      const s = await headerState(page);
      checkHeaderLayout(env, s, 'games', width, lang, hrefs);
      ok(`nav: same items, order and texts as the home page games @${width} (${lang})`, s.links.map((l) => l.text).join('|') === homeNav[lang].texts.join('|') && s.links.map((l) => l.key).join() === homeNav[lang].keys.join(), JSON.stringify(s.links.map((l) => l.text)));
      const cur = s.links.filter((l) => l.current);
      ok(`nav: the games item is aria-current="page" and nothing else is marked games @${width} (${lang})`, cur.length === 1 && cur[0].key === 'navGames' && cur[0].current === 'page', JSON.stringify(cur.map((l) => [l.key, l.current])));
      ok(`nav: the brand links to the top of the home page; the header is not fixed on this page games @${width} (${lang})`, s.brandHref === 'index.html' && s.headerPosition !== 'sticky' && s.headerPosition !== 'fixed', JSON.stringify({ brand: s.brandHref, pos: s.headerPosition }));
      if (width === 1280) ok(`nav: the row sits in the same place as on the home page games @${width} (${lang})`, Math.abs(s.links[0].box.l - homeNav[lang].firstLeft) <= 1 && Math.abs(s.links[7].box.r - homeNav[lang].lastRight) <= 1 && Math.abs(s.links[0].box.t - homeNav[lang].top) <= 1 && Math.abs(s.brand.l - homeNav[lang].brand.l) <= 1 && Math.abs(s.lang.r - homeNav[lang].lang.r) <= 1, JSON.stringify({ games: [s.links[0].box.l, s.links[7].box.r, s.links[0].box.t], home: homeNav[lang] }));
      if (width >= DESKTOP) {
        const other = s.links.find((l) => !l.current);
        ok(`nav: the current page is shown as a pill games @${width} (${lang})`, cur.length === 1 && cur[0].bg !== 'rgba(0, 0, 0, 0)' && cur[0].bg !== other.bg && cur[0].color !== other.color, JSON.stringify({ bg: cur[0] && cur[0].bg, other: other.bg }));
      } else {
        await checkMenu(env, page, 'games', width, lang);
        await page.click('#site-menu-toggle');
        await page.waitForTimeout(200);
        const o = await headerState(page);
        const c = o.links.find((l) => l.current);
        const other = o.links.find((l) => !l.current);
        ok(`menu: the current page is marked in the open menu games @${width} (${lang})`, !!c && c.visible && Number(c.weight) >= 600 && c.color !== other.color && c.lineBelow >= 2, JSON.stringify(c && [c.weight, c.color, c.lineBelow]));
        await page.keyboard.press('Escape');
      }
    }
    // 牌的位置：頁首加了導覽之後，遊戲沒有被往下推太多（374px 以下頁首多一列；其餘和原本一樣是一列）
    const pos = await page.evaluate(() => ({ header: Math.round(document.querySelector('.site-header').getBoundingClientRect().height), h1Top: Math.round(document.querySelector('h1').getBoundingClientRect().top + window.scrollY), back: (document.querySelector('.games__back a') || { getAttribute: () => null }).getAttribute('href') }));
    ok(`nav: the header is no taller than ${width < TWO_ROWS ? '118px (two rows)' : '68px (one row, as before)'} so the cards keep their place games @${width}`, pos.header <= (width < TWO_ROWS ? 118 : 68), JSON.stringify(pos));
    ok(`nav: the "back to the top page" link is still there games @${width}`, pos.back === 'index.html', String(pos.back));
    await clean(env, page, `nav games @${width}`);
    await context.close();
  }

  // 連回首頁各區塊：每個連結都到 index.html 的那個區塊
  for (const width of [375, 1280]) {
    for (const [key, href] of ITEMS.filter((i) => i[1].startsWith('#'))) {
      const { context, page } = await open(env, url, { width, reducedMotion: 'reduce' });
      if (width < DESKTOP) await page.click('#site-menu-toggle');
      await page.click(`#site-menu a[data-ui="${key}"]`);
      await page.waitForFunction(() => /index\.html#/.test(location.href) && document.querySelectorAll('#gallery img').length >= 18, null, { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(900);
      const r = await page.evaluate((id) => { const sec = document.getElementById(id); if (!sec) return { url: location.href }; const b = sec.getBoundingClientRect(); return { url: location.href, top: Math.round(b.top), header: Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom), vh: window.innerHeight, expanded: document.getElementById('site-menu-toggle').getAttribute('aria-expanded') }; }, href.slice(1));
      ok(`nav: from the games page, "${UI[key].ja}" goes to index.html${href} and the section is at the top of the screen @${width}`, new RegExp('index\\.html' + href + '$').test(r.url) && r.top >= r.header - 2 && r.top < r.vh * 0.5 && r.expanded === 'false', JSON.stringify(r));
      await context.close();
    }
  }

  // 捲動後用鍵盤往回移到字標：這一頁的頁首不固定，瀏覽器自己會把頁面捲到看得見字標的位置
  await checkBrandFocus(env, url, 'games', { ready: (page) => page.waitForFunction(() => document.querySelectorAll('.memory-card').length > 0, null, { timeout: 10000 }) });

  // 視窗變寬：選單收起
  {
    const { context, page } = await open(env, url, { width: 375 });
    await page.click('#site-menu-toggle');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(300);
    const s = await headerState(page);
    ok('nav: widening the window with the menu open closes it (games)', s.toggle.expanded === 'false' && !s.toggle.visible && visibleLinks(s).length === 8 && s.header.h <= 68, JSON.stringify({ expanded: s.toggle.expanded, h: s.header.h }));
    await context.close();
  }

  // axe：選單收起與展開、淺色與深色
  for (const scheme of ['light', 'dark']) {
    for (const width of [375, 1280]) {
      const { context, page } = await open(env, url, { width, colorScheme: scheme, bypassCSP: true, reducedMotion: 'reduce' });
      await page.waitForFunction(() => document.querySelectorAll('.memory-card').length === 12, null, { timeout: 10000 });
      await runAxe(env, page, `games, menu ${width < DESKTOP ? 'closed' : 'as a row'}, ${scheme} @${width}`);
      if (width < DESKTOP) {
        await page.click('#site-menu-toggle');
        await page.waitForTimeout(200);
        await runAxe(env, page, `games, menu open, ${scheme} @${width}`);
        await page.screenshot({ path: path.join(env.outDir, `nav-menu-open-${scheme}-${width}.png`) });
      }
      await context.close();
    }
  }

  await checkNoJs(env, url, 'games');
}

/* =====================================================================
   視訊回憶頁
   ===================================================================== */
async function calls(env) {
  const { ok } = env;
  const url = env.baseUrl + 'calls.html';
  const hrefs = ITEMS.map((i) => (i[1].startsWith('#') ? 'index.html' + i[1] : i[1]));
  // 這一頁的照片格子由 calls.js 依資料畫出來：等它們出現再開始量
  const ready = (page) => page.waitForFunction(() => document.querySelectorAll('.calls-tile').length > 0, null, { timeout: 10000 });
  // 「點選單外面」點在左邊的留白：這一頁畫面中間是照片，點下去會打開放大檢視
  const menuOpts = { outsideX: 4 };

  // 首頁的導覽（拿來比對是不是同一條）
  const homeNav = {};
  {
    const { context, page } = await open(env, env.baseUrl, { width: 1280 });
    for (const lang of ['ja', 'zh']) {
      if (lang === 'zh') await setLang(page, 'zh');
      const s = await headerState(page);
      homeNav[lang] = { texts: s.links.map((l) => l.text), keys: s.links.map((l) => l.key), firstLeft: s.links[0].box.l, lastRight: s.links[7].box.r, top: s.links[0].box.t, brand: s.brand, lang: s.lang };
    }
    await context.close();
  }

  // ---- 1. 八種寬度、兩種語言：頁首和首頁是同一條；窄畫面的選單 ----
  for (const width of WIDTHS.concat([1024, 1100])) {
    const { context, page } = await open(env, url, { width });
    await ready(page);
    for (const lang of ['ja', 'zh']) {
      if (lang === 'zh') await setLang(page, 'zh');
      const s = await headerState(page);
      checkHeaderLayout(env, s, 'calls', width, lang, hrefs);
      ok(`nav: same items, order and texts as the home page calls @${width} (${lang})`, s.links.map((l) => l.text).join('|') === homeNav[lang].texts.join('|') && s.links.map((l) => l.key).join() === homeNav[lang].keys.join(), JSON.stringify(s.links.map((l) => l.text)));
      ok(`nav: no item is marked current (this page is not one of the eight) calls @${width} (${lang})`, s.links.every((l) => l.current === null), JSON.stringify(s.links.filter((l) => l.current).map((l) => [l.key, l.current])));
      ok(`nav: the brand links to the top of the home page; the header is fixed like on the home page calls @${width} (${lang})`, s.brandHref === 'index.html' && s.headerPosition === 'sticky', JSON.stringify({ brand: s.brandHref, pos: s.headerPosition }));
      if (width === 1280) ok(`nav: the row sits in the same place as on the home page calls @${width} (${lang})`, Math.abs(s.links[0].box.l - homeNav[lang].firstLeft) <= 1 && Math.abs(s.links[7].box.r - homeNav[lang].lastRight) <= 1 && Math.abs(s.links[0].box.t - homeNav[lang].top) <= 1 && Math.abs(s.brand.l - homeNav[lang].brand.l) <= 1 && Math.abs(s.lang.r - homeNav[lang].lang.r) <= 1, JSON.stringify({ calls: [s.links[0].box.l, s.links[7].box.r, s.links[0].box.t], home: homeNav[lang] }));
      if (width < DESKTOP) await checkMenu(env, page, 'calls', width, lang, menuOpts);
    }
    await clean(env, page, `nav calls @${width}`);
    await context.close();
  }

  // ---- 2. 捲動後頁首固定的方式和首頁相同；選單在捲動後的位置展開；切換語言不會跳回最上面 ----
  for (const [width, height] of [[320, 568], [375, 667], [390, 844], [768, 1024]]) {
    const { context, page } = await open(env, url, { width, height, hasTouch: true });
    await ready(page);
    await page.evaluate(() => window.scrollTo({ top: 1500, behavior: 'instant' }));
    await scrollSettled(page);
    let s = await headerState(page);
    const inView = (b) => b.t >= 0 && b.b <= height;
    if (width < TWO_ROWS) ok(`nav: after scrolling only the second row (language + menu button) stays fixed calls @${width}`, s.header.t < 0 && s.header.b <= 60 && inView(s.toggle.box) && inView(s.lang) && s.brand.b <= 2, JSON.stringify({ header: s.header, toggle: s.toggle.box, brand: s.brand }));
    else ok(`nav: after scrolling the one-row header stays fixed at the top calls @${width}`, s.headerPosition === 'sticky' && s.header.t === 0 && s.header.h <= 68 && inView(s.toggle.box) && inView(s.brand) && inView(s.lang), JSON.stringify({ header: s.header, pos: s.headerPosition }));
    const before = s.scrollY;
    await page.click('#site-menu-toggle');
    await page.waitForTimeout(200);
    s = await headerState(page);
    ok(`menu: opens right under the fixed header when the page is scrolled, without moving the page calls @${width}`, s.toggle.expanded === 'true' && visibleLinks(s).length === 8 && Math.abs(s.list.box.t - s.header.b) <= 1.5 && before > 1000 && s.scrollY === before && visibleLinks(s).every((l) => l.box.b <= height), JSON.stringify({ list: s.list.box, header: s.header.b, before, scrollY: s.scrollY }));
    await page.keyboard.press('Escape');
    await setLang(page, 'zh');
    await scrollSettled(page);
    const after = await page.evaluate(() => Math.round(window.scrollY));
    ok(`nav: switching language from the fixed header does not jump back to the top calls @${width}`, after > 600, String(after));
    await context.close();
  }

  // ---- 3. 捲動後用鍵盤往回移到字標：焦點看得見，頁面留在原地（calls.css：鍵盤焦點在字標上時整個頁首留在畫面上） ----
  await checkBrandFocus(env, url, 'calls', { ready, expect: () => 'stay', fixed: true });

  // ---- 4. 很矮的視窗（放大 400% 的 320×256、橫向手機）：選單自己可以捲，最後一項也碰得到 ----
  for (const [width, height] of [[320, 256], [667, 375]]) {
    const { context, page } = await open(env, url, { width, height });
    await ready(page);
    await page.click('#site-menu-toggle');
    await page.waitForTimeout(200);
    await page.evaluate(() => document.querySelector('#site-menu li:last-child a').focus());
    await page.waitForTimeout(200);
    const r = await page.evaluate(() => { const a = document.querySelector('#site-menu li:last-child a').getBoundingClientRect(); const l = document.getElementById('site-menu'); return { top: Math.round(a.top), bottom: Math.round(a.bottom), vh: window.innerHeight, sw: document.documentElement.scrollWidth, iw: window.innerWidth, listBottom: Math.round(l.getBoundingClientRect().bottom) }; });
    ok(`menu: in a short viewport every item can still be reached (the panel scrolls inside itself) calls @${width}x${height}`, r.top >= 0 && r.bottom <= r.vh && r.listBottom <= r.vh + 20 && r.sw <= r.iw, JSON.stringify(r));
    await context.close();
  }

  // ---- 5. 視窗變寬：選單收起 ----
  {
    const { context, page } = await open(env, url, { width: 375 });
    await ready(page);
    await page.click('#site-menu-toggle');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(300);
    const s = await headerState(page);
    ok('nav: widening the window with the menu open closes it (calls)', s.toggle.expanded === 'false' && !s.toggle.visible && visibleLinks(s).length === 8 && s.header.h <= 68, JSON.stringify({ expanded: s.toggle.expanded, h: s.header.h }));
    await context.close();
  }

  // ---- 6. 從這一頁出發：「フォト」回到首頁的相簿，「ゲーム」到遊戲頁（八項的 href 已經在上面逐項比過） ----
  for (const width of [375, 1280]) {
    {
      const { context, page } = await open(env, url, { width, reducedMotion: 'reduce' });
      await ready(page);
      if (width < DESKTOP) await page.click('#site-menu-toggle');
      await page.click('#site-menu a[data-ui="navGallery"]');
      await page.waitForFunction(() => /index\.html#gallery$/.test(location.href) && document.querySelectorAll('#gallery img').length >= 18, null, { timeout: 10000 }).catch(() => {});
      await scrollSettled(page);
      const r = await page.evaluate(() => { const sec = document.getElementById('gallery'); if (!sec) return { url: location.href }; const b = sec.getBoundingClientRect(); return { url: location.href, top: Math.round(b.top), header: Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom), vh: window.innerHeight, expanded: document.getElementById('site-menu-toggle').getAttribute('aria-expanded') }; });
      ok(`nav: from the calls page, "${UI.navGallery.ja}" goes to index.html#gallery and the section is at the top of the screen @${width}`, /index\.html#gallery$/.test(r.url) && r.top >= r.header - 2 && r.top < r.vh * 0.5 && r.expanded === 'false', JSON.stringify(r));
      await context.close();
    }
    {
      const { context, page } = await open(env, url, { width });
      await ready(page);
      if (width < DESKTOP) await page.click('#site-menu-toggle');
      await page.click('#site-menu a[href="games.html"]');
      await page.waitForURL(/games\.html$/, { timeout: 8000 }).catch(() => {});
      ok(`nav: from the calls page, the games item is an ordinary link to games.html @${width}`, /games\.html$/.test(page.url()), page.url());
      await context.close();
    }
  }

  // ---- 7. axe：選單展開時，淺色與深色（收起時的整頁已經在 qa-calls.js 的截圖那一節跑過） ----
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await open(env, url, { width: 375, colorScheme: scheme, bypassCSP: true, reducedMotion: 'reduce' });
    await ready(page);
    await page.click('#site-menu-toggle');
    await page.waitForTimeout(200);
    await runAxe(env, page, `calls, menu open, ${scheme} @375`);
    await page.screenshot({ path: path.join(env.outDir, `nav-menu-open-${scheme}-375.png`) });
    await context.close();
  }

  // ---- 8. 沒有 JavaScript ----
  await checkNoJs(env, url, 'calls');
}

module.exports = { home, games, calls, ITEMS };
