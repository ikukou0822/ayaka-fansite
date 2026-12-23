// 視訊回憶頁（calls.html）的資料與靜態檢查：node --test
// calls-data.js 的每一組與每張照片（檔名只到編號、檔案存在、尺寸相符、日文中文的替代文字）、
// 公開的 JPEG 匯入之後沒有再被改過（SHA-256）、WebP 沒有放大（每個檔名裡的數字就是實際的寬度）、photos/calls/ 裡沒有多餘的檔案、
// calls.html 的安全設定（含 noindex, noimageindex）與導覽、首頁的入口。瀏覽器裡的行為由 scripts/qa-calls.js 檢查；
// 「圖片不帶 C2PA 或其他中繼資料」由 test/images.test.js 檢查；短片（照片上的 clip 欄位與 .mp4 檔案）由 test/clips.test.js 檢查。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
global.window = global.window || {};
require(path.join(ROOT, 'data.js'));
require(path.join(ROOT, 'calls-data.js'));
const DATA = global.window.SITE_DATA;
const CALLS = global.window.CALLS_DATA;
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const code = (file) => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');   // 去掉註解

const DIR = path.join(ROOT, 'photos', 'calls');
const WIDTHS = [480, 800, 1024];   // 和 calls.js 的 WIDTHS、scripts/make_call_images.py 的 SIZES 相同
const UI_KEYS = ['callsEntryCta', 'callsDocTitle', 'callsDescription', 'callsBack', 'callsRound', 'callsPose', 'callsCount', 'callsOfficialNote', 'callsOfficialCaptionDate'];
const STILL_RE = /^photos\/calls\/ayaka_\d{4}(?:_c\d)?_\d{2}\.jpg$/;
const OFFICIAL_RE = /^photos\/calls\/ayaka_\d{4}_photo_\d{2}\.jpg$/;

/** 這一頁所有的照片：[{ photo, group, kind }]（official 是官方合照裁切，call 是視訊截圖） */
function allPhotos() {
  const out = [];
  for (const group of CALLS.groups) {
    if (group.official) { out.push({ photo: group.official, group, kind: 'official' }); }
    for (const photo of group.photos) { out.push({ photo, group, kind: 'call' }); }
  }
  return out;
}

/** 讀 JPEG 的 SOF 標頭取得實際尺寸（不需要任何套件） */
function jpegSize(file) {
  const buf = fs.readFileSync(file);
  assert.equal(buf.readUInt16BE(0), 0xffd8, `${file} 不是 JPEG`);
  let pos = 2;
  while (pos < buf.length) {
    assert.equal(buf[pos], 0xff, `${file} JPEG 標頭損壞`);
    const marker = buf[pos + 1];
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { pos += 2; continue; }
    const len = buf.readUInt16BE(pos + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(pos + 5), width: buf.readUInt16BE(pos + 7) };
    }
    pos += 2 + len;
  }
  assert.fail(`${file} 找不到 SOF 標頭`);
}

