// 導覽與選單（index.html、games.html、calls.html 共用）的靜態檢查：node --test
// 三頁同一組八個項目、同樣的順序；HTML 裡的預設文字和 data.js 相同；選單鈕的寫法；
// 新的樣式沒有寫進私密區共用的規則；信頁沒有被動到。瀏覽器裡的行為由 scripts/qa.js、scripts/qa-games.js、scripts/qa-calls.js 檢查。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
global.window = global.window || {};
require(path.join(ROOT, 'data.js'));
const DATA = global.window.SITE_DATA;

// 八個項目，順序固定：[data.js 的 ui 代號, 首頁的 href]
const ITEMS = [
  ['navProfile', '#profile'],
  ['navBirthday', '#birthday'],
  ['navTimeline', '#timeline'],
  ['navWorks', '#works'],
  ['navGallery', '#gallery'],
  ['navGames', 'games.html'],
  ['navMessages', '#messages'],
  ['navAbout', '#about'],
];

/** 取出某一頁 <nav class="site-nav"> 裡的項目：[{ href, key, text, current }] */
function navOf(file) {
  const html = read(file);
  const navs = html.match(/<nav class="site-nav"[\s\S]*?<\/nav>/g) || [];
  assert.equal(navs.length, 1, `${file} 要有一個（而且只有一個）<nav class="site-nav">`);
  const items = [...navs[0].matchAll(/<li><a href="([^"]*)"((?: aria-current="[^"]*")?) data-ui="([^"]*)">([^<]*)<\/a><\/li>/g)]
    .map((m) => ({ href: m[1], current: (m[2].match(/aria-current="([^"]*)"/) || [])[1] || null, key: m[3], text: m[4] }));
  assert.equal(items.length, (navs[0].match(/<li>/g) || []).length, `${file}：每個 <li> 都是「連結＋data-ui＋預設文字」的寫法`);
  return { html, nav: navs[0], items };
}

test('導覽：三頁都是同一組八個項目、同樣的順序', () => {
  const index = navOf('index.html');
  assert.equal(index.items.length, 8);
  assert.deepEqual(index.items.map((i) => i.key), ITEMS.map((i) => i[0]));
  for (const file of ['games.html', 'calls.html']) {
    const other = navOf(file);
    assert.equal(other.items.length, 8, file);
    assert.deepEqual(other.items.map((i) => i.key), index.items.map((i) => i.key), `${file} 的項目與順序和首頁相同`);
    assert.deepEqual(other.items.map((i) => i.text), index.items.map((i) => i.text), `${file} 的預設文字和首頁相同`);
  }
});

test('導覽：首頁是頁內連結，遊戲頁與視訊回憶頁連回首頁的同一個區塊；「ゲーム」在三頁都連到 games.html', () => {
  const index = navOf('index.html');
  const games = navOf('games.html');
  const calls = navOf('calls.html');
  assert.deepEqual(index.items.map((i) => i.href), ITEMS.map((i) => i[1]));
  assert.deepEqual(games.items.map((i) => i.href), ITEMS.map((i) => (i[1].startsWith('#') ? 'index.html' + i[1] : i[1])));
  assert.deepEqual(calls.items.map((i) => i.href), games.items.map((i) => i.href), '視訊回憶頁的連結和遊戲頁相同');
  // 每個頁內連結的目標都存在，而且是可以接收焦點的區塊（點了之後焦點會移過去）
  for (const [, href] of ITEMS.filter((i) => i[1].startsWith('#'))) {
    assert.match(index.html, new RegExp(`<section id="${href.slice(1)}"[^>]*tabindex="-1"`), `index.html 找不到 ${href}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'games.html')));
  // 最新消息不在導覽裡
  assert.ok(!index.items.some((i) => /news/.test(i.href)) && !games.items.some((i) => /news/.test(i.href)) && !calls.items.some((i) => /news/.test(i.href)));
});

test('導覽：目前頁面的標示——遊戲頁的「ゲーム」是 aria-current="page"；首頁與視訊回憶頁的 HTML 裡沒有預設的標示', () => {
  const index = navOf('index.html');
  const games = navOf('games.html');
  const calls = navOf('calls.html');
  assert.deepEqual(index.items.filter((i) => i.current), [], '首頁的「目前所在區塊」由 app.js 依捲動位置標示');
  assert.deepEqual(games.items.filter((i) => i.current).map((i) => [i.key, i.current]), [['navGames', 'page']]);
  assert.deepEqual(calls.items.filter((i) => i.current), [], '視訊回憶頁不在八個項目裡，沒有任何一項標成目前的頁面');
});

test('導覽：HTML 裡的預設文字就是 data.js 的日文；名稱照需求（作品・雑誌、ゲーム 在 フォト 後面）', () => {
  const index = navOf('index.html');
  for (const item of index.items) {
    assert.ok(DATA.ui[item.key], `data.js 缺少 ui.${item.key}`);
    assert.equal(item.text, DATA.ui[item.key].ja, `index.html 的預設文字和 ui.${item.key}.ja 不同`);
    assert.ok(DATA.ui[item.key].zh.trim(), `ui.${item.key}.zh 是空的`);
  }
  assert.deepEqual(DATA.ui.navWorks, { ja: '作品・雑誌', zh: '作品與雜誌' });
  assert.deepEqual(DATA.ui.navGames, { ja: 'ゲーム', zh: '小遊戲' });
  assert.deepEqual(ITEMS.map((i) => DATA.ui[i[0]].ja), ['プロフィール', 'バースデー', 'ヒストリー', '作品・雑誌', 'フォト', 'ゲーム', 'メッセージ', 'このサイトについて']);
  assert.deepEqual(ITEMS.map((i) => DATA.ui[i[0]].zh), ['個人資料', '生日倒數', '年表', '作品與雜誌', '相簿', '小遊戲', '應援留言', '關於本站']);
  // data.js 裡 ui 的順序也一樣（方便之後對照）
  const keys = Object.keys(DATA.ui).filter((k) => ITEMS.some((i) => i[0] === k));
  assert.deepEqual(keys, ITEMS.map((i) => i[0]));
});

test('選單鈕：<button aria-expanded aria-controls>，有看得見的文字（メニュー／選單），控制的就是導覽清單', () => {
  assert.deepEqual(DATA.ui.menuButton, { ja: 'メニュー', zh: '選單' });
  for (const file of ['index.html', 'games.html', 'calls.html']) {
    const { nav, html } = navOf(file);
    const buttons = nav.match(/<button\b[^>]*>/g) || [];
    assert.equal(buttons.length, 1, file);
    assert.match(buttons[0], /type="button"/, file);
    assert.match(buttons[0], /class="site-menu__toggle"/, file);
    assert.match(buttons[0], /aria-expanded="false"/, `${file}：預設是收起的`);
    assert.match(buttons[0], /aria-controls="site-menu"/, file);
    assert.match(nav, /<button[^>]*><span class="site-menu__label" data-ui="menuButton">メニュー<\/span><\/button>/, `${file}：按鈕裡是文字，不是只有圖示`);
    assert.match(nav, /<ul class="site-nav__list" id="site-menu" role="list">/, file);
    assert.equal((html.match(/id="site-menu"/g) || []).length, 1, file);
    assert.match(nav, /<nav class="site-nav" aria-label="[^"]+" data-ui-aria-label="navLabel">/, `${file}：導覽有名稱`);
    // 按鈕在清單前面：鍵盤順序是 按鈕 → 項目
    assert.ok(nav.indexOf('<button') < nav.indexOf('<ul'), file);
  }
});

test('三頁的頁首寫法相同：字標回首頁最上方、語言切換、導覽；都載入 nav.js', () => {
  const index = read('index.html');
  const games = read('games.html');
  const calls = read('calls.html');
  for (const [file, html] of [['index.html', index], ['games.html', games], ['calls.html', calls]]) {
    assert.equal((html.match(/<header class="site-header site-header--nav site-menu-host">/g) || []).length, 1, file);
    assert.match(html, /<script src="nav\.js"><\/script>/, file);
    const header = html.match(/<header class="site-header[\s\S]*?<\/header>/)[0];
    assert.ok(header.indexOf('class="brand"') < header.indexOf('class="lang-switch"') && header.indexOf('class="lang-switch"') < header.indexOf('class="site-nav"'), `${file}：字標 → 語言切換 → 導覽`);
  }
  assert.match(index, /<a class="brand" href="#top">/);
  assert.match(games, /<a class="brand" href="index\.html">/);
  assert.match(calls, /<a class="brand" href="index\.html">/);
  // 三頁頁首裡的語言切換與字標圖示一模一樣
  const part = (html, re) => html.match(re)[0].replace(/\s+/g, ' ');
  for (const [file, html] of [['games.html', games], ['calls.html', calls]]) {
    assert.equal(part(html, /<div class="lang-switch"[\s\S]*?<\/div>/), part(index, /<div class="lang-switch"[\s\S]*?<\/div>/), file);
    assert.equal(part(html, /<svg class="brand__mark"[\s\S]*?<\/svg>/), part(index, /<svg class="brand__mark"[\s\S]*?<\/svg>/), file);
  }
  // 遊戲頁原本的「回到首頁」連結還在
  assert.match(games, /href="index\.html" data-ui="gamesBack"/);
});

test('nav.js：不用 innerHTML、eval 等寫法；不儲存、不連線；不是 modal（不鎖捲動、不困住焦點）', () => {
  const src = read('nav.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function|createContextualFragment/);
  assert.doesNotMatch(src, /set(?:Timeout|Interval)\s*\(\s*['"`]/);
  assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB|document\.cookie|sendBeacon|fetch\s*\(|XMLHttpRequest|WebSocket/);
  assert.doesNotMatch(src, /is-locked|showModal|overflow/, '展開時不鎖捲動、不做成 modal');
  assert.match(src, /aria-expanded/);
  assert.match(src, /Escape/);
  assert.match(src, /min-width: 1100px/, '斷點和 styles.css 相同');
  assert.match(read('styles.css'), /@media \(min-width: 1100px\) \{\s*\.site-nav \{/);
});

test('樣式：導覽與選單的新規則不寫進私密區共用的規則（選擇器以 .site-nav、.site-menu 開頭）', () => {
  const css = read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const preludes = [...css.matchAll(/(?:^|[{}])\s*([^{}@]+?)\s*\{/g)].map((m) => m[1].trim());
  const mine = preludes.filter((p) => /site-menu|site-nav/.test(p));
  assert.ok(mine.length >= 15, '找不到導覽與選單的規則：' + mine.length);
  for (const prelude of mine) {
    // 既有的三條規則（這一輪沒有更動）：高對比模式、信頁沒有導覽、列印時不印導覽
    if (prelude.startsWith('.lang-switch__btn[aria-pressed="true"]') || prelude === '.letter-page .site-nav' || prelude.startsWith('.site-nav, .lang-switch, .hero__cta')) { continue; }
    for (const selector of prelude.split(',').map((s) => s.trim())) {
      assert.match(selector, /^\.site-(nav|menu)/, `「${selector}」必須以 .site-nav 或 .site-menu 開頭`);
    }
  }
  assert.doesNotMatch(css, /\.site-menu[^{]*\{[^}]*(backdrop-filter|box-shadow|gradient)/, '選單不用玻璃效果、陰影、漸層');
  assert.doesNotMatch(css, /\.site-nav[^{]*\{[^}]*(backdrop-filter|box-shadow|gradient)/);
  assert.match(css, /animation: site-menu-in 0\.1[0-5]?s/, '展開只有一個 150ms 以內的淡入');
});

test('沒有 JavaScript 時：導覽與選單鈕都不顯示（導覽連過去的區塊要靠 JavaScript 才有內容）', () => {
  const css = read('nojs.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const hidden = (css.match(/([^{}]+)\{\s*display:\s*none;?\s*\}/g) || []).join('\n');
  assert.match(hidden, /\.site-nav\b(?!_)/, '.site-nav 要是 display: none（選單鈕在它裡面，會一起收掉）');
  for (const file of ['index.html', 'games.html', 'calls.html']) {
    assert.match(read(file), /<noscript><link rel="stylesheet" href="nojs\.css"><\/noscript>/, file);
  }
});

test('信的那一頁沒有被動到：沒有導覽、不載入 nav.js', () => {
  const letter = read('letter.html');
  assert.doesNotMatch(letter, /site-nav|site-menu|nav\.js/);
  assert.doesNotMatch(read('letter.js'), /site-menu|site-nav/);
});
