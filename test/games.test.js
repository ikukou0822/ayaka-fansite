// 小遊戲頁（games.html）的資料與靜態檢查：node --test
// data.js 的新文字（日文、中文都有；規則／完成／重新開始三句和網站主人指定的完全相同）、
// 用到的照片、games.html 的安全設定、首頁不載入遊戲的檔案。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
global.window = global.window || {};
require(path.join(ROOT, 'data.js'));
const DATA = global.window.SITE_DATA;
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const GAME_JS = ['games.js', 'game-memory-core.js', 'game-memory.js'];
const UI_KEYS = [
  'gamesEntryText', 'gamesEntryCta', 'gamesTitle', 'gamesDocTitle', 'gamesDescription', 'gamesBack',
  'memoryTitle', 'memoryRule', 'memoryDone', 'memoryRestart', 'memoryPairs', 'memoryPairsValue', 'memoryTurns', 'memoryDoneTurns',
  'memoryKeysHint', 'memoryBoardLabel', 'memoryCardDown', 'memoryCardUp', 'memoryCardMatched',
  'memorySayFirst', 'memorySayMatch', 'memorySayMiss', 'memorySayDone', 'memorySayNew', 'memoryImageError', 'memoryImageRetry',
];

test('小遊戲的介面文字：日文與中文都有，不是空字串', () => {
  for (const key of UI_KEYS) {
    const pair = DATA.ui[key];
    assert.ok(pair, `ui.${key} 不存在`);
    for (const lang of ['ja', 'zh']) {
      assert.equal(typeof pair[lang], 'string', `ui.${key}.${lang}`);
      assert.ok(pair[lang].trim().length > 0, `ui.${key}.${lang} 是空的`);
    }
  }
  // data.js 裡 games／memory 開頭的 key 都要列在上面（新增文字時這個測試會提醒）
  const inData = Object.keys(DATA.ui).filter((key) => /^(games|memory)[A-Z]/.test(key)).sort();
  assert.deepEqual(inData, UI_KEYS.slice().sort());
});

test('名稱、規則、完成訊息、重新開始：和網站主人指定的文字完全相同', () => {
  assert.deepEqual(DATA.ui.gamesTitle, { ja: 'ゲーム', zh: '小遊戲' });
  assert.deepEqual(DATA.ui.memoryTitle, { ja: '写真の絵合わせ', zh: '照片配對' });
  assert.deepEqual(DATA.ui.memoryRule, { ja: 'カードをめくって、同じ写真を2枚ずつ見つけてください。', zh: '翻開牌卡，找出兩張相同的照片。' });
  assert.deepEqual(DATA.ui.memoryDone, { ja: 'すべてそろいました。', zh: '全部配對完成了。' });
  assert.deepEqual(DATA.ui.memoryRestart, { ja: 'もう一度遊ぶ', zh: '再玩一次' });
});

test('首頁入口與「重新載入」的文字：和這一輪決定的說法相同', () => {
  assert.deepEqual(DATA.ui.gamesEntryText, { ja: 'イベントの写真を使った、絵合わせのゲームもあります。', zh: '活動照片也做成了翻牌配對的小遊戲。' });
  assert.deepEqual(DATA.ui.gamesEntryCta, { ja: '写真の絵合わせで遊ぶ', zh: '玩照片配對' });
  // 和網站既有的用語一致（私密區也是「もう一度読み込む」）
  assert.deepEqual(DATA.ui.memoryImageRetry, { ja: 'もう一度読み込む', zh: '重新載入' });
  // 頁面沒有引言：標題 → 遊戲名稱 → 規則一句 → 牌
  assert.equal(DATA.ui.gamesLead, undefined);
});

test('小遊戲文字的 {佔位符} 都在', () => {
  const need = {
    memoryPairsValue: ['{matched}', '{total}'], memoryDoneTurns: ['{turns}'],
    memoryCardDown: ['{n}'], memoryCardUp: ['{n}', '{caption}'], memoryCardMatched: ['{n}', '{caption}'],
    memorySayFirst: ['{caption}'], memorySayMatch: ['{caption}', '{matched}', '{total}'], memorySayMiss: ['{caption}'],
    memorySayDone: ['{caption}', '{done}', '{turns}'],
  };
  for (const [key, tokens] of Object.entries(need)) {
    for (const lang of ['ja', 'zh']) {
      for (const token of tokens) { assert.ok(DATA.ui[key][lang].includes(token), `ui.${key}.${lang} 缺少 ${token}`); }
    }
  }
  // 背面朝上的牌，名稱裡不可以有照片說明
  for (const lang of ['ja', 'zh']) { assert.ok(!DATA.ui.memoryCardDown[lang].includes('{caption}')); }
});