/** 讀 WebP 檔頭取得實際尺寸（VP8／VP8L／VP8X 三種寫法） */
function webpSize(file) {
  const buf = fs.readFileSync(file);
  assert.equal(buf.toString('latin1', 0, 4), 'RIFF', `${file} 不是 WebP`);
  assert.equal(buf.toString('latin1', 8, 12), 'WEBP', `${file} 不是 WebP`);
  const kind = buf.toString('latin1', 12, 16);
  if (kind === 'VP8 ') {
    assert.deepEqual([buf[23], buf[24], buf[25]], [0x9d, 0x01, 0x2a], `${file} VP8 標頭損壞`);
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (kind === 'VP8L') {
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (kind === 'VP8X') { return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 }; }
  assert.fail(`${file} 是沒看過的 WebP 寫法：${kind}`);
}

test('calls-data.js：每一組的代號、日期、第幾通；新的在上面', () => {
  assert.ok(Array.isArray(CALLS.groups) && CALLS.groups.length > 0);
  const ids = CALLS.groups.map((g) => g.id);
  assert.equal(new Set(ids).size, ids.length, '代號不可以重複');
  for (const group of CALLS.groups) {
    assert.match(group.id, /^[a-z0-9]+(-[a-z0-9]+)*$/, `代號只用英數與連字號：${group.id}`);
    assert.match(group.date, /^\d{4}-\d{2}-\d{2}$/, group.id);
    const d = new Date(group.date + 'T00:00:00Z');
    assert.equal(d.toISOString().slice(0, 10), group.date, `${group.id} 的日期不存在`);
    assert.ok(group.round === null || (Number.isInteger(group.round) && group.round >= 1), `${group.id}：round 是 null 或正整數`);
    if (group.pose !== null) {
      assert.ok(group.pose.ja && group.pose.ja.trim() && group.pose.zh && group.pose.zh.trim(), `${group.id}：pose 要有日文與中文`);
      assert.doesNotMatch(group.pose.ja + group.pose.zh, /[（）()]/, `${group.id}：pose 不用自己加括號（括號在 ui.callsPose）`);
    }
    assert.ok(Array.isArray(group.photos) && group.photos.length > 0, `${group.id} 沒有照片`);
  }
  // 由新到舊；同一天有好幾通時每一通都有 round，而且後面那一通排在上面
  const key = (g) => g.date + ':' + String(g.round || 0).padStart(2, '0');
  const keys = CALLS.groups.map(key);
  assert.deepEqual(keys, keys.slice().sort().reverse(), 'groups 要由新到舊');
  const byDate = {};
  for (const group of CALLS.groups) { (byDate[group.date] = byDate[group.date] || []).push(group); }
  for (const [date, groups] of Object.entries(byDate)) {
    if (groups.length > 1) {
      assert.ok(groups.every((g) => g.round !== null), `${date} 有好幾通：每一通都要寫 round`);
      assert.equal(new Set(groups.map((g) => g.round)).size, groups.length, `${date}：round 不可以重複`);
    }
  }
  // 最後接上的那一組（data.js 的 callPhotos）比這裡的每一組都早
  assert.ok(CALLS.groups.every((g) => g.date > DATA.callPhotos.date), 'calls-data.js 的每一組都比 data.js 的 callPhotos 新（它會接在最後面）');
});

test('小標的寫法是網站主人指定的：「2026.12.15　1回目（ハートポーズ）」', () => {
  assert.deepEqual(DATA.ui.callsRound, { ja: '{n}回目', zh: '第 {n} 通' });
  assert.deepEqual(DATA.ui.callsPose, { ja: '（{pose}）', zh: '（{pose}）' });
  const dec15 = CALLS.groups.filter((g) => g.date === '2026-12-15');
  assert.deepEqual(dec15.map((g) => [g.round, g.pose.ja]), [[2, '頬杖ポーズ'], [1, 'ハートポーズ']]);
  const dec17 = CALLS.groups.find((g) => g.date === '2026-12-17');
  assert.deepEqual([dec17.round, dec17.pose], [null, null], '12/17 只有一通：小標只有日期');
  // 日期寫成 2026.12.15，和「第幾通」之間是全形空白；括號裡的姿勢名是另一個元素（小字）
  const js = code('calls.js');
  assert.match(js, /split\('-'\)\.join\('\.'\)/);
  assert.match(js, /createTextNode\('\\u3000'\)/);
  assert.match(js, /el\('span', 'calls-group__pose'\)/);
  assert.match(read('calls.css').replace(/\/\*[\s\S]*?\*\//g, ''), /\.calls-group__pose\s*\{[^}]*font-size:\s*var\(--step--1\)/);
});

test('照片：公開用的檔名只到編號，不重複；每張都有檔案、尺寸和實際相符、日文與中文的替代文字', () => {
  const photos = allPhotos();
  const srcs = photos.map((p) => p.photo.src);
  assert.equal(new Set(srcs).size, srcs.length, '同一張照片不可以出現兩次');
  for (const { photo, group, kind } of photos) {
    assert.match(photo.src, kind === 'official' ? OFFICIAL_RE : STILL_RE, `${photo.src}：檔名要是 ayaka_月日[_c第幾通]_編號.jpg（官方合照裁切是 ayaka_月日_photo_編號.jpg）`);
    const mmdd = group.date.slice(5, 7) + group.date.slice(8, 10);
    assert.ok(path.basename(photo.src).startsWith(`ayaka_${mmdd}_`), `${photo.src} 的日期和所在的組（${group.date}）不同`);
    if (kind === 'call' && group.round !== null) {
      assert.ok(path.basename(photo.src).startsWith(`ayaka_${mmdd}_c${group.round}_`), `${photo.src} 不是第 ${group.round} 通的檔案`);
    }
    const file = path.join(ROOT, photo.src);
    assert.ok(fs.existsSync(file), `找不到 ${photo.src}`);
    assert.equal(typeof photo.width, 'number');
    assert.equal(typeof photo.height, 'number');
    assert.deepEqual(jpegSize(file), { width: photo.width, height: photo.height }, `${photo.src} 的尺寸和檔案不符`);
    assert.ok(typeof photo.alt_ja === 'string' && photo.alt_ja.trim() && typeof photo.alt_zh === 'string' && photo.alt_zh.trim(), `${photo.src} 缺少 alt_ja / alt_zh`);
  }
});

test('目前的內容：12/17 有 18 張、12/15 第 2 通 14 張、第 1 通 13 張，兩通各有 1 張官方合照裁切（共 47 張）', () => {
  // 新增或拿掉照片時，這裡的數字要一起改（用來擋「不小心少了一張」）
  const shape = CALLS.groups.map((g) => [g.id, g.photos.length, g.official ? 1 : 0]);
  assert.deepEqual(shape, [['2026-12-17', 18, 0], ['2026-12-15-2', 14, 1], ['2026-12-15-1', 13, 1]]);
  assert.equal(allPhotos().length, 47);
  assert.deepEqual(CALLS.groups.map((g) => (g.official ? path.basename(g.official.src) : null)), [null, 'ayaka_1215_photo_02.jpg', 'ayaka_1215_photo_01.jpg']);
});

test('替代文字只描述畫面：沒有引號，也不寫成誰說的話；資料檔、頁面、文件與腳本裡沒有來源檔名', () => {
  for (const { photo } of allPhotos()) {
    for (const text of [photo.alt_ja, photo.alt_zh]) {
      assert.doesNotMatch(text, /[「」『』“”"'‘’:：]/, `${photo.src}：替代文字不用引號或冒號（不寫成誰說的話）`);
      assert.doesNotMatch(text, /と言|って言|と話|說「|說：|表示/, `${photo.src}：只描述看得到的畫面，不寫她說了什麼`);
      assert.ok(text.length <= 24, `${photo.src}：替代文字請保持簡短（${text}）`);
    }
  }
  // 公開檔名只到編號這件事，由上面的檔名樣式與下面「photos/calls/ 裡只有這些檔案」兩個測試把關。
  // 這裡再確認：資料夾裡的檔名、資料檔、頁面、文件與腳本裡，都沒有「真的日期與編號後面還接著英文字」的檔名
  //（文件與腳本的範例用 ayaka_0123_…_xxx.jpg 這種假的名字）。這個檢查只看檔名的樣式，不列出任何字。
  const names = fs.readdirSync(DIR).join('\n');
  for (const text of [names, read('calls-data.js'), read('calls.html'), read('calls.js'), read('README.md'), read('DESIGN.md'), read('SECURITY.md'), read('scripts/import_call_stills.py'), read('scripts/make_call_images.py')]) {
    assert.doesNotMatch(text, /ayaka_1[0-9]{3}(?:_c\d)?_(?:\d{2}|photo)_[a-z]/, '不要寫出真的來源檔名（編號後面不接英文字）');
  }
});

test('公開的 JPEG 匯入之後沒有再被改過：每個 .jpg 的 SHA-256 和匯入時記下的相同（test/calls-jpeg-sha256.json）', () => {
  // 公開的 .jpg＝收到的檔案只拿掉 C2PA 那一段（scripts/import_call_stills.py，無損、不重新壓縮）。
  // 這裡記的是拿掉之後的內容；帶著 C2PA 的來源檔不在 repo 裡。
  const record = JSON.parse(read('test/calls-jpeg-sha256.json'));
  const jpgs = fs.readdirSync(DIR).filter((f) => f.endsWith('.jpg')).sort();
  assert.deepEqual(Object.keys(record).sort(), jpgs, 'test/calls-jpeg-sha256.json 和 photos/calls/ 裡的 .jpg 要一一對應');
  for (const name of jpgs) {
    const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(DIR, name))).digest('hex');
    assert.equal(digest, record[name], `${name} 和匯入時寫入的內容不同（匯入之後不可以再重新壓縮、放大、裁切或修改；網頁用的版本請另外產生）`);
  }
  // 資料裡的照片和資料夾裡的 .jpg 一一對應（沒有漏掉的、也沒有沒用到的）
  assert.deepEqual(allPhotos().map((p) => path.basename(p.photo.src)).sort(), jpgs);
});

test('WebP：只有比 JPEG 窄的尺寸才有檔案（不放大），檔名裡的數字就是實際的寬度；-full 和 JPEG 一樣大', () => {
  const expected = [];
  for (const { photo } of allPhotos()) {
    const stem = path.basename(photo.src, '.jpg');
    expected.push(stem + '.jpg');
    for (const width of WIDTHS) {
      const file = path.join(DIR, `${stem}-${width}.webp`);
      if (width < photo.width) {
        assert.ok(fs.existsSync(file), `找不到 ${stem}-${width}.webp（請執行 python3 scripts/make_call_images.py）`);
        const size = webpSize(file);
        assert.equal(size.width, width, `${stem}-${width}.webp 的實際寬度是 ${size.width}`);
        assert.ok(Math.abs(size.height - photo.height * width / photo.width) <= 1, `${stem}-${width}.webp 的比例和 JPEG 不同`);
        expected.push(`${stem}-${width}.webp`);
      } else {
        assert.ok(!fs.existsSync(file), `${stem}-${width}.webp 比 JPEG（寬 ${photo.width}px）還寬，不應該存在`);
      }
    }
    const full = path.join(DIR, `${stem}-full.webp`);
    assert.ok(fs.existsSync(full), `找不到 ${stem}-full.webp`);
    assert.deepEqual(webpSize(full), { width: photo.width, height: photo.height }, `${stem}-full.webp 要和 JPEG 一樣大`);
    expected.push(`${stem}-full.webp`);
    if (photo.clip) { expected.push(path.basename(photo.clip.src)); }   // 這張照片的短片（規則在 test/clips.test.js）
  }
  // photos/calls/ 裡只有這些檔案：沒有 manifest.json、README.md（裡面有影片檔名與私人的說明）或其他東西
  assert.deepEqual(fs.readdirSync(DIR).sort(), expected.sort());
});

test('三處的尺寸清單相同：calls.js、scripts/make_call_images.py、這個測試；格子的斷點在 calls.css 與 calls.js 一致', () => {
  const js = read('calls.js');
  const py = read('scripts/make_call_images.py');
  assert.deepEqual(JSON.parse(js.match(/var WIDTHS = (\[[^\]]*\]);/)[1]), WIDTHS);
  assert.deepEqual(py.match(/^SIZES = \(([^)]*)\)/m)[1].split(',').map((s) => Number(s.trim())), WIDTHS);
  assert.match(py, /if width >= im\.width:/, 'make_call_images.py：比 JPEG 寬的尺寸不產生');
  assert.doesNotMatch(py.replace(/"""[\s\S]*?"""/, ''), /\.save\([^)]*["']JPEG["']|shutil|\.unlink\(|os\.remove/, 'make_call_images.py 不寫入、不刪除任何 .jpg');
  const css = read('calls.css');
  const sizes = js.match(/var SIZES_GRID = '([^']*)';/)[1];
  for (const bp of ['600px', '1000px']) {
    assert.match(css, new RegExp(`@media \\(min-width: ${bp}\\) \\{\\s*\\.calls \\{ --calls-cols:`), `calls.css 的斷點 ${bp}`);
    assert.ok(sizes.includes(`(min-width: ${bp})`), `calls.js 的 SIZES_GRID 要有 ${bp}`);
  }
});

test('這一頁的介面文字：日文與中文都有、{佔位符} 都在；分頁標題與摘要和 calls.html 裡的日文相同', () => {
  for (const key of UI_KEYS) {
    const pair = DATA.ui[key];
    assert.ok(pair && typeof pair.ja === 'string' && pair.ja.trim() && typeof pair.zh === 'string' && pair.zh.trim(), `ui.${key} 缺少日文或中文`);
  }
  const need = { callsRound: ['{n}'], callsPose: ['{pose}'], callsCount: ['{count}'], callsOfficialCaptionDate: ['{date}'] };
  for (const [key, tokens] of Object.entries(need)) {
    for (const lang of ['ja', 'zh']) {
      for (const token of tokens) { assert.ok(DATA.ui[key][lang].includes(token), `ui.${key}.${lang} 缺少 ${token}`); }
    }
  }
  const html = read('calls.html');
  assert.equal(html.match(/<title>([^<]*)<\/title>/)[1], DATA.ui.callsDocTitle.ja);
  assert.equal(html.match(/<meta name="description" content="([^"]*)">/)[1], DATA.ui.callsDescription.ja);
  assert.equal(html.match(/<meta property="og:title" content="([^"]*)">/)[1], DATA.ui.callsDocTitle.ja);
  assert.equal(html.match(/<meta property="og:description" content="([^"]*)">/)[1], DATA.ui.callsDescription.ja);
  assert.equal(html.match(/<meta name="twitter:title" content="([^"]*)">/)[1], DATA.ui.callsDocTitle.ja);
  assert.equal(html.match(/<meta name="twitter:description" content="([^"]*)">/)[1], DATA.ui.callsDescription.ja);
  // 「視訊」的日文沿用十月那一組的寫法（ビデオ通話）
  for (const key of ['callsEntryCta', 'callsDocTitle', 'callsDescription']) { assert.match(DATA.ui[key].ja, /ビデオ通話/, `ui.${key}.ja`); }
  // 頁尾的照片說明：有不是網站主人拍的照片之後，要有「除另有註明者外」
  assert.match(DATA.footer.photoNotice.ja, /注記のあるものを除き/);
  assert.match(DATA.footer.photoNotice.zh, /除另有註明者外/);
});

test('calls.html：CSP 和首頁相同，只多一項 media-src \'self\'（短片）；沒有行內 script、style、事件屬性；只載入同站的檔案', () => {
  const csp = (html) => { const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/); assert.ok(m, '找不到 CSP'); return m[1]; };
  const calls = read('calls.html');
  const home = csp(read('index.html'));
  // 這一頁有短片，所以多允許「播放同站的影片」這一項；其餘每一項都和首頁相同，其他頁面也都沒有 media-src
  assert.ok(home.includes("img-src 'self'; manifest-src 'self';"), '首頁的 CSP 寫法變了，這個測試要跟著改');
  assert.equal(csp(calls), home.replace("img-src 'self'; ", "img-src 'self'; media-src 'self'; "));
  for (const page of ['index.html', 'games.html', 'letter.html', '404.html']) { assert.doesNotMatch(csp(read(page)), /media-src/, `${page} 沒有短片，CSP 不該有 media-src`); }
  assert.match(csp(calls), /require-trusted-types-for 'script'; trusted-types 'none'$/);
  assert.match(calls, /<meta name="referrer" content="no-referrer">/);
  // 網站主人 2026-12-19 決定：這一頁不讓搜尋引擎收錄，頁面上的圖片也不要收錄（noindex, noimageindex）；
  // 首頁與遊戲頁維持原樣（沒有 robots 標籤），信頁與 404 維持原本的 noindex
  const robots = (html) => [...html.matchAll(/<meta name="robots"[^>]*>/g)].map((m) => m[0]);
  assert.deepEqual(robots(calls), ['<meta name="robots" content="noindex, noimageindex">'], 'calls.html 的 robots 標籤只有一個，內容是 noindex, noimageindex');
  assert.deepEqual(robots(read('index.html')), [], '首頁維持可以被收錄');
  assert.deepEqual(robots(read('games.html')), [], '遊戲頁維持原樣');
  assert.deepEqual(robots(read('letter.html')), ['<meta name="robots" content="noindex">'], '信頁維持原樣');
  assert.deepEqual(robots(read('404.html')), ['<meta name="robots" content="noindex">'], '404 維持原樣');
  assert.doesNotMatch(calls, /<style[\s>]/i);
  assert.doesNotMatch(calls, /\sstyle=/i);
  assert.doesNotMatch(calls, /\son[a-z]+\s*=/i);
  const scripts = [...calls.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.deepEqual(scripts.map((m) => (m[1].match(/src="([^"]*)"/) || [])[1]), ['data.js', 'calls-data.js', 'nav.js', 'calls.js']);
  assert.ok(scripts.every((m) => m[2].trim() === ''), '不可以有行內 script');
  const refs = [...calls.matchAll(/\s(?:src|href|srcset)="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(refs.filter((u) => /^(https?:)?\/\//.test(u) && !u.startsWith(DATA.site.url)), [], '不載入任何第三方資源');
  assert.match(calls, /<link rel="canonical" href="https:\/\/ikukou0822\.github\.io\/ayaka-fansite\/calls\.html">/);
  assert.match(calls, /<meta property="og:url" content="https:\/\/ikukou0822\.github\.io\/ayaka-fansite\/calls\.html">/);
  assert.match(calls, /<meta property="og:image" content="https:\/\/ikukou0822\.github\.io\/ayaka-fansite\/photos\/og\.jpg">/, '分享預覽圖沿用全站的那一張，不用視訊截圖');
  assert.match(calls, /<link rel="stylesheet" href="styles\.css">\s*(?:<!--[\s\S]*?-->\s*)?<link rel="stylesheet" href="calls\.css">/);
  assert.match(calls, /<noscript><link rel="stylesheet" href="nojs\.css"><\/noscript>/);
  // 規則只看樣式，不列出任何名稱：這些檔案裡的 GitHub 網址（xxx.github.io、github.com/xxx）都必須是目前的帳號
  const owner = new URL(DATA.site.url).hostname.split('.')[0];
  for (const file of ['calls.html', 'calls.css', 'calls.js', 'calls-data.js']) {
    const others = [...read(file).matchAll(/([a-z0-9-]+)\.github\.io|github\.com\/([a-z0-9-]+)/gi)].map((m) => (m[1] || m[2]).toLowerCase()).filter((name) => name !== owner);
    assert.deepEqual(others, [], `${file} 有別的帳號的 GitHub 網址`);
  }
});

test('calls.html：頁面標題與說明 → 每一組 → 回到相簿；HTML 裡沒有寫死任何照片或圖說', () => {
  const calls = read('calls.html');
  const at = (needle) => { const i = calls.indexOf(needle); assert.ok(i !== -1, `找不到 ${needle}`); return i; };
  const order = [at('data-ui="galleryCallTitle"'), at('data-ui="galleryCallLead"'), at('id="calls-groups"'), at('data-ui="callsBack"'), at('class="site-footer"'), at('id="lightbox"')];
  assert.deepEqual(order, order.slice().sort((a, b) => a - b), '順序不對');
  assert.match(calls, /<h1 class="calls__title" data-ui="galleryCallTitle"><\/h1>/);
  assert.equal((calls.match(/<h1\b/g) || []).length, 1);
  assert.match(calls, /<div class="calls__groups" id="calls-groups"><\/div>/, '每一組都由 calls.js 依資料畫出來');
  assert.match(calls, /<a class="link-arrow link-arrow--back" href="index\.html#gallery" data-ui="callsBack"><\/a>/);
  assert.doesNotMatch(calls, /photos\/calls\//, 'HTML 裡不寫死照片');
  // 放大檢視的骨架和首頁相同（共用 styles.css 的樣式），但沒有圖說那一行
  const index = read('index.html');
  for (const id of ['lightbox', 'lightbox-counter', 'lightbox-status', 'lightbox-stage', 'lightbox-source', 'lightbox-img', 'lightbox-date', 'lightbox-prev', 'lightbox-close', 'lightbox-next']) {
    assert.equal((calls.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, `calls.html 的 #${id}`);
    assert.ok(index.includes(`id="${id}"`), `index.html 也有 #${id}`);
  }
  assert.doesNotMatch(calls, /lightbox-caption"|lightbox__caption-text/, '這一頁放大檢視時不顯示圖說');
});

test('導覽：calls.html 和 games.html 是同一組八個項目、同樣的順序與連結；這一頁沒有任何一項標成目前的頁面', () => {
  const navOf = (file) => {
    const nav = read(file).match(/<nav class="site-nav"[\s\S]*?<\/nav>/)[0];
    return [...nav.matchAll(/<li><a href="([^"]*)"((?: aria-current="[^"]*")?) data-ui="([^"]*)">([^<]*)<\/a><\/li>/g)].map((m) => ({ href: m[1], current: m[2], key: m[3], text: m[4] }));
  };
  const calls = navOf('calls.html');
  const games = navOf('games.html');
  assert.equal(calls.length, 8);
  assert.deepEqual(calls.map((i) => [i.href, i.key, i.text]), games.map((i) => [i.href, i.key, i.text]));
  assert.ok(calls.every((i) => i.current === ''), '這一頁不在導覽的八個項目裡');
  const html = read('calls.html');
  const gamesHtml = read('games.html');
  assert.equal((html.match(/<header class="site-header site-header--nav site-menu-host">/g) || []).length, 1);
  assert.match(html, /<a class="brand" href="index\.html">/);
  assert.match(html, /<script src="nav\.js"><\/script>/);
  const part = (text, re) => text.match(re)[0].replace(/\s+/g, ' ');
  assert.equal(part(html, /<div class="lang-switch"[\s\S]*?<\/div>/), part(gamesHtml, /<div class="lang-switch"[\s\S]*?<\/div>/));
  assert.equal(part(html, /<svg class="brand__mark"[\s\S]*?<\/svg>/), part(gamesHtml, /<svg class="brand__mark"[\s\S]*?<\/svg>/));
  assert.equal(part(html, /<nav class="site-nav"[^>]*>\s*<button[\s\S]*?<\/button>/), part(gamesHtml, /<nav class="site-nav"[^>]*>\s*<button[\s\S]*?<\/button>/));
  assert.equal(part(html, /<footer class="site-footer">[\s\S]*?<\/footer>/), part(gamesHtml, /<footer class="site-footer">[\s\S]*?<\/footer>/));
});

test('calls.js：不用 innerHTML、eval 等寫法；只儲存語言設定；不連線；圖說不顯示在畫面上', () => {
  const src = code('calls.js');
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function|createContextualFragment/);
  assert.doesNotMatch(src, /set(?:Timeout|Interval)\s*\(/, '這一頁沒有任何計時器');
  assert.doesNotMatch(src, /sessionStorage|indexedDB|document\.cookie|sendBeacon|fetch\s*\(|XMLHttpRequest|WebSocket|new Audio|AudioContext/);
  assert.equal((src.match(/localStorage\.(getItem|setItem)\(DATA\.site\.storageKey/g) || []).length, (src.match(/localStorage\./g) || []).length, 'localStorage 只讀寫語言設定');
  assert.doesNotMatch(src, /\.style\b|setAttribute\('style'/, '不用行內樣式（CSP 的 style-src 是 \'self\'）');
  // 替代文字只寫進 alt 與螢幕閱讀器的宣告，不寫成看得見的圖說
  assert.doesNotMatch(src, /gallery__caption|lightbox-caption|calls-tile__caption/);
  assert.match(src, /setAttribute\('alt', photoAlt\(item\.photo\)\)/);
  // 首頁那一組（data.js 的 callPhotos）接在最後面
  assert.match(src, /var old = DATA\.callPhotos;/);
  for (const key of ['callsDocTitle', 'callsDescription', 'callsRound', 'callsPose', 'callsCount', 'callsOfficialNote', 'callsOfficialCaptionDate', 'callPhotoCaptionDate', 'galleryOpen', 'lightboxCounter', 'lightboxAnnounce']) {
    assert.ok(src.includes(`'${key}'`), `calls.js 沒有用到 ui.${key}`);
  }
});

test('窄畫面的頁首：鍵盤焦點在字標上時整個頁首留在畫面上（calls.css 的一條規則，不靠程式捲動頁面）', () => {
  const css = read('calls.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /@media \(max-width: 374px\) \{\s*\.calls-page \.site-header:has\(\.brand:focus-visible\) \{ top: 0; \}\s*\}/);
  // 斷點和 styles.css 把頁首排成兩列的那一段相同；規則掛在 <body class="calls-page"> 底下，不影響其他頁面
  assert.match(read('styles.css'), /@media \(max-width: 374px\) \{\s*\.site-menu-host \.site-header__inner \{/);
  assert.match(read('calls.html'), /<body class="calls-page">/);
  assert.doesNotMatch(code('calls.js'), /scrollTo|scrollIntoView|scrollBy/, '這一頁的程式不捲動頁面');
});

test('calls.css：照片不裁切、不加陰影與漸層；這一頁的樣式不寫進 styles.css（首頁只多一個入口連結）', () => {
  const css = read('calls.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /:root/);
  assert.doesNotMatch(css, /url\(|@import|@font-face/, '不載入任何外部資源');
  assert.doesNotMatch(css, /backdrop-filter|linear-gradient|radial-gradient|conic-gradient|box-shadow/, '沒有玻璃效果、漸層、陰影');
  assert.doesNotMatch(css, /transition:\s*all/);
  assert.doesNotMatch(css, /object-position|clip-path|scale\(1\.\d/, '不用位移或放大來裁掉照片的一部分');
  // 比例和格子不同的照片：以寬或高為準整張放進去
  assert.match(css, /\.calls-tile__btn--wide \.calls-tile__img\s*\{\s*width:\s*100%;\s*height:\s*auto;\s*\}/);
  assert.match(css, /\.calls-tile__btn--tall \.calls-tile__img\s*\{\s*width:\s*auto;\s*height:\s*100%;\s*\}/);
  const preludes = [...css.matchAll(/(?:^|[{}])\s*([^{}@]+?)\s*\{/g)].map((m) => m[1].trim()).filter((p) => !/^(from|to|\d+%)$/.test(p));
  for (const prelude of preludes) {
    for (const selector of prelude.split(',').map((s) => s.trim())) {
      assert.match(selector, /^\.calls(?:[-_ .:]|$)/, `calls.css 的選擇器都以 .calls 開頭：「${selector}」`);
    }
  }
  const site = read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(site, /\.calls[-_ {.]/, '視訊回憶頁的樣式都放在 calls.css');
  assert.match(site, /\.gallery-group__more\s*\{/);
});

test('首頁：視訊回憶那一組下面有一個通往 calls.html 的入口（只有連結、沒有圖示），但不載入這一頁的檔案', () => {
  const index = read('index.html');
  assert.equal((index.match(/href="calls\.html"/g) || []).length, 1);
  const block = index.match(/<div class="gallery-group" id="gallery-call">([\s\S]*?)<\/div>\s*<\/div>\s*<\/section>/);
  assert.ok(block, '找不到 #gallery-call');
  assert.match(block[1], /<ul class="gallery" id="gallery-grid-call"[^>]*><\/ul>\s*(?:<!--[\s\S]*?-->\s*)?<p class="gallery-group__more"><a class="link-arrow" href="calls\.html" data-ui="callsEntryCta"><\/a><\/p>\s*$/);
  assert.doesNotMatch(index, /calls\.css|calls\.js|calls-data\.js|photos\/calls\//);
  for (const file of ['letter.html', 'games.html', '404.html']) { assert.doesNotMatch(read(file), /calls\.css|calls\.js|calls-data\.js|photos\/calls\//, file); }
  assert.doesNotMatch(read('app.js') + read('games.js') + read('game-memory.js'), /CALLS_DATA|photos\/calls\//, '首頁與小遊戲不使用這一頁的照片');
  // 首頁原本那一組（10/8 的 9 張）沒有被動到
  assert.equal(DATA.callPhotos.date, '2026-10-08');
  assert.equal(DATA.callPhotos.items.length, 9);
});

test('沒有 JavaScript 時：這一頁只留下提示與字標（nojs.css 把 .calls 收起來）', () => {
  const css = read('nojs.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const hidden = (css.match(/([^{}]+)\{\s*display:\s*none;?\s*\}/g) || []).join('\n');
  assert.match(hidden, /\.calls\b(?![-_])/);
  assert.match(read('calls.html'), /<p class="noscript" lang="ja">[^<]+<\/p>\s*<p class="noscript" lang="zh-Hant">[^<]+<\/p>/);
});

test('不能動的東西沒有被動到：site.roomUrl 仍是 null；公開的檔案裡沒有來源資料夾的說明檔', () => {
  assert.equal(DATA.site.roomUrl, null);
  assert.ok(!fs.existsSync(path.join(DIR, 'manifest.json')) && !fs.existsSync(path.join(DIR, 'README.md')));
  // 原始影片的檔名只出現在來源資料夾的 manifest.json 裡，不可以帶進 repo。
  // 和短片無關的檔案，完全不該提到影片檔。
  for (const file of ['test/calls-jpeg-sha256.json', 'scripts/import_call_stills.py', 'scripts/make_call_images.py']) {
    const text = read(file);
    assert.doesNotMatch(text, /video_time|有聲|原音/, file);
    assert.doesNotMatch(text, /\.(?:mp4|mov|m4v|webm|mkv|avi)\b/i, `${file} 不該提到影片檔`);
  }
  // 會提到短片的檔案（含說明文件、測試與檢查腳本）：提到的影片檔名只能是公開的那種只到編號的檔名，
  // 或說明用的 xxx.mp4、短片.mp4、*.mp4、單獨一個「.mp4」。
  // 做法：副檔名往前一直到空白為止都算同一串，從最後一個斜線、引號或「開」括號之後算起，整串都要符合。
  // 所以編號後面還接著別的字、或以括號結尾的檔名都過不了；寫說明時，檔名或「.mp4」前面請留空白或用引號包起來。
  // 短片沒有聲音，「有聲」「原音」這類字也不該出現在資料與程式裡。
  const mentions = ['calls-data.js', 'calls.js', 'calls.html', 'calls.css', 'data.js', 'test/calls-clip-sha256.json', 'test/clips.test.js', 'test/images.test.js', 'scripts/qa-calls.js', 'scripts/mp4-check.js', 'README.md', 'DESIGN.md', 'SECURITY.md'];
  if (fs.existsSync(path.join(ROOT, 'test/mp4-check.test.js'))) { mentions.push('test/mp4-check.test.js'); }
  const allowed = /^(?:ayaka_\d{4}(?:_c\d)?_\d{2}|xxx|短片|\*)?\.(?:mp4|mov|m4v|webm|mkv|avi)$/i;
  for (const file of mentions) {
    const text = read(file);
    assert.doesNotMatch(text, /video_time/, file);
    if (['calls-data.js', 'calls.js', 'calls.html', 'test/calls-clip-sha256.json'].includes(file)) { assert.doesNotMatch(text, /有聲|原音/, file);}
    const message = (seen) => `${file}：影片的檔名只能是公開的短片（ayaka_月日[_c第幾通]_編號.mp4），不要寫出來源的檔名（看到的是「${seen}」）`;
    for (const m of text.matchAll(/\S*\.(?:mp4|mov|m4v|webm|mkv|avi)\b/gi)) {
      if (m[0][m[0].lastIndexOf('.') - 1] === '\\') { continue; }   // 「\.mp4」是程式裡的正規表示式，下面另外看
      // 檔名從最後一個斜線、引號或「開」括號之後算起；結尾的括號留著，所以以括號結尾的檔名過不了
      const name = m[0].split(/[\/`'"‘“(（「『《〈\[{<=:：,，、。;；|]/).pop();
      assert.match(name, allowed, message(m[0]));
    }
    // 正規表示式裡的「\.mp4」：前面連著的字（到斜線、括號或其他正規表示式的符號為止）也只能是那幾種
    for (const m of text.matchAll(/([^\s'"`\/()|^$\[\]{}*+?\\]*)\\\.(?:mp4|mov|m4v|webm|mkv|avi)\b/gi)) {
      assert.match(m[1], /^(?:|xxx|短片|ayaka_\d{4}(?:_c\d)?_\d{2})$/, message(m[0]));
    }
  }
});