test('文字只描述遊戲本身：沒有彩花的台詞、沒有分數／排名／計時的字眼', () => {
  for (const key of UI_KEYS) {
    for (const lang of ['ja', 'zh']) {
      const text = DATA.ui[key][lang];
      assert.doesNotMatch(text, /[「」『』]/, `ui.${key}.${lang} 不應該有引號裡的台詞`);
      assert.doesNotMatch(text, /スコア|ランキング|点数|ポイント|タイム|秒|分數|得分|排行|排名|計時|點數|ハイスコア|ベスト/, `ui.${key}.${lang}`);
    }
  }
});

test('照片配對用的照片：2～9 張（張數＝組數）、不重複、都是相簿裡的活動照片（不用視訊回憶），縮圖檔都存在', () => {
  const conf = DATA.games.memory;
  assert.ok(Array.isArray(conf.photos));
  // 組數沒有寫死：目前是 6 張，網站主人想改成 9 組時只要改 data.js 的清單（活動照片只有 9 張，所以上限是 9）
  assert.ok(conf.photos.length >= 2 && conf.photos.length <= 9, `張數要在 2～9 之間（現在 ${conf.photos.length}）`);
  assert.equal(new Set(conf.photos).size, conf.photos.length, '照片不可以重複');
  for (const src of conf.photos) {
    assert.match(src, /^photos\/ayaka-0[1-9]\.jpg$/, `${src}：只能用活動照片 photos/ayaka-01～09.jpg`);
    const photo = DATA.photos.find((p) => p.src === src);
    assert.ok(photo, `${src} 不在相簿的 photos 裡`);
    assert.ok(photo.alt_ja && photo.alt_zh, `${src} 缺少說明`);
    assert.ok(Math.abs(photo.width / photo.height - 0.8) < 0.002, `${src} 不是 4:5（牌是 4:5，其他比例會被裁切）`);
    const stem = src.replace(/\.jpg$/, '');
    for (const file of [src, stem + '-480.webp', stem + '-800.webp']) { assert.ok(fs.existsSync(path.join(ROOT, file)), `找不到 ${file}`); }
  }
  // 圖片載入失敗時，牌面改顯示說明文字；說明彼此不同，才分得出哪兩張是一對
  for (const key of ['alt_ja', 'alt_zh']) {
    const captions = conf.photos.map((src) => DATA.photos.find((p) => p.src === src)[key]);
    assert.equal(new Set(captions).size, captions.length, `所選照片的 ${key} 不可以重複：${captions.join('｜')}`);
  }
  assert.ok(conf.mismatchMs >= 900 && conf.mismatchMs <= 1200, '錯配停留時間建議 900～1200 毫秒');
  // 照片說明沒有被改動（和 photos/photos.json 相同）
  const json = JSON.parse(read('photos/photos.json'));
  assert.deepEqual(DATA.photos, json);
});

test('games.html：CSP 和首頁完全相同；沒有行內 script、style、事件屬性；只載入同站的檔案', () => {
  const csp = (html) => { const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/); assert.ok(m, '找不到 CSP'); return m[1]; };
  const games = read('games.html');
  const index = read('index.html');
  assert.equal(csp(games), csp(index));
  assert.match(csp(games), /require-trusted-types-for 'script'; trusted-types 'none'$/);
  assert.match(games, /<meta name="referrer" content="no-referrer">/);
  assert.doesNotMatch(games, /<style[\s>]/i);
  assert.doesNotMatch(games, /\sstyle=/i);
  assert.doesNotMatch(games, /\son[a-z]+\s*=/i);
  const scripts = [...games.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.deepEqual(scripts.map((m) => (m[1].match(/src="([^"]*)"/) || [])[1]), ['data.js', 'nav.js', 'games.js', 'game-memory-core.js', 'game-memory.js']);   // nav.js：頁首的選單鈕（和首頁共用）
  assert.ok(scripts.every((m) => m[2].trim() === ''), '不可以有行內 script');
  const refs = [...games.matchAll(/\s(?:src|href|srcset)="([^"]*)"/g)].map((m) => m[1]);
  const external = refs.filter((u) => /^(https?:)?\/\//.test(u) && !u.startsWith(DATA.site.url));
  assert.deepEqual(external, [], '不載入任何第三方資源');
  assert.match(games, /<link rel="canonical" href="https:\/\/ikukou0822\.github\.io\/ayaka-fansite\/games\.html">/);
  assert.match(games, /<a class="brand" href="index\.html">/);
  assert.match(games, /href="index\.html" data-ui="gamesBack"/, '要有回首頁的連結');
});

test('games.html：頁面標題 → 遊戲名稱 → 規則 → 狀態 → 牌；沒有引言；「再玩一次」在牌的下方，一開始不顯示', () => {
  const games = read('games.html');
  const at = (needle) => { const i = games.indexOf(needle); assert.ok(i !== -1, `找不到 ${needle}`); return i; };
  const order = [
    at('data-ui="gamesTitle"'), at('data-ui="memoryTitle"'), at('data-ui="memoryRule"'), at('id="memory-status"'),
    at('id="memory-board"'), at('id="memory-done"'), at('id="memory-restart"'), at('data-ui="gamesBack"'),
  ];
  assert.deepEqual(order, order.slice().sort((a, b) => a - b), '順序不對');
  assert.doesNotMatch(games, /gamesLead|games__lead/);
  assert.doesNotMatch(games, /game__panel|game__stage|game__inner/, '不分左右兩欄');
  assert.match(games, /<button type="button" class="memory-restart" id="memory-restart" data-ui="memoryRestart" hidden><\/button>/);
  assert.match(games, /<div class="memory-done" id="memory-done" hidden>/);
  // 規則那一句是一個 <p>，裡面只有 data.js 的文字
  assert.match(games, /<p class="game__rule" data-ui="memoryRule"><\/p>/);
});

test('games.html：沒有空的卡片、佔位或「敬請期待」；每款遊戲一個 section', () => {
  const games = read('games.html');
  assert.doesNotMatch(games + JSON.stringify(DATA.ui), /coming soon|近日公開|準備中|敬請期待|即將推出|Coming/i);
  const sections = [...games.matchAll(/<section class="game" id="([a-z-]+)" data-game="([a-z-]+)"/g)].map((m) => m[2]);
  assert.deepEqual(sections, ['memory']);
  assert.deepEqual(Object.keys(DATA.games), sections, 'data.js 的 games 和頁面上的 section 一一對應');
});

test('遊戲的程式：不用 innerHTML、eval 等會把字串變成 HTML／程式的寫法；不儲存遊玩紀錄；沒有音效', () => {
  for (const file of GAME_JS) {
    const src = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');   // 去掉註解再檢查
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function|createContextualFragment/, file);
    assert.doesNotMatch(src, /set(?:Timeout|Interval)\s*\(\s*['"`]/, `${file}：setTimeout 不可以傳字串`);
    assert.doesNotMatch(src, /sessionStorage|indexedDB|document\.cookie|sendBeacon|fetch\s*\(|XMLHttpRequest|WebSocket|new Audio|AudioContext/, file);
    assert.doesNotMatch(src, /call-\d|callPhotos/, `${file}：不使用視訊回憶的照片`);
  }
  // localStorage 只出現在外殼（語言設定），而且只用既有的那個鍵
  assert.doesNotMatch(read('game-memory.js') + read('game-memory-core.js'), /localStorage/);
  const shell = read('games.js');
  assert.equal((shell.match(/localStorage\.(getItem|setItem)\(DATA\.site\.storageKey/g) || []).length, (shell.match(/localStorage\./g) || []).length);
  // 畫面的檔案裡，計時器都由 clearTimers 管得到
  assert.match(read('game-memory.js'), /function clearTimers\(\)/);
  // 組數不寫死：程式裡沒有「6 組／12 張」的數字，組數來自 data.js 的照片清單
  const ui = read('game-memory.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.doesNotMatch(ui, /===\s*12\b|%\s*6\b|length\s*===\s*6\b/);
  assert.match(ui, /Core\.createGame\(ids\)/);
});

test('翻牌動畫的時間只在 games.css 的 --g-flip 定義一次；game-memory.js 讀那個值', () => {
  const css = read('games.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal((css.match(/--g-flip\s*:/g) || []).length, 1);
  const js = read('game-memory.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.match(js, /getPropertyValue\('--g-flip'\)/);
  assert.doesNotMatch(js, /FLIP_MS\s*=\s*\d/, 'JS 不再寫一次毫秒數');
  assert.doesNotMatch(js, /\b450\b/);
});

test('背面朝上的牌不洩漏答案：程式沒有把照片代號寫進 DOM（data-* 屬性、id、class）', () => {
  const src = read('game-memory.js');
  assert.doesNotMatch(src, /setAttribute\(\s*['"]data-/, '牌上不放 data-* 屬性');
  assert.doesNotMatch(src, /dataset\./);
  assert.doesNotMatch(src, /\.id\s*=\s*[^=]/, '不替牌設定 id');
  assert.match(src, /removeChild\(card\.picture\)/, '翻回去之後要把照片從頁面拿掉');
});

test('首頁：導覽與相簿各有一個通往 games.html 的入口，但不載入任何遊戲的 JS／CSS', () => {
  const index = read('index.html');
  assert.equal((index.match(/href="games\.html"/g) || []).length, 2, '導覽的「ゲーム」一個、相簿裡的入口一個');
  const entry = index.match(/<p class="games-entry">([\s\S]*?)<\/p>/);
  assert.ok(entry, '找不到 .games-entry');
  // 入口只有文字與連結：沒有圖示（花朵標記只在頁首字標、favicon、404 頁；遊戲頁的例外不延伸到首頁）
  assert.match(entry[1], /^\s*<span class="games-entry__text" data-ui="gamesEntryText"><\/span>\s*<a class="link-arrow" href="games\.html" data-ui="gamesEntryCta"><\/a>\s*$/);
  assert.doesNotMatch(index + read('styles.css'), /games-entry__mark/);
  assert.doesNotMatch(index, /games\.css|games\.js|game-memory/);
  assert.doesNotMatch(read('letter.html'), /games\.css|games\.js|game-memory/);
  assert.doesNotMatch(read('app.js'), /AyakaGames|AyakaMemoryCore/);
});

test('games.css：顏色變數定義在 .games-page，不寫進 :root；styles.css 沒有遊戲的樣式', () => {
  const css = read('games.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /:root/);
  assert.match(css, /\.games-page\s*\{[^}]*--g-back:/);
  assert.doesNotMatch(css, /url\(|@import|@font-face/, '不載入任何外部資源');
  assert.doesNotMatch(css, /backdrop-filter|linear-gradient|radial-gradient|conic-gradient/, '沒有玻璃效果與漸層');
  assert.doesNotMatch(css, /transition:\s*all/);
  assert.doesNotMatch(css, /box-shadow/, '已配對的牌不用 box-shadow 畫框；牌與照片都不加陰影');
  assert.doesNotMatch(css, /\.game\s*\{[^}]*background/, '遊戲區沒有色帶：牌直接排在頁面底色上');
  assert.doesNotMatch(css, /\.is-matched::(?:before|after)/, '已配對的牌沒有外框');
  // 鍵盤說明只在有滑鼠與鍵盤的裝置顯示；其他裝置收成 1px（螢幕閱讀器仍讀得到），不是 display: none
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\)\s*\{\s*\.game__hint\s*\{[^}]*position:\s*static/);
  assert.doesNotMatch(css.replace(/@media print\s*\{[^}]*\}/, ''), /\.game__hint\s*\{[^}]*display:\s*none/);
  const site = read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(site, /\.memory-|\.game__|\.games__|--g-/, '遊戲的樣式都放在 games.css');
  assert.match(site, /\.games-entry\s*\{/);
});

test('不能動的東西沒有被動到：site.roomUrl 仍是 null；網站網址相關檔案沒有舊帳號的網址', () => {
  assert.equal(DATA.site.roomUrl, null);
  // 規則只看樣式，不列出任何名稱：這些檔案裡的 GitHub 網址（xxx.github.io、github.com/xxx）都必須是目前的帳號
  const owner = new URL(DATA.site.url).hostname.split('.')[0];
  for (const file of ['games.html', 'games.css', ...GAME_JS]) {
    const others = [...read(file).matchAll(/([a-z0-9-]+)\.github\.io|github\.com\/([a-z0-9-]+)/gi)].map((m) => (m[1] || m[2]).toLowerCase()).filter((name) => name !== owner);
    assert.deepEqual(others, [], `${file} 有別的帳號的 GitHub 網址`);
  }
});
