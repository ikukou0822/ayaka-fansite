// 單元測試：不需要啟動任何服務。node --test tests/unit.spec.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  escapeHtml, cookie, parseCookies, sameOrigin, secretOk, safeEqual, sha256Hex, hmacHex, randomToken, randomHex,
  baseHeaders, readBody, readForm, HttpError, formatDate, formatTime, html, redirect, toHex, requireHttps, HTTPS_REQUIRED,
} from '../shared/util.js';
import { normalizePassword, generatePassword, formatPassword, isInvitationPassword, hashPassword, pepperCheck, PASSWORD_BYTES } from '../shared/password.js';
import { walkJpeg, inspectJpeg, stripJpeg, JFIF_HEADER, adobeSegment } from '../shared/jpeg.js';
import { STRINGS, LANGS, tr } from '../shared/i18n.js';
import { requireAdmin, AccessError } from '../admin/src/access.js';
import { STATIC_FILES } from '../admin/src/static.generated.js';
import visitorWorker from '../visitor/src/index.js';
import adminWorker from '../admin/src/index.js';
import {
  parseEvents, operationOf, summarize, formatReport, validCpu, validLimit, UNREADABLE_URL, OTHER_EVENT, MAIN_OPERATIONS,
  toRecords, outcomeOf, displayPath, isUnsupportedRecord, RECORD_VERSION, UNREADABLE_RECORD, UNSUPPORTED_RECORD,
} from '../scripts/cpu_report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = (name) => new Uint8Array(readFileSync(path.join(ROOT, 'tests', 'fixtures', name)));
const source = (file) => readFileSync(path.join(ROOT, file), 'utf8');
const noComments = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

/* ---------- 文字輸出與 cookie ---------- */

test('escapeHtml 會把 HTML 的特殊字元全部換掉', () => {
  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  assert.equal(escapeHtml(`a & b ' c`), 'a &amp; b &#39; c');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(0), '0');
  assert.ok(!/[<>"']/.test(escapeHtml(`"><img src=x onerror=alert(1)>'`)));
});

test('cookie：一律 Secure、Path=/，預設 HttpOnly 與 SameSite=Lax', () => {
  const c = cookie('__Host-room-session', 'abc', { maxAge: 60 });
  for (const part of ['__Host-room-session=abc', 'Path=/', 'Secure', 'HttpOnly', 'SameSite=Lax', 'Max-Age=60']) { assert.ok(c.split('; ').includes(part), part); }
  assert.ok(!/Domain=/i.test(c), '__Host- 開頭的 cookie 不可以有 Domain');
  assert.ok(!cookie('x', '1', { httpOnly: false }).includes('HttpOnly'));
  assert.ok(cookie('x', '1', { sameSite: 'Strict' }).includes('SameSite=Strict'));
});

test('parseCookies：同名的 cookie 只取第一個', () => {
  const parse = (header) => ({ ...parseCookies(header) });
  assert.deepEqual(parse('a=1; b=two; a=3'), { a: '1', b: 'two' });
  assert.deepEqual(parse(''), {});
  assert.deepEqual(parse(null), {});
  assert.deepEqual(parse('novalue; =x; c=d=e'), { c: 'd=e' });
  assert.deepEqual(parse('__proto__=1; toString=2; ok=3'), { ['__proto__']: '1', toString: '2', ok: '3' });
  assert.equal(parseCookies('x=1').constructor, undefined, '結果沒有繼承任何東西');
});

test('sameOrigin：沒有 Origin、或 Origin 不是本站，都不算', () => {
  const make = (origin) => new Request('https://room.example/login', { method: 'POST', headers: origin ? { Origin: origin } : {} });
  assert.equal(sameOrigin(make('https://room.example')), true);
  assert.equal(sameOrigin(make('https://evil.example')), false);
  assert.equal(sameOrigin(make('http://room.example')), false);
  assert.equal(sameOrigin(make('https://room.example.evil.example')), false);
  assert.equal(sameOrigin(make('null')), false);
  assert.equal(sameOrigin(make(null)), false);
  const withSite = (site) => new Request('https://room.example/login', { method: 'POST', headers: { Origin: 'https://room.example', 'Sec-Fetch-Site': site } });
  assert.equal(sameOrigin(withSite('same-origin')), true);
  for (const site of ['cross-site', 'same-site', 'none']) { assert.equal(sameOrigin(withSite(site)), false, site); }
});

test('secretOk：金鑰至少要 32 個字', () => {
  assert.equal(secretOk('x'.repeat(32)), true);
  assert.equal(secretOk('x'.repeat(31)), false);
  assert.equal(secretOk(undefined), false);
  assert.equal(secretOk(''), false);
});

test('safeEqual、雜湊與隨機值', async () => {
  assert.equal(await safeEqual('abc', 'abc'), true);
  assert.equal(await safeEqual('abc', 'abd'), false);
  assert.equal(await safeEqual('abc', 'abcd'), false);
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(await hmacHex('key', 'The quick brown fox jumps over the lazy dog'), 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
  assert.match(randomToken(32), /^[A-Za-z0-9_-]{43}$/);
  assert.match(randomHex(16), /^[a-f0-9]{32}$/);
  assert.equal(new Set(Array.from({ length: 200 }, () => randomToken(32))).size, 200);
});

test('每個回應都帶：不快取、內容安全政策、不給嵌入、不給收錄', () => {
  const h = baseHeaders();
  assert.equal(h['Cache-Control'], 'private, no-store');
  assert.equal(h['X-Content-Type-Options'], 'nosniff');
  assert.equal(h['X-Frame-Options'], 'DENY');
  assert.equal(h['Referrer-Policy'], 'same-origin', '不能是 no-referrer：瀏覽器會把表單的 Origin 送成 null');
  assert.match(h['X-Robots-Tag'], /noindex/);
  const csp = h['Content-Security-Policy'];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /form-action 'self'/);
  assert.ok(!/unsafe-inline|unsafe-eval|\*|https?:|data:/.test(csp), 'CSP 不可以放寬');
  assert.ok(!/connect-src/.test(csp));
  assert.match(baseHeaders({ connect: true })['Content-Security-Policy'], /connect-src 'self'/);
  assert.equal(html('<p>x</p>').headers.get('cache-control'), 'private, no-store');
  assert.equal(redirect('/').status, 303);
});

test('readForm：只收一般表單，而且有大小上限', async () => {
  const make = (body, type = 'application/x-www-form-urlencoded') => new Request('https://room.example/reply', { method: 'POST', headers: { 'Content-Type': type }, body });
  assert.equal((await readForm(make('a=1&b=%E5%BD%A9'))).get('b'), '彩');
  await assert.rejects(readForm(make('{"a":1}', 'application/json')), (e) => e instanceof HttpError && e.status === 415);
  await assert.rejects(readForm(make('a=1', 'multipart/form-data; boundary=x')), (e) => e instanceof HttpError && e.status === 415);
  await assert.rejects(readForm(make('a=' + 'x'.repeat(5000)), 4096), (e) => e instanceof HttpError && e.status === 413);
});

/** 一塊一塊送出內容的串流，並記下被讀了幾塊、有沒有被取消（用來確認伺服器沒有把整個內容讀完） */
function countedStream(chunkBytes, chunks) {
  const seen = { pulled: 0, cancelled: false };
  const stream = new ReadableStream({
    pull(controller) {
      if (seen.pulled >= chunks) { controller.close(); return; }
      seen.pulled += 1;
      controller.enqueue(new Uint8Array(chunkBytes).fill(0x61));
    },
    cancel() { seen.cancelled = true; },
  }, { highWaterMark: 0 });
  return { stream, seen };
}
const streamed = (stream, headers = {}) => new Request('https://room.example/reply', { method: 'POST', body: stream, duplex: 'half', headers });
const tooLarge = (e) => e instanceof HttpError && e.status === 413;

test('readBody：沒有 Content-Length 的超額串流，讀到上限就停，不會把整個內容讀完', async () => {
  // 256 塊 × 16 KiB = 4 MiB 的內容，上限 32 KiB：讀到第 3 塊（48 KiB）就超過了
  const { stream, seen } = countedStream(16 * 1024, 256);
  const request = streamed(stream);
  assert.equal(request.headers.get('content-length'), null, '這個請求沒有 Content-Length');
  await assert.rejects(readBody(request, 32 * 1024), tooLarge);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(seen.pulled >= 3 && seen.pulled <= 6, `只讀了 ${seen.pulled} 塊（全部有 256 塊）`);
  assert.equal(seen.cancelled, true, '剩下的內容被取消，不再讀取');
});

test('readBody：Content-Length 只用來提早拒絕；寫得比實際小也騙不過去', async () => {
  // 宣告的長度已經超過上限：一塊都不讀
  const declared = countedStream(1024, 4);
  await assert.rejects(readBody(streamed(declared.stream, { 'Content-Length': String(10 * 1024 * 1024) }), 4096), tooLarge);
  assert.equal(declared.seen.pulled, 0);
  // 宣告 10 個位元組，實際送 64 KiB：照實際讀到的量判斷
  const lying = countedStream(8 * 1024, 8);
  await assert.rejects(readBody(streamed(lying.stream, { 'Content-Length': '10' }), 16 * 1024), tooLarge);
  assert.ok(lying.seen.pulled <= 5, `只讀了 ${lying.seen.pulled} 塊`);
});

test('readBody：剛好在上限以內的內容完整讀出', async () => {
  const exact = await readBody(streamed(countedStream(1000, 4).stream), 4000);
  assert.ok(exact instanceof Uint8Array);
  assert.equal(exact.byteLength, 4000);
  assert.ok(exact.every((b) => b === 0x61));
  await assert.rejects(readBody(streamed(countedStream(1000, 4).stream), 3999), tooLarge);
  assert.equal((await readBody(new Request('https://room.example/x', { method: 'POST' }), 10)).byteLength, 0, '沒有內容');
  assert.equal(new TextDecoder().decode(await readBody(new Request('https://room.example/x', { method: 'POST', body: 'a=1' }), 10)), 'a=1');
});

test('日期與時間的寫法', () => {
  assert.equal(formatDate('2026-11-14', 'ja'), '2026年11月14日');
  assert.equal(formatDate('2026-11-14', 'zh'), '2026 年 11 月 14 日');
  assert.equal(formatDate('', 'ja'), '');
  assert.equal(formatTime(Date.UTC(2026, 10, 14, 15, 5) / 1000), '2026-11-15 00:05');   // 日本時間 = UTC+9
});

/* ---------- 訪客密碼 ---------- */

const SAMPLE_PW = '0f3a-9c7e-51d2-b846-e0a7-3f19-c25d-8b64';          // 測試用的固定值，不是任何正式密碼
const SAMPLE_PW_PLAIN = SAMPLE_PW.replace(/-/g, '');

test('密碼的正規化：大小寫、空白、連字號、全形都算同一組', () => {
  assert.equal(normalizePassword(SAMPLE_PW), SAMPLE_PW_PLAIN);
  const fullWidth = SAMPLE_PW.replace(/[0-9a-f]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).replace(/-/g, String.fromCharCode(0xff0d));
  assert.notEqual(fullWidth, SAMPLE_PW);
  for (const variant of [SAMPLE_PW.toUpperCase(), ' ' + SAMPLE_PW.replace(/-/g, ' ') + ' ', SAMPLE_PW_PLAIN + '\n', SAMPLE_PW.replace(/-/g, '・'), SAMPLE_PW.replace(/-/g, '—'), SAMPLE_PW.replace(/-/g, '‐'), fullWidth]) {
    assert.equal(normalizePassword(variant), SAMPLE_PW_PLAIN, JSON.stringify(variant));
  }
  // 從訊息裡複製時連引號、括號、句號一起選到
  for (const variant of [`「${SAMPLE_PW}」`, `"${SAMPLE_PW}"`, `${SAMPLE_PW}。`, `（${SAMPLE_PW}）`, `『${SAMPLE_PW.replace(/-/g, ' ')}』！`, `'${SAMPLE_PW}'.`]) {
    assert.equal(normalizePassword(variant), SAMPLE_PW_PLAIN, JSON.stringify(variant));
  }
  assert.notEqual(normalizePassword('合言葉：' + SAMPLE_PW), SAMPLE_PW_PLAIN, '前面多了別的字就不是同一組');
  assert.equal(normalizePassword(null), '');
  assert.equal(normalizePassword('   -  '), '');
  assert.equal(normalizePassword('「」。！'), '');
});

test('邀請密碼：16 個位元組直接取自系統亂數（128 bit），寫成 8 組十六進位字', () => {
  assert.equal(PASSWORD_BYTES, 16);
  const made = Array.from({ length: 300 }, () => generatePassword());
  for (const pw of made) { assert.match(pw, /^([0-9a-f]{4}-){7}[0-9a-f]{4}$/); }
  assert.equal(new Set(made).size, 300);
  // 16 種字都會出現，而且每一個位置都不是固定的
  assert.equal(new Set(made.join('').replace(/-/g, '')).size, 16);
  for (let i = 0; i < 39; i++) { if (made[0][i] !== '-') { assert.ok(new Set(made.map((pw) => pw[i])).size > 8, `第 ${i} 個字`); } }

  // 產生的過程：向 crypto.getRandomValues 要剛好 16 個位元組，原封不動地寫成十六進位（沒有取餘數、沒有查表、沒有丟掉位元）
  const original = crypto.getRandomValues;
  const calls = [];
  crypto.getRandomValues = (array) => { calls.push(array.length); for (let i = 0; i < array.length; i++) { array[i] = (i * 37 + 11) & 0xff; } return array; };
  try {
    assert.equal(generatePassword(), '0b30-557a-9fc4-e90e-3358-7da2-c7ec-1136');
  } finally { crypto.getRandomValues = original; }
  assert.deepEqual(calls, [16]);
  const code = noComments(source('shared/password.js'));
  assert.ok(!/Math\.random/.test(code), '不可以用 Math.random');
});

test('貼上時的整理不會減少隨機性：整理後的結果和那 16 個位元組一對一', () => {
  // 整理後 = 位元組的十六進位寫法。十六進位寫法和位元組本來就是一對一，所以 2^128 種密碼整理之後仍然是 2^128 種
  const samples = [new Uint8Array(16), new Uint8Array(16).fill(0xff), Uint8Array.from({ length: 16 }, (_, i) => i), Uint8Array.from({ length: 16 }, (_, i) => 0xf0 | i),
    Uint8Array.from({ length: 16 }, (_, i) => (i % 2 ? 0xaa : 0x0a)), ...Array.from({ length: 200 }, () => crypto.getRandomValues(new Uint8Array(16)))];
  for (const bytes of samples) {
    const pw = formatPassword(bytes);
    assert.equal(normalizePassword(pw), toHex(bytes));
    assert.equal(normalizePassword(pw).length, 32);
    assert.ok(isInvitationPassword(pw) && isInvitationPassword(pw.toUpperCase()) && isInvitationPassword(pw.replace(/-/g, ' ')));
  }
  // 只差一個位元的兩組密碼，整理之後仍然不同
  for (let bit = 0; bit < 128; bit++) {
    const a = new Uint8Array(16), b = new Uint8Array(16);
    b[bit >> 3] = 1 << (bit & 7);
    assert.notEqual(normalizePassword(formatPassword(a)), normalizePassword(formatPassword(b)), `第 ${bit} 個位元`);
  }
  assert.throws(() => formatPassword(new Uint8Array(15)));
  assert.throws(() => formatPassword(new Uint8Array(17)));
});

test('登入只受理邀請密碼的格式：一般的長句、舊格式、長度不對的都不算', () => {
  for (const other of ['welcomeeverybodyhere', 'kase-moni-tuha-rike-soya-nube', 'correct horse battery staple', 'ayaka-niziu-20030620-withu', '12345678901234567890',
    SAMPLE_PW_PLAIN.slice(0, 31), SAMPLE_PW_PLAIN + '0', SAMPLE_PW_PLAIN.slice(0, 31) + 'g', '', null, undefined]) {
    assert.equal(isInvitationPassword(other), false, String(other));
  }
  assert.equal(isInvitationPassword(SAMPLE_PW), true);
  // 沒有任何「自己取密碼」或「檢查密碼強度」的程式留下來
  const password = source('shared/password.js'), admin = source('admin/src/index.js');
  for (const gone of ['weaknesses', 'MIN_LENGTH', 'GUESSABLE']) { assert.ok(!password.includes(gone) && !admin.includes(gone), gone); }
  assert.ok(!admin.includes('/access/set'), '管理端沒有設定任意密碼的入口');
  assert.ok(!/name="password"/.test(admin), '管理頁沒有輸入密碼的欄位');
});

test('存進資料庫的是加了金鑰的雜湊：同樣的密碼、不同的金鑰，結果不同', async () => {
  const a = await hashPassword('p'.repeat(40), SAMPLE_PW);
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.equal(a, await hashPassword('p'.repeat(40), SAMPLE_PW.toUpperCase().replace(/-/g, ' ')));
  assert.notEqual(a, await hashPassword('q'.repeat(40), SAMPLE_PW));
  assert.notEqual(a, await hashPassword('p'.repeat(40), SAMPLE_PW.slice(0, -1) + '5'));
  assert.notEqual(a, await sha256Hex(SAMPLE_PW_PLAIN), '不是單純的 SHA-256');
  // 金鑰的檢查值：同一把金鑰結果相同、不同金鑰結果不同，而且和任何密碼的雜湊都不一樣
  assert.equal(await pepperCheck('p'.repeat(40)), await pepperCheck('p'.repeat(40)));
  assert.notEqual(await pepperCheck('p'.repeat(40)), await pepperCheck('q'.repeat(40)));
  assert.notEqual(await pepperCheck('p'.repeat(40)), await hashPassword('p'.repeat(40), 'pepper-check:v1'));
});

/* ---------- JPEG：只留下影像本身 ---------- */

const has = (bytes, textValue) => Buffer.from(bytes).includes(Buffer.from(textValue, 'latin1'));
const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const join = (...parts) => new Uint8Array(Buffer.concat(parts.map((part) => Buffer.from(part))));
/** 一個區段：FF、標記、長度（含長度欄位自己的 2 個位元組）、內容 */
const segment = (marker, payload) => {
  const body = typeof payload === 'string' ? Buffer.from(payload, 'latin1') : Buffer.from(payload);
  return Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body]);
};
/** JFIF 檔頭（可以帶縮圖與多餘的資料） */
const jfif = ({ version = [1, 1], units = 0, x = 1, y = 1, thumb = [0, 0], thumbData = null, extra = '' } = {}) => segment(0xe0, Buffer.concat([
  Buffer.from('JFIF\0', 'latin1'), Buffer.from([version[0], version[1], units, x >> 8, x & 0xff, y >> 8, y & 0xff, thumb[0], thumb[1]]),
  thumbData || Buffer.alloc(3 * thumb[0] * thumb[1], 0x5a), Buffer.from(extra, 'latin1'),
]));
const adobe = ({ transform = 1, version = 100, flags0 = 0, flags1 = 0, extra = '' } = {}) => segment(0xee, Buffer.concat([
  Buffer.from('Adobe', 'latin1'), Buffer.from([version >> 8, version & 0xff, flags0 >> 8, flags0 & 0xff, flags1 >> 8, flags1 & 0xff, transform]), Buffer.from(extra, 'latin1'),
]));
const HEADER_END = 2 + JFIF_HEADER.length;     // 範例圖的開頭是 SOI ＋ 固定的 JFIF 檔頭
/** 把範例圖原本的 JFIF 檔頭換成別的區段（不給就是拿掉檔頭） */
const withHeader = (base, ...segments) => join(base.subarray(0, 2), ...segments, base.subarray(HEADER_END));
const insertAt = (base, at, extra) => join(base.subarray(0, at), extra, base.subarray(at));
const pieceOf = (bytes, marker, nth = 0) => walkJpeg(bytes).pieces.filter((piece) => piece.marker === marker)[nth];

test('乾淨的範例圖：是 JPEG、尺寸正確、沒有要去掉的東西', () => {
  for (const [name, w, h] of [['sample-1-full.jpg', 1200, 1500], ['sample-1-thumb.jpg', 640, 800], ['sample-3-full.jpg', 1500, 1000], ['sample-3-thumb.jpg', 800, 533], ['gray.jpg', 96, 64]]) {
    const info = inspectJpeg(fixture(name));
    assert.deepEqual(info, { ok: true, width: w, height: h, meta: [] }, name);
    const stripped = stripJpeg(fixture(name));
    assert.ok(same(stripped.bytes, fixture(name)), '沒有東西可去掉時，內容不變');
    assert.ok(same(fixture(name).subarray(0, HEADER_END), join([0xff, 0xd8], JFIF_HEADER)), `${name} 的開頭是固定的 JFIF 檔頭`);
  }
});

test('塞滿中繼資料的圖：每一種都找得到，去掉之後影像資料不變', () => {
  const dirty = fixture('with-metadata.jpg');
  assert.ok(has(dirty, 'TestPhone 99') && has(dirty, 'Tokyo Tower') && has(dirty, 'private note in XMP') && has(dirty, 'TRAILER-DATA'), '測試檔本身要有這些資料');
  const info = inspectJpeg(dirty);
  assert.equal(info.ok, true);
  assert.deepEqual(info.meta, ['Exif', 'XMP', 'ICC', 'comment', 'trailing-data']);

  const clean = stripJpeg(dirty);
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.removed, ['Exif', 'XMP', 'ICC', 'comment', 'trailing-data']);
  assert.deepEqual([clean.width, clean.height], [600, 400]);
  assert.deepEqual(inspectJpeg(clean.bytes), { ok: true, width: 600, height: 400, meta: [] });
  for (const leak of ['Exif', 'TestPhone', 'Tokyo Tower', 'private note', 'ICC_PROFILE', 'TRAILER', 'xmpmeta', '2026:11:14']) {
    assert.ok(!has(clean.bytes, leak), `去掉之後不應該還有「${leak}」`);
  }
  assert.equal(clean.bytes[clean.bytes.length - 2], 0xff);
  assert.equal(clean.bytes[clean.bytes.length - 1], 0xd9);
  // 無損：剩下的位元組，就是原檔裡留下來的那幾段，一個位元組都沒有改
  const walked = walkJpeg(dirty);
  assert.ok(walked.pieces.every((piece) => !piece.bytes), '這個檔案的檔頭本來就是固定格式，沒有需要重寫的部分');
  assert.ok(same(clean.bytes, join(...walked.pieces.map((piece) => dirty.subarray(piece.start, piece.end)))));
  assert.deepEqual([...new Set(walked.pieces.map((piece) => piece.marker))].sort(), [0xc0, 0xc4, 0xd8, 0xd9, 0xda, 0xdb, 0xe0], '留下來的只有白名單上的區段');
});

test('手機照片（有 GPS 與方向）：座標會被去掉', () => {
  const clean = stripJpeg(fixture('phone-like.jpg'));
  assert.deepEqual(clean.removed, ['Exif']);
  assert.ok(!has(clean.bytes, 'Exif') && !has(clean.bytes, 'TestPhone'));
});

test('藏在比較少見位置的中繼資料也會被找到', () => {
  const base = fixture('sample-3-full.jpg');                // 漸進式 JPEG：有好幾段掃描資料
  const scans = walkJpeg(base).pieces.filter((piece) => piece.marker === 0xda);
  assert.ok(scans.length > 1, '這張測試圖要是漸進式的');

  // 兩段掃描資料之間
  const late = insertAt(base, scans[1].start, segment(0xe1, 'Exif\0\0hidden-between-scans'));
  assert.deepEqual(inspectJpeg(late).meta, ['Exif']);
  assert.ok(same(stripJpeg(late).bytes, base));
  // 其他種類：IPTC、多張圖、JFXX 縮圖、第二個 JFIF 檔頭、不認得的 APP、註解、JPGn
  for (const [extra, label] of [[segment(0xed, 'Photoshop 3.0\0iptc'), 'IPTC'], [segment(0xe2, 'MPF\0second-image'), 'MPF'], [segment(0xe0, 'JFXX\0\x13thumb'), 'APP0-extension'],
    [jfif({ thumb: [2, 2] }), 'APP0-extension'], [segment(0xe5, 'vendor-data'), 'APP5'], [segment(0xef, 'x'), 'APP15'], [segment(0xee, 'not-adobe-data'), 'APP14'],
    [segment(0xee, 'Adobe\0d'), 'APP14'], [segment(0xfe, 'note'), 'comment'], [segment(0xf7, 'jpg-extension'), 'JPG7'], [segment(0xfd, ''), 'JPG13']]) {
    for (const at of [scans[0].start, HEADER_END]) {
      const crafted = insertAt(base, at, extra);
      assert.deepEqual(inspectJpeg(crafted).meta, [label]);
      assert.ok(same(stripJpeg(crafted).bytes, base), label);
    }
  }
  // 掃描資料開始之後才出現的 JFIF 檔頭或 Adobe 標記不算數（解碼器也不會看），一樣去掉
  assert.deepEqual(inspectJpeg(insertAt(base, scans[1].start, adobe())).meta, ['APP14']);
  assert.ok(same(stripJpeg(insertAt(base, scans[1].start, adobe())).bytes, base));
  // 標記前面的填充位元組、掃描資料後面的填充位元組
  for (const at of [HEADER_END, scans[0].start, scans[1].start, base.length - 2]) {
    const padded = insertAt(base, at, [0xff, 0xff, 0xff]);
    assert.deepEqual(inspectJpeg(padded).meta, ['padding'], `填充在位置 ${at}`);
    assert.ok(same(stripJpeg(padded).bytes, base));
  }
  // 檔尾接了第二個檔案
  const doubled = join(base, fixture('with-metadata.jpg'));
  assert.deepEqual(inspectJpeg(doubled).meta, ['trailing-data']);
  assert.ok(same(stripJpeg(doubled).bytes, base));
});

test('JFIF 檔頭一律重寫成固定內容：內嵌的縮圖、多餘的資料、解析度欄位都不會留下來', () => {
  const base = fixture('sample-3-thumb.jpg');
  // 合法的內嵌縮圖：4×3 個像素、每個像素 3 個位元組（這裡用看得出來的字當作縮圖資料）
  const thumbData = Buffer.from('THUMBNAIL-PIXELS-OF-THE-ORIGINAL-PIC!', 'latin1').subarray(0, 36);
  const cases = [
    ['合法的內嵌縮圖', jfif({ thumb: [4, 3], thumbData }), ['JFIF-thumbnail'], 'THUMBNAIL-PIXELS'],
    ['檔頭後面多塞的資料', jfif({ extra: 'EXTRA-PAYLOAD-AFTER-HEADER' }), ['JFIF-extra-data'], 'EXTRA-PAYLOAD'],
    ['縮圖加上多塞的資料', jfif({ thumb: [4, 3], thumbData, extra: 'EXTRA-PAYLOAD-AFTER-THUMB' }), ['JFIF-thumbnail', 'JFIF-extra-data'], 'EXTRA-PAYLOAD'],
    ['宣告有縮圖但資料不夠長', jfif({ thumb: [200, 200], thumbData: Buffer.from('SHORT-THUMB', 'latin1') }), ['JFIF-thumbnail', 'JFIF-extra-data'], 'SHORT-THUMB'],
    ['解析度欄位（300 dpi）', jfif({ version: [1, 2], units: 1, x: 300, y: 300 }), ['JFIF-header'], null],
    ['解析度欄位被拿來放資料', jfif({ units: 2, x: 0x4849, y: 0x4445 }), ['JFIF-header'], null],
  ];
  for (const [name, header, expected, leak] of cases) {
    const crafted = withHeader(base, header);
    if (leak) { assert.ok(has(crafted, leak), `${name}：測試檔本身要有這段資料`); }
    const info = inspectJpeg(crafted);
    assert.deepEqual(info, { ok: true, width: 800, height: 533, meta: expected }, name);
    const clean = stripJpeg(crafted);
    assert.deepEqual(clean.removed, expected, name);
    assert.ok(same(clean.bytes, base), `${name}：清理後和乾淨的範例圖一模一樣`);
    assert.ok(same(clean.bytes.subarray(2, HEADER_END), JFIF_HEADER), `${name}：檔頭是固定的 18 個位元組`);
    if (leak) { assert.ok(!has(clean.bytes, leak), `${name}：清理後不應該還有「${leak}」`); }
    assert.deepEqual(inspectJpeg(clean.bytes).meta, [], name);
  }
  assert.deepEqual([...JFIF_HEADER], [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  // 來源檔沒有 JFIF 檔頭時不會自己加一個（加了反而可能改變顏色的解讀）
  const bare = withHeader(base);
  assert.deepEqual(inspectJpeg(bare).meta, []);
  assert.ok(same(stripJpeg(bare).bytes, bare));
  assert.ok(!has(stripJpeg(bare).bytes, 'JFIF'));
});

test('Adobe 色彩標記：只留「色彩轉換方式」，其餘重寫；內容不合理就整個檔案不收', () => {
  const base = fixture('sample-3-thumb.jpg');
  const canonical = adobeSegment(1);
  assert.deepEqual([...canonical], [0xff, 0xee, 0x00, 0x0e, 0x41, 0x64, 0x6f, 0x62, 0x65, 0x00, 0x64, 0x00, 0x00, 0x00, 0x00, 0x01]);
  const plain = withHeader(base, canonical);                      // 沒有 JFIF、只有固定格式的 Adobe 標記
  assert.deepEqual(inspectJpeg(plain).meta, []);
  assert.ok(same(stripJpeg(plain).bytes, plain));
  for (const [name, marker, expected, leak] of [
    ['後面多塞的資料', adobe({ extra: 'HIDDEN-IN-ADOBE-SEGMENT' }), ['Adobe-extra-data'], 'HIDDEN-IN-ADOBE'],
    ['旗標欄位被拿來放資料', adobe({ flags0: 0x4849, flags1: 0x4445 }), ['Adobe-header'], null],
    ['版本欄位不同', adobe({ version: 101 }), ['Adobe-header'], null],
  ]) {
    const crafted = withHeader(base, marker);
    assert.deepEqual(inspectJpeg(crafted).meta, expected, name);
    const clean = stripJpeg(crafted);
    assert.ok(same(clean.bytes, plain), `${name}：清理後只剩固定格式的標記`);
    if (leak) { assert.ok(has(crafted, leak) && !has(clean.bytes, leak), name); }
  }
  // 「不轉換」（RGB）的標記：值保留下來（拿掉會改變顏色的解讀）
  const rgb = withHeader(base, adobe({ transform: 0, extra: 'x' }));
  assert.deepEqual(inspectJpeg(rgb).meta, ['Adobe-extra-data']);
  assert.ok(same(stripJpeg(rgb).bytes, withHeader(base, adobeSegment(0))));
  // JFIF 與 Adobe（YCbCr）同時存在：兩個都留，各自是固定格式
  const both = insertAt(base, HEADER_END, adobe({ flags0: 0xc000 }));
  assert.deepEqual(inspectJpeg(both).meta, ['Adobe-header']);
  assert.ok(same(stripJpeg(both).bytes, insertAt(base, HEADER_END, canonical)));
  // 不合理的內容：沒有定義的轉換方式、四個色版用的 YCCK、和 JFIF 檔頭互相矛盾
  for (const [name, crafted] of [['轉換方式 2（YCCK）', withHeader(base, adobe({ transform: 2 }))], ['轉換方式 7', withHeader(base, adobe({ transform: 7 }))],
    ['轉換方式 255', withHeader(base, adobe({ transform: 255 }))], ['有 JFIF 又標示不轉換', insertAt(base, HEADER_END, adobe({ transform: 0 }))]]) {
    assert.deepEqual(inspectJpeg(crafted), { ok: false, reason: 'bad-adobe' }, name);
    assert.deepEqual(stripJpeg(crafted), { ok: false, reason: 'bad-adobe' }, name);
  }
  // 只有一個色版（灰階）時用不到這個標記：去掉
  const gray = fixture('gray.jpg');
  const grayAdobe = insertAt(gray, HEADER_END, adobe({ transform: 0 }));
  assert.deepEqual(inspectJpeg(grayAdobe).meta, ['Adobe']);
  assert.ok(same(stripJpeg(grayAdobe).bytes, gray));
});

test('瀏覽器不支援或不認得的格式，整個檔案不收', () => {
  assert.deepEqual(inspectJpeg(fixture('cmyk.jpg')), { ok: false, reason: 'unsupported' }, '四個色版（CMYK）');
  const base = fixture('sample-3-thumb.jpg');
  const frame = pieceOf(base, 0xc0), table = pieceOf(base, 0xdb), scan = pieceOf(base, 0xda);
  const patched = (at, value) => { const copy = new Uint8Array(base); copy[at] = value; return copy; };
  for (const [name, crafted, reason] of [
    ['無失真編碼（SOF3）', patched(frame.start + 1, 0xc3), 'unsupported'],
    ['算術編碼（SOF9）', patched(frame.start + 1, 0xc9), 'unsupported'],
    ['階層式（SOF5）', patched(frame.start + 1, 0xc5), 'unsupported'],
    ['12 bit', patched(frame.start + 4, 12), 'unsupported'],
    ['DNL 區段', insertAt(base, scan.start, segment(0xdc, [0x02, 0x15])), 'unsupported'],
    ['算術編碼的設定（DAC）', insertAt(base, scan.start, segment(0xcc, [0x00, 0x10])), 'unsupported'],
    ['保留的標記（02）', insertAt(base, table.start, [0xff, 0x02]), 'corrupt'],
    ['TEM', insertAt(base, table.start, [0xff, 0x01]), 'corrupt'],
    ['掃描資料以外的 RST', insertAt(base, table.start, [0xff, 0xd0]), 'corrupt'],
    ['第二個 SOI', insertAt(base, table.start, [0xff, 0xd8]), 'corrupt'],
    ['兩個影像格式（SOF）', insertAt(base, scan.start, base.subarray(frame.start, frame.end)), 'corrupt'],
    ['掃描資料前沒有影像格式', join(base.subarray(0, frame.start), base.subarray(frame.end)), 'corrupt'],
    ['寬度是 0', patched(frame.start + 7, 0) && (() => { const c = new Uint8Array(base); c[frame.start + 7] = 0; c[frame.start + 8] = 0; return c; })(), 'no-image'],
  ]) {
    assert.deepEqual(inspectJpeg(crafted), { ok: false, reason }, name);
    assert.equal(stripJpeg(crafted).ok, false, name);
  }
});

test('表格或區段的長度和內容對不上（後面多塞了資料），整個檔案不收', () => {
  const base = fixture('sample-3-thumb.jpg');
  /** 在某個區段的內容後面多塞幾個位元組，並把長度欄位改成新的長度 */
  const stuffed = (piece, extra, headerOnly = false) => {
    const length = (base[piece.start + 2] << 8) | base[piece.start + 3];
    const end = headerOnly ? piece.start + 2 + length : piece.end;
    const grown = length + extra.length;
    return join(base.subarray(0, piece.start + 2), [grown >> 8, grown & 0xff], base.subarray(piece.start + 4, end), extra, base.subarray(end));
  };
  const hidden = Buffer.from('HIDDEN', 'latin1'), zeros = [0, 0, 0];
  for (const [name, crafted] of [
    ['量化表後面多了資料', stuffed(pieceOf(base, 0xdb), hidden)], ['量化表後面多了幾個 0', stuffed(pieceOf(base, 0xdb, 1), zeros)],
    ['霍夫曼表後面多了資料', stuffed(pieceOf(base, 0xc4), hidden)], ['霍夫曼表後面多了幾個 0', stuffed(pieceOf(base, 0xc4, 2), zeros)],
    ['影像格式後面多了資料', stuffed(pieceOf(base, 0xc0), hidden)],
    ['掃描的開頭多了資料', stuffed(pieceOf(base, 0xda), hidden, true)],
    ['重新開始的間隔長度不對', insertAt(base, pieceOf(base, 0xda).start, segment(0xdd, [0, 8, 0x48, 0x49]))],
  ]) {
    assert.deepEqual(inspectJpeg(crafted), { ok: false, reason: 'corrupt' }, name);
  }
  // 長度正確的「重新開始的間隔」是影像的一部分，留著
  const withInterval = insertAt(base, pieceOf(base, 0xda).start, segment(0xdd, [0, 0]));
  assert.deepEqual(inspectJpeg(withInterval).meta, []);
  assert.ok(same(stripJpeg(withInterval).bytes, withInterval));
});

test('清理的結果是固定的：meta 是空的 ⟺ 一個位元組都不變；再清理一次也不會變', () => {
  const base = fixture('sample-3-thumb.jpg'), progressive = fixture('sample-3-full.jpg');
  const inputs = [base, progressive, fixture('gray.jpg'), fixture('with-metadata.jpg'), fixture('phone-like.jpg'), withHeader(base), withHeader(base, adobeSegment(1)),
    withHeader(base, jfif({ thumb: [3, 3] })), withHeader(base, jfif({ units: 1, x: 72, y: 72 })), withHeader(base, adobe({ extra: 'zz' })),
    insertAt(base, HEADER_END, segment(0xe1, 'Exif\0\0abc')), insertAt(base, 2, [0xff]), join(base, [0x00]), insertAt(progressive, HEADER_END, segment(0xfe, 'c')),
    insertAt(base, HEADER_END, adobe({ flags0: 1 }))];
  for (const [index, input] of inputs.entries()) {
    const info = inspectJpeg(input), clean = stripJpeg(input);
    assert.ok(info.ok && clean.ok, `第 ${index} 個輸入`);
    assert.equal(info.meta.length === 0, same(clean.bytes, input), `第 ${index} 個輸入：meta = ${JSON.stringify(info.meta)}`);
    const again = stripJpeg(clean.bytes);
    assert.deepEqual(again.removed, [], `第 ${index} 個輸入：清理後就沒有要去掉的東西`);
    assert.ok(same(again.bytes, clean.bytes));
    assert.deepEqual([info.width, info.height], [clean.width, clean.height]);
    // 留下來的區段只有：SOI、固定的 JFIF／Adobe、量化表、霍夫曼表、影像格式、間隔、掃描資料、EOI
    for (const piece of walkJpeg(clean.bytes).pieces) { assert.ok([0xd8, 0xe0, 0xee, 0xdb, 0xc4, 0xc0, 0xc1, 0xc2, 0xdd, 0xda, 0xd9].includes(piece.marker), piece.marker.toString(16)); }
  }
});

test('不是 JPEG、或檔案不完整，都不收', () => {
  assert.deepEqual(inspectJpeg(fixture('not-a-jpeg.png')), { ok: false, reason: 'not-jpeg' });
  assert.equal(inspectJpeg(new Uint8Array(0)).ok, false);
  assert.equal(inspectJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])).ok, false, '只有檔頭檔尾、沒有影像');
  const base = fixture('sample-3-thumb.jpg');
  assert.equal(stripJpeg(base.subarray(0, base.length - 2)).ok, false, '少了結尾');
  assert.equal(stripJpeg(base.subarray(0, 300)).ok, false, '被截斷');
  for (let cut = 3; cut < 700; cut += 7) { assert.equal(stripJpeg(base.subarray(0, cut)).ok, false, `截到第 ${cut} 個位元組`); }
  const broken = new Uint8Array(base); broken[2] = 0x00;
  assert.equal(stripJpeg(broken).ok, false);
  assert.equal(stripJpeg(new TextEncoder().encode('<html><script>alert(1)</script></html>')).ok, false);
});

/* ---------- 畫面文字 ---------- */

test('畫面上的每一句都有日文與中文', () => {
  for (const [key, entry] of Object.entries(STRINGS)) {
    for (const lang of LANGS) { assert.ok(typeof entry[lang] === 'string' && entry[lang].length > 0, `${key}.${lang}`); }
    const slots = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
    assert.equal(slots(entry.ja), slots(entry.zh), `${key} 的參數兩種語言要一樣`);
  }
  assert.equal(tr('replyTooLong', 'ja', { max: 2000 }), '2000文字以内で入力してください。');
  assert.equal(tr('no-such-key', 'ja'), 'no-such-key');
});

test('沒有收到「已經存好」的確認時，畫面上不把話說死：不說沒有送出，只說無法確認、內容留著、可以繼續送出', () => {
  // 這幾句出現的時候，那一則回覆有可能其實已經存好、只是成功的回應沒有送到（斷線、逾時、伺服器錯誤，
  // 或前一次是那樣、這一次才遇到登入過期或表單過期）
  const UNCONFIRMED = ['replyFailed', 'replyExpired', 'replySession', 'replySessionGate', 'draftLabel', 'draftRestored'];
  // 斷定「沒有送出」的說法（「有沒有送出」是在問，不算）
  const NOT_SENT = { ja: /送信できませんでした|送信されていません|送信されていない|送信に失敗|未送信/, zh: /(?<!有)沒有送出|還沒送出|尚未送出|未送出|送出失敗/ };
  const UNSURE = { ja: /確認でき(ませんでした|ていません|ていない)/, zh: /無法確認|還沒確認/ };
  const KEPT = { ja: /残っています/, zh: /留著|留在/ };
  const CONTINUE = { ja: /「送信する」を押|送信を続けられます/, zh: /再按一次「送出」|繼續送出/ };
  for (const key of UNCONFIRMED) {
    for (const lang of LANGS) {
      const text = STRINGS[key][lang];
      assert.doesNotMatch(text, NOT_SENT[lang], `${key}.${lang} 不可以斷定沒有送出`);
      assert.match(text, UNSURE[lang], `${key}.${lang} 要說明無法確認送出的結果`);
      if (key === 'draftLabel') { continue; }                  // 標籤只有一個名詞
      assert.match(text, KEPT[lang], `${key}.${lang} 要說明內容還留著`);
      assert.match(text, CONTINUE[lang], `${key}.${lang} 要說明可以繼續送出`);
    }
  }
  // 檢查用的規則本身要抓得到原本的寫法（修正前的四句）
  for (const old of ['送信できませんでした。入力した内容はそのまま残っています。', 'ログインの有効期限が切れたため、まだ送信されていません。', 'まだ送信されていないメッセージ', 'ログインし直しました。メッセージはまだ送信されていません。']) {
    assert.match(old, NOT_SENT.ja, old);
  }
  for (const old of ['沒有送出成功。剛剛寫的內容還留著', '登入已經過期，所以還沒有送出。', '還沒送出的留言', '已經重新登入。留言還沒有送出，請按「送出」。']) {
    assert.match(old, NOT_SENT.zh, old);
  }
  // 已經確認存好時的說法不變
  assert.deepEqual(STRINGS.replySent, { ja: '送信しました。ありがとうございます。', zh: '已經送出，謝謝。' });
  assert.deepEqual(STRINGS.replyAgain, { ja: 'もう一通送ることもできます。', zh: '也可以再寫一則。' });
  assert.match(STRINGS.replySentKept.ja, /^送信しました。/);
  assert.match(STRINGS.replySentKept.zh, /^已經送出。/);
  // 整份畫面文字裡，「沒有送出」的斷定只出現在一句：確認存好之後，輸入欄裡是另一份（和送出去的不一樣的）內容
  for (const [key, entry] of Object.entries(STRINGS)) {
    if (key === 'replySentKept') { continue; }
    for (const lang of LANGS) { assert.doesNotMatch(entry[lang], NOT_SENT[lang], `${key}.${lang}`); }
  }
  // 用到這幾句的地方
  const server = source('visitor/src/index.js');
  assert.match(server, /data-failed="\$\{t\('replyFailed'\)\}"/, '頁面腳本在斷線、逾時、回應讀不懂時顯示的那一句');
  assert.match(server, /data-session="\$\{t\('replySession'\)\}"/);
  assert.match(server, /data-done-reply="\$\{t\('draftRestored'\)\}"/, '不離開頁面重新登入之後的說明，和沒有腳本時是同一句');
  assert.match(server, /const say = error === 'errExpired' \? 'replyExpired' : error;/, '回覆的表單過期時，說明用回覆專用的那一句');
  assert.match(server, /code: error, message: tr\(say, lang/, '回應裡的 code 不變（頁面腳本靠它判斷要不要自動重送）');
  assert.equal(STRINGS.reloginDoneReply, undefined, '重新登入後的說明只有一句，不留第二種寫法');
});

test('登入前也看得到的固定文字裡，沒有只想給對方看的內容', () => {
  // 標題、留言、照片說明都存在資料庫（登入後才讀得到），不可以寫死在程式裡
  const all = JSON.stringify(STRINGS) + source('visitor/src/index.js') + source('visitor/public/room.js') + source('visitor/public/room.css');
  for (const word of ['ツーショット', '合照', 'チェキ', 'ビデオ通話', '視訊']) { assert.ok(!all.includes(word), word); }
});

/* ---------- 專案設定與原始碼的檢查 ---------- */

const jsonc = (file) => JSON.parse(source(file).replace(/^\s*\/\/.*$/gm, ''));

test('部署設定：預覽網址關閉、不開快取、沒有寫死的金鑰、管理端沒有不經驗證的靜態檔', () => {
  const visitor = jsonc('visitor/wrangler.jsonc'), admin = jsonc('admin/wrangler.jsonc');
  for (const config of [visitor, admin]) {
    assert.equal(config.preview_urls, false, '預覽網址要關閉');
    assert.equal(config.observability.enabled, false);
    assert.equal(config.cache, undefined, '不啟用 Workers Caching');
    assert.equal(config.access, undefined, '正式設定裡不可以有本機模擬 Access 的區塊（access.dev）');
    assert.equal(config.d1_databases[0].binding, 'DB');
    assert.equal(config.r2_buckets[0].binding, 'PHOTOS');
    for (const name of ['PEPPER', 'SESSION_SECRET']) { assert.ok(!(name in (config.vars || {})), `${name} 不可以寫在設定檔裡`); }
    assert.ok(!('ENVIRONMENT' in (config.vars || {})), '正式設定不可以有 ENVIRONMENT');
  }
  // 管理端：沒有「靜態檔案」設定（那些檔案會在 Worker 之前就被送出）；樣式與腳本包在程式裡，驗證身分後才送
  assert.equal(admin.assets, undefined);
  assert.equal(existsSync(path.join(ROOT, 'admin', 'public')), false);
  assert.deepEqual(Object.keys(STATIC_FILES).sort(), ['/admin.css', '/admin.js', '/favicon.svg', '/room.css']);
  assert.ok(STATIC_FILES['/admin.js'].body.includes('createImageBitmap') && STATIC_FILES['/admin.css'].body.includes('.admin__'));
  // Access 的設定值與站主的信箱不寫在設定檔裡（repo 是公開的），用 secret 設定；沒設定時管理端會拒絕所有請求
  for (const name of ['TEAM_DOMAIN', 'POLICY_AUD', 'ADMIN_EMAILS']) { assert.ok(!(name in admin.vars), `${name} 不寫在設定檔裡`); }
  assert.ok(!/@[a-z0-9-]+\.[a-z]/i.test(source('admin/wrangler.jsonc')) && !/@[a-z0-9-]+\.[a-z]/i.test(source('visitor/wrangler.jsonc')), '設定檔裡沒有任何信箱');
  // 訪客端：公開的靜態檔只有樣式、腳本與圖示（沒有任何私人內容），其餘都由 Worker 處理
  assert.ok(!visitor.assets.run_worker_first);
  assert.deepEqual(readdirSync(path.join(ROOT, 'visitor', 'public')).sort(), ['_headers', 'favicon.svg', 'room.css', 'room.js']);
  assert.notEqual(visitor.name, admin.name);
  assert.equal(visitor.d1_databases[0].database_name, admin.d1_databases[0].database_name);
  assert.equal(visitor.r2_buckets[0].bucket_name, admin.r2_buckets[0].bucket_name);
});

/* ---------- 管理者身分（Cloudflare Access） ---------- */

const accessEnv = { POLICY_AUD: 'aud-0123456789', ADMIN_EMAILS: 'Owner@Example.test, second@example.test', TEAM_DOMAIN: 'https://team.cloudflareaccess.com' };
const noJwt = () => new Request('https://admin.example/');
const ctxWith = (aud, identity) => ({ access: { aud, getIdentity: async () => identity } });
const denied = (code) => (err) => err instanceof AccessError && err.code === code;

test('管理者身分：Access 掛在 Worker 上時（ctx.access），還要確認對象（AUD）與信箱', async () => {
  assert.deepEqual(await requireAdmin(noJwt(), accessEnv, ctxWith('aud-0123456789', { email: 'owner@example.test' })), { email: 'owner@example.test', via: 'ctx' });
  assert.equal((await requireAdmin(noJwt(), accessEnv, ctxWith('aud-0123456789', { email: 'SECOND@example.test' }))).email, 'second@example.test', '信箱不分大小寫');
  await assert.rejects(requireAdmin(noJwt(), accessEnv, ctxWith('another-application', { email: 'owner@example.test' })), denied('aud-mismatch'));
  await assert.rejects(requireAdmin(noJwt(), accessEnv, ctxWith('aud-0123456789', { email: 'stranger@example.test' })), denied('not-allowed'));
  await assert.rejects(requireAdmin(noJwt(), accessEnv, ctxWith('aud-0123456789', { email: 'owner@example.test.evil.test' })), denied('not-allowed'));
  await assert.rejects(requireAdmin(noJwt(), accessEnv, ctxWith('aud-0123456789', {})), denied('no-email'));
  await assert.rejects(requireAdmin(noJwt(), accessEnv, ctxWith('aud-0123456789', null)), denied('no-email'));
  await assert.rejects(requireAdmin(noJwt(), accessEnv, { access: { aud: 'aud-0123456789', getIdentity: async () => { throw new Error('boom'); } } }), denied('identity-unavailable'));
  // 說明文字只在已經通過 Access 的情況下出現，方便站主修正設定
  await assert.rejects(requireAdmin(noJwt(), accessEnv, ctxWith('another-application', { email: 'owner@example.test' })), (err) => err.detail.includes('another-application'));
});

test('管理者身分：沒有通過 Access（沒有 ctx.access、也沒有憑證）或設定沒填好，一律拒絕', async () => {
  for (const ctx of [undefined, null, {}, { access: undefined }, { access: null }]) {
    await assert.rejects(requireAdmin(noJwt(), accessEnv, ctx), denied('missing-token'));
  }
  // 請求的人自己加的標頭不算數（身分只認 ctx.access 或簽章過的憑證）
  const spoof = new Request('https://admin.example/', { headers: { 'Cf-Access-Authenticated-User-Email': 'owner@example.test', 'X-Access-Aud': 'aud-0123456789' } });
  await assert.rejects(requireAdmin(spoof, accessEnv, {}), denied('missing-token'));
  const good = ctxWith('aud-0123456789', { email: 'owner@example.test' });
  for (const broken of [
    { ...accessEnv, POLICY_AUD: '' }, { ...accessEnv, POLICY_AUD: undefined }, { ...accessEnv, POLICY_AUD: 'REPLACE-WITH-ACCESS-APPLICATION-AUD' },
    { ...accessEnv, ADMIN_EMAILS: '' }, { ...accessEnv, ADMIN_EMAILS: 'not-an-email' }, { ...accessEnv, ADMIN_EMAILS: 'REPLACE-WITH-YOUR-EMAIL' }, {},
  ]) {
    await assert.rejects(requireAdmin(noJwt(), broken, good), denied('not-configured'));
  }
  // 有憑證但團隊網域沒填好（或不是 cloudflareaccess.com）：不會去別的地方抓公鑰
  const withJwt = new Request('https://admin.example/', { headers: { 'Cf-Access-Jwt-Assertion': 'a.b.c' } });
  for (const team of ['', 'https://REPLACE-ME.cloudflareaccess.com.evil.example', 'http://team.cloudflareaccess.com', 'https://evil.example', 'http://127.0.0.1:8080']) {
    await assert.rejects(requireAdmin(withJwt, { ...accessEnv, TEAM_DOMAIN: team }, {}), denied('not-configured'), team);
  }
});

/* ---------- 只接受 https ---------- */

const PLAIN = 'http://ayaka-room.example.workers.dev';
const SECURE = 'https://ayaka-room.example.workers.dev';
const PHOTO_ID = '0123456789abcdef0123456789abcdef';
/** 只能讀 url 與 method 的假請求：標頭、內容等其他任何東西一被讀取就丟錯 */
const bareRequest = (url, method = 'GET') => new Proxy({ url, method }, {
  get(target, key) { if (key === 'url' || key === 'method') { return target[key]; } throw new Error(`requireHttps 不應該讀取 request.${String(key)}`); },
});
/** 一被讀取就丟錯的物件（readable 裡列出的名稱除外）：用來確認被擋下的請求沒有碰到金鑰、資料庫、儲存桶或身分驗證 */
const untouchable = (name, readable = {}) => new Proxy(readable, {
  get(target, key) { if (typeof key === 'symbol' || key in target) { return target[key]; } throw new Error(`${name}.${String(key)} 不應該被讀取`); },
});
/** 帶著內容的 POST；回傳 { request, read }：read() 回報內容有沒有被讀取過 */
function postWithBody(url, headers = {}) {
  let pulled = false;
  const body = new ReadableStream({
    pull(controller) { pulled = true; controller.enqueue(new TextEncoder().encode('csrf=x&password=0000-0000')); controller.close(); },
  }, { highWaterMark: 0 });
  const request = new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body, duplex: 'half' });
  return { request, read: () => pulled || request.bodyUsed };
}

test('只接受 https：https 照常處理；http 的 GET／HEAD 轉到同一個主機、同一個路徑與參數的 https', () => {
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE']) {
    assert.equal(requireHttps(bareRequest(`${SECURE}/login?x=1`, method), {}), null, `https 的 ${method} 不受影響`);
  }
  const targets = ['/', '/?lang=zh', '/session', '/robots.txt', '/lang/zh', `/photo/${PHOTO_ID}/full`, `/photo/${PHOTO_ID}/thumb?probe=1&name=a%20b&next=%2F`, '/no/such/page?a=1&a=2'];
  for (const method of ['GET', 'HEAD']) {
    for (const target of targets) {
      const res = requireHttps(bareRequest(PLAIN + target, method), {});
      assert.equal(res.status, 301, `${method} ${target}`);
      assert.equal(res.headers.get('location'), SECURE + target, '同一個主機、路徑與參數都不變');
      assert.equal(res.body, null, '轉址的回應沒有內容');
      assert.equal(res.headers.getSetCookie().length, 0, '不發任何 cookie');
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert.match(res.headers.get('content-security-policy'), /^default-src 'none';/);
    }
  }
  // 用別的連接埠送來的 http：轉到標準的 https（不帶連接埠）
  assert.equal(requireHttps(bareRequest('http://ayaka-room.example.workers.dev:8080/a?b=c'), {}).headers.get('location'), `${SECURE}/a?b=c`);
  assert.equal(requireHttps(bareRequest('http://ayaka-room.example.workers.dev:80/'), {}).headers.get('location'), `${SECURE}/`);
});

test('只接受 https：http 的 POST 等方法直接拒絕——不轉址、不發 cookie、回應是固定的一句話', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    for (const target of ['/login', '/reply', '/logout', '/photos', '/access/generate', '/anything?x=1']) {
      const res = requireHttps(bareRequest(PLAIN + target, method), {});
      assert.equal(res.status, 403, `${method} ${target}`);
      assert.equal(await res.text(), HTTPS_REQUIRED);
      assert.equal(res.headers.get('location'), null, '不轉址：內容已經用明文送出，不叫對方再送一次');
      assert.equal(res.headers.getSetCookie().length, 0);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
    }
  }
  assert.equal(HTTPS_REQUIRED, 'HTTPS required', '部署之後的檢查靠這一句認出「是在這裡被拒絕的」，要改的話兩邊一起改');
});

test('只接受 https：判斷只看請求網址的通訊協定——標頭一個都不讀，對方寫什麼都沒有用', async () => {
  // bareRequest 的標頭一被讀取就會丟錯；上面兩個測試能通過，就表示 requireHttps 沒有讀任何標頭或內容。
  // 這裡再用真的請求帶上各種「我是 https」「我在本機」的標頭，交給兩個 Worker 處理
  const claims = {
    'X-Forwarded-Proto': 'https', 'X-Forwarded-Ssl': 'on', 'X-Forwarded-Scheme': 'https', 'X-Forwarded-Port': '443', 'X-Forwarded-Host': 'localhost',
    Forwarded: 'for=127.0.0.1;proto=https;host=localhost', 'CF-Visitor': '{"scheme":"https"}', 'X-Url-Scheme': 'https', 'Front-End-Https': 'on',
    Origin: SECURE, Referer: `${SECURE}/`, 'Upgrade-Insecure-Requests': '1', 'X-Real-Ip': '127.0.0.1', 'CF-Connecting-Ip': '127.0.0.1',
  };
  for (const worker of [visitorWorker, adminWorker]) {
    const env = untouchable('env', { ENVIRONMENT: undefined });
    const page = await worker.fetch(new Request(`${PLAIN}/?x=1`, { headers: claims }), env, untouchable('ctx'));
    assert.equal(page.status, 301);
    assert.equal(page.headers.get('location'), `${SECURE}/?x=1`);
    const { request, read } = postWithBody(`${PLAIN}/login`, claims);
    const post = await worker.fetch(request, env, untouchable('ctx'));
    assert.equal(post.status, 403);
    assert.equal(await post.text(), HTTPS_REQUIRED);
    assert.equal(read(), false, '請求的內容沒有被讀取');
  }
});

test('只接受 https：本機預覽的例外要兩個條件都成立——設定是 ENVIRONMENT=local，而且主機是這台電腦', () => {
  const local = { ENVIRONMENT: 'local' };
  for (const url of ['http://localhost:8787/', 'http://127.0.0.1:8787/photo/x/full?a=1', 'http://localhost/', 'http://LOCALHOST:8787/login']) {
    for (const method of ['GET', 'POST']) { assert.equal(requireHttps(bareRequest(url, method), local), null, `${method} ${url}`); }
  }
  // 只有設定、主機不是這台電腦：不放行（正式環境誤設了 ENVIRONMENT=local 也一樣）
  for (const url of [`${PLAIN}/`, 'http://localhost.example.com/', 'http://127.0.0.1.example.com/', 'http://app.localhost/', 'http://localhost./', 'http://127.0.0.2/', 'http://0.0.0.0:8787/', 'http://[::1]:8787/', 'http://192.168.1.10:8787/']) {
    assert.equal(requireHttps(bareRequest(url), local).status, 301, url);
    assert.equal(requireHttps(bareRequest(url, 'POST'), local).status, 403, url);
  }
  // 只有主機是這台電腦、設定不是 local：不放行
  for (const env of [{}, undefined, null, { ENVIRONMENT: '' }, { ENVIRONMENT: 'production' }, { ENVIRONMENT: 'LOCAL' }, { ENVIRONMENT: 'local ' }, { ENVIRONMENT: true }, { environment: 'local' }, { LOCAL: '1' }]) {
    for (const url of ['http://localhost:8787/', 'http://127.0.0.1:8787/']) {
      assert.equal(requireHttps(bareRequest(url), env).status, 301, `${JSON.stringify(env)} ${url}`);
      assert.equal(requireHttps(bareRequest(url, 'POST'), env).status, 403, `${JSON.stringify(env)} ${url}`);
    }
  }
  // 轉址的目的地一律是標準連接埠的 https，就算是本機的位址
  assert.equal(requireHttps(bareRequest('http://localhost:8787/a?b=1'), {}).headers.get('location'), 'https://localhost/a?b=1');
});

test('只接受 https（訪客端）：http 的請求在碰到金鑰、資料庫、儲存桶之前就結束——不讀內容、不驗證合言葉、不建立登入、不存回覆', async () => {
  const env = () => untouchable('env', { ENVIRONMENT: undefined });   // 除了 ENVIRONMENT，讀任何一個設定（PEPPER、SESSION_SECRET、DB、PHOTOS…）都會丟錯
  const cookies = { Cookie: `__Host-room-session=${'a'.repeat(43)}; __Host-room-csrf=${'b'.repeat(43)}; __Host-room-lang=zh` };
  for (const method of ['GET', 'HEAD']) {
    for (const target of ['/', '/?lang=zh', '/session', '/robots.txt', '/lang/zh', `/photo/${PHOTO_ID}/thumb`, `/photo/${PHOTO_ID}/full?x=1`, '/room.css', '/nothing-here']) {
      const res = await visitorWorker.fetch(new Request(PLAIN + target, { method, headers: cookies }), env(), untouchable('ctx'));
      assert.equal(res.status, 301, `${method} ${target}`);
      assert.equal(res.headers.get('location'), SECURE + target);
      assert.equal(res.headers.getSetCookie().length, 0, '語言的 cookie 也不發');
      assert.equal((await res.arrayBuffer()).byteLength, 0);
    }
  }
  for (const target of ['/login', '/reply', '/logout', '/nothing-here']) {
    const { request, read } = postWithBody(PLAIN + target, { ...cookies, Origin: PLAIN, 'Sec-Fetch-Site': 'same-origin' });
    const res = await visitorWorker.fetch(request, env(), untouchable('ctx'));
    assert.equal(res.status, 403, target);
    assert.equal(await res.text(), HTTPS_REQUIRED);
    assert.equal(res.headers.getSetCookie().length, 0, '沒有建立登入，也沒有清掉 cookie');
    assert.equal(read(), false, `${target}：請求的內容沒有被讀取`);
  }
  for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const res = await visitorWorker.fetch(new Request(`${PLAIN}/`, { method }), env(), untouchable('ctx'));
    assert.equal(res.status, 403, method);
    assert.equal(await res.text(), HTTPS_REQUIRED);
  }
});

test('只接受 https（管理端）：http 的請求在確認管理者身分之前就結束——就算已經通過 Access，也不讀內容、不寫入任何資料', async () => {
  const env = () => untouchable('env', { ENVIRONMENT: undefined });
  // 「已經通過 Access」的兩種樣子都帶上：平台給的 ctx.access，與簽章憑證的標頭。兩者都不應該被讀取
  const ctx = () => ({ access: untouchable('ctx.access') });
  const headers = { 'Cf-Access-Jwt-Assertion': 'a.b.c', Cookie: 'CF_Authorization=a.b.c', Origin: PLAIN, 'Sec-Fetch-Site': 'same-origin' };
  for (const method of ['GET', 'HEAD']) {
    for (const target of ['/', '/photos', '/content', '/access', '/export.json', '/admin.css', '/admin.js', `/photo/${PHOTO_ID}/full`, '/?page=2']) {
      const res = await adminWorker.fetch(new Request(PLAIN + target, { method, headers }), env(), ctx());
      assert.equal(res.status, 301, `${method} ${target}`);
      assert.equal(res.headers.get('location'), SECURE + target);
      assert.equal((await res.arrayBuffer()).byteLength, 0);
    }
  }
  const writes = ['/photos', '/content', '/access/generate', '/access/revoke', '/access/unlock', `/replies/${PHOTO_ID}/delete`, `/photos/${PHOTO_ID}`, `/photos/${PHOTO_ID}/delete`];
  for (const target of writes) {
    const { request, read } = postWithBody(PLAIN + target, headers);
    const res = await adminWorker.fetch(request, env(), ctx());
    assert.equal(res.status, 403, target);
    assert.equal(await res.text(), HTTPS_REQUIRED, `${target}：是被「只接受 https」擋下的，不是走到身分驗證才被拒絕`);
    assert.equal(read(), false, `${target}：請求的內容沒有被讀取`);
  }
});

test('只接受 https：https 的請求照原本的流程處理；本機預覽（ENVIRONMENT=local＋這台電腦）的 http 也是', async () => {
  // 訪客端：robots.txt 不需要金鑰；首頁與登入在金鑰沒設定時是「準備中」（原本的行為）——表示請求有走到原本的程式
  const robots = await visitorWorker.fetch(new Request(`${SECURE}/robots.txt`), {}, {});
  assert.equal(robots.status, 200);
  assert.equal(await robots.text(), 'User-agent: *\nDisallow:\n');
  const home = await visitorWorker.fetch(new Request(`${SECURE}/`), {}, {});
  assert.equal(home.status, 503);
  assert.ok((await home.text()).includes('ただいま準備中です'));
  const login = await visitorWorker.fetch(postWithBody(`${SECURE}/login`, { Origin: SECURE }).request, {}, {});
  assert.equal(login.status, 503, 'https 的 POST 沒有被「只接受 https」擋下');
  assert.equal(await visitorWorker.fetch(new Request(`${SECURE}/`, { method: 'PUT' }), {}, {}).then((r) => r.status), 405);
  // 管理端：沒有通過 Access 的 https 請求，照原本的流程在身分驗證被拒絕
  const admin = await adminWorker.fetch(new Request(`${SECURE}/`), {}, {});
  assert.equal(admin.status, 403);
  assert.equal(await admin.text(), 'Forbidden (not-configured)\n');
  const write = await adminWorker.fetch(postWithBody(`${SECURE}/access/generate`, { Origin: SECURE }).request, {}, {});
  assert.equal(await write.text(), 'Forbidden (not-configured)\n');
  // 本機預覽
  for (const base of ['http://localhost:8787', 'http://127.0.0.1:8787']) {
    assert.equal((await visitorWorker.fetch(new Request(`${base}/robots.txt`), { ENVIRONMENT: 'local' }, {})).status, 200, base);
    assert.equal((await adminWorker.fetch(new Request(`${base}/`), { ENVIRONMENT: 'local' }, {})).status, 403, '本機預覽的管理端：通過「只接受 https」之後，照樣要驗證身分');
    assert.equal((await visitorWorker.fetch(new Request(`${base}/robots.txt`), {}, {})).status, 301, `${base}：沒有 ENVIRONMENT=local 就不放行`);
  }
});

test('只接受 https：兩個 Worker 處理請求的第一件事就是這項檢查；requireHttps 本身不讀標頭', () => {
  for (const file of ['visitor/src/index.js', 'admin/src/index.js']) {
    const code = noComments(source(file));
    assert.match(code, /async fetch\(request, env, ctx\) \{\s*const insecure = requireHttps\(request, env\);\s*if \(insecure\) \{ return insecure; \}\s*try \{/, `${file}：fetch 的第一行`);
    assert.equal(code.split('requireHttps(').length - 1, 1, `${file}：只在一個地方呼叫`);
  }
  const util = noComments(source('shared/util.js'));
  const body = util.slice(util.indexOf('export function requireHttps('), util.indexOf('export function sameOrigin('));
  assert.ok(body.length > 100 && body.includes("env.ENVIRONMENT === 'local'") && body.includes('LOOPBACK_HOSTS.includes(url.hostname)'));
  assert.deepEqual([...new Set(body.match(/request\.\w+/g))].sort(), ['request.method', 'request.url'], 'requireHttps 只用請求的網址與方法：不讀標頭、不讀內容');
  assert.deepEqual([...new Set(body.match(/env\.\w+/g))], ['env.ENVIRONMENT'], '設定裡只看 ENVIRONMENT');
  assert.deepEqual(/const LOOPBACK_HOSTS = (\[[^\]]*\]);/.exec(util)[1], "['localhost', '127.0.0.1']");
});

test('沒有把金鑰檔或本機狀態放進版本控制', () => {
  const ignore = readFileSync(path.join(ROOT, '..', '.gitignore'), 'utf8');
  for (const rule of ['.dev.vars', '.wrangler/', 'backend/.local/']) { assert.ok(ignore.includes(rule), `.gitignore 要有 ${rule}`); }
  for (const dir of ['visitor', 'admin', '.']) {
    const file = path.join(ROOT, dir, '.dev.vars');
    if (existsSync(file)) {
      const tracked = execFileSync('git', ['ls-files', '--', file], { cwd: ROOT, encoding: 'utf8' }).trim();
      assert.equal(tracked, '', `${file} 不可以被 git 追蹤`);
    }
  }
});

test('瀏覽器端的腳本沒有任何「登入狀態」可以改，也不把內容當成 HTML 插入', () => {
  for (const file of ['visitor/public/room.js', 'admin/client/admin.js']) {
    const code = noComments(source(file));
    for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'localStorage', 'sessionStorage', 'document.cookie']) {
      assert.ok(!code.includes(banned), `${file} 不應該用到 ${banned}`);
    }
  }
});

test('伺服器端：資料庫查詢都用參數綁定，記錄只寫事件名稱', () => {
  for (const file of ['shared/store.js', 'visitor/src/index.js', 'admin/src/index.js']) {
    const code = noComments(source(file));
    const prepared = code.match(/\.prepare\(\s*([`'"])[\s\S]*?\1\s*\)/g) || [];
    // 允許的只有幾個固定的片段：marks（一串問號）與寫死的條件 VERSION_IS、CURRENT_VERSION、CURRENT_EPOCH；使用者的輸入一律用 ? 綁定
    for (const call of prepared) { assert.ok(!/\$\{(?!marks\}|VERSION_IS\}|CURRENT_VERSION\}|CURRENT_EPOCH\})/.test(call), `${file} 的 SQL 不可以用字串插值：${call.slice(0, 80)}`); }
    assert.ok(!/\.exec\(\s*[`'"]/.test(code.replace(/\/[^/\n]+\/[a-z]*\.exec\(/g, '')), `${file} 不可以用 db.exec 執行拼出來的 SQL`);
  }
  for (const file of ['visitor/src/index.js', 'admin/src/index.js', 'admin/src/access.js', 'shared/store.js', 'shared/util.js']) {
    const code = noComments(source(file));
    for (const line of code.split('\n').filter((l) => l.includes('console.'))) {
      assert.equal(line.trim(), 'console.log(JSON.stringify({ event: String(name) }));', `${file}: ${line.trim()}`);
    }
    for (const call of code.match(/logEvent\(([^)]*)\)/g) || []) {
      assert.match(call, /^logEvent\((name|'[a-z_]+'|'admin_denied_' \+ err\.code)\)$/, `${file}: ${call}`);
    }
  }
});

test('訪客端沒有任何讀取回覆或管理用的程式', () => {
  const code = noComments(source('visitor/src/index.js'));
  for (const banned of ['listReplies', 'countReplies', 'DELETE FROM', 'UPDATE photos', 'setSettingStatement', 'auditStatement', 'PHOTOS.put', 'PHOTOS.delete', 'requireAdmin']) {
    assert.ok(!code.includes(banned), `訪客端不應該有 ${banned}`);
  }
});

test('兩個 Worker 都不使用 Cloudflare 的快取 API', () => {
  for (const file of ['visitor/src/index.js', 'admin/src/index.js', 'shared/util.js', 'shared/store.js']) {
    const code = noComments(source(file));
    assert.ok(!/\bcaches\.|cache\.put\(|cf:\s*\{[^}]*cache/i.test(code), `${file} 不應該用到快取 API`);
  }
});

test('回覆的去重識別只由「送出編號＋內容」算出，不含任何和登入有關的值；頁面只在伺服器確認存好之後才換送出編號', () => {
  const server = noComments(source('visitor/src/index.js'));
  const keyLines = server.split('\n').filter((line) => line.includes('dedupeKey ='));
  assert.equal(keyLines.length, 1);
  assert.match(keyLines[0], /const dedupeKey = await sha256Hex\(`reply:\$\{nonce\}:\$\{body\}`\);/);
  assert.ok(!/session|csrf|\bref\b|idHash/.test(keyLines[0]), '去重識別裡不可以有登入代號或防偽造編號');
  // 寫入之前的順序：登入狀態 → 防偽造編號 → 送出編號的格式 → 內容 → 去重 → 限速 → 寫入
  const order = ['const session = await currentSession(request, env);', "safeEqual(String(form.get('csrf') || ''), session.csrf)", 'const dedupeKey =', 'replyExists(env.DB, dedupeKey)', 'rateTake(env.DB', 'insertReply(env.DB']
    .map((marker) => server.indexOf(marker, server.indexOf('async function handleReply')));
  assert.ok(order.every((at) => at > 0), JSON.stringify(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order, '先驗證登入與防偽造編號，才去重與寫入');
  // 重新登入與 /session 的回應不發送出編號
  assert.match(server, /reply: session \? \{ csrf: session\.csrf \} : null/);
  assert.match(server, /json\(\{ ok: true, csrf: replyCsrf, message: tr\('reloginDone', lang\) \}/);

  const page = noComments(source('visitor/public/room.js'));
  assert.ok(!page.includes('adoptTokens'), '沒有「防偽造編號與送出編號一起換」的函式');
  const assignments = page.split('\n').filter((line) => /elements\.nonce\.value\s*=/.test(line));
  assert.equal(assignments.length, 1, '頁面上只有一個地方會換送出編號');
  assert.match(assignments[0], /if \(data\.nonce\) \{ replyForm\.elements\.nonce\.value = data\.nonce; \}/);
  const success = page.indexOf('if (result.ok && data && data.ok) {'), assigned = page.indexOf(assignments[0].trim()), sessionBranch = page.indexOf("data.code === 'session'");
  assert.ok(success > 0 && assigned > success && assigned < sessionBranch, '而且是在「伺服器確認存好」的那一段裡');
});

/* ---------- 正式環境 CPU 用量的整理工具 ---------- */

/** 模擬 wrangler tail --format json 的一筆事件。cpuTime 傳 undefined 表示「沒有這個欄位」；其他值原樣放進去 */
const tailEvent = (method, url, cpuTime, outcome = 'ok', extra = {}) => ({
  outcome, scriptName: 'ayaka-room', eventTimestamp: 1,
  event: { request: { method, url, headers: { cookie: 'REDACTED' } }, response: { status: 200 } },
  logs: [{ message: ['{"event":"login_ok"}'] }],
  ...(cpuTime === undefined ? {} : { cpuTime }), ...extra,
});
const SITE = 'https://ayaka-room.example.workers.dev';
const rowOf = (summary, operation) => summary.rows.find((row) => row.operation === operation);

test('cpu_report：依操作分組、編號換成 :id、不帶網址參數；每一筆都有數值而且在上限以內才是通過', () => {
  const id = 'ab'.repeat(16), other = 'cd'.repeat(16);
  const stream = [
    tailEvent('GET', `${SITE}/`, 2, 'ok', { wallTime: 40 }), tailEvent('GET', `${SITE}/?lang=zh&secret=should-not-appear`, 4),
    tailEvent('POST', `${SITE}/login`, 3), tailEvent('POST', `${SITE}/login`, 7),
    tailEvent('GET', `${SITE}/photo/${id}/full`, 1), tailEvent('GET', `${SITE}/photo/${other}/full`, 2), tailEvent('GET', `${SITE}/photo/${id}/thumb`, 0),
  ];
  // wrangler tail --format json 印出來的是排版成多行的 JSON，中間可能夾著別的文字
  const text = 'Successfully created tail\n' + stream.map((e) => JSON.stringify(e, null, 2)).join('\n') + '\n{ not json }\n' + JSON.stringify(tailEvent('POST', `${SITE}/reply`, 5)) + '\n';
  const events = parseEvents(text);
  assert.equal(events.length, 8);
  assert.equal(operationOf(events[4]), 'GET /photo/:id/full');
  assert.equal(operationOf({ event: { cron: '* * * * *' } }), null, '不是 HTTP 請求的事件不算');
  assert.equal(operationOf({}), null);
  const ok = summarize(events);
  assert.equal(ok.verdict, 'pass');
  assert.deepEqual([ok.total, ok.measured, ok.missing], [8, 8, 0]);
  assert.deepEqual(ok.rows.map((row) => [row.operation, row.count, row.measured, row.missing, row.min, row.median, row.max, row.status]), [
    ['GET /', 2, 2, 0, 2, 2, 4, 'pass'], ['GET /photo/:id/full', 2, 2, 0, 1, 1, 2, 'pass'], ['GET /photo/:id/thumb', 1, 1, 0, 0, 0, 0, 'pass'],
    ['POST /login', 2, 2, 0, 3, 3, 7, 'pass'], ['POST /reply', 1, 1, 0, 5, 5, 5, 'pass'],
  ]);
  const report = formatReport(ok);
  assert.match(report, /✔ 收到的 8 筆請求都有 CPU 數值，而且都低於 10 ms/);
  assert.match(report, /GET \/\s+2／2\s+2／2／4\s+✔/, '每一項操作顯示「有效量測數／總請求數」');
  assert.ok(!report.includes('？') && !report.includes('✖'));
  for (const leak of ['should-not-appear', 'lang=zh', 'REDACTED', 'login_ok', id, other, 'example.workers.dev']) { assert.ok(!report.includes(leak), `報告裡不應該有 ${leak}`); }

  // 有一次請求用到 10 ms 以上、或被平台以超過 CPU 上限中止：沒通過
  const slow = summarize([...events, tailEvent('POST', 'https://ayaka-room-admin.example.workers.dev/photos', 11)]);
  assert.equal(slow.verdict, 'fail');
  assert.deepEqual([rowOf(slow, 'POST /photos').over, rowOf(slow, 'POST /photos').status], [true, 'fail']);
  assert.match(formatReport(slow), /POST \/photos\s+1／1\s+11／11／11\s+✖ 達到或超過上限/);
  assert.equal(summarize([tailEvent('POST', 'https://x.example/photos', 10)]).verdict, 'fail', '剛好等於上限也算');
  assert.equal(summarize([tailEvent('POST', 'https://x.example/photos', 9, 'exceededCpu')]).verdict, 'fail');
  assert.equal(summarize(events, { limitMs: 5 }).verdict, 'fail');
  assert.equal(summarize(events, { limitMs: 7.5 }).verdict, 'pass');
  // 沒有任何請求：無法判定
  assert.equal(summarize([]).verdict, 'unknown');
  assert.equal(summarize(parseEvents('no json here')).verdict, 'unknown');
  assert.equal(summarize([{ event: { cron: '* * * * *' }, cpuTime: 1 }]).verdict, 'unknown', '只有排程事件，沒有請求');
  assert.match(formatReport(summarize([])), /？ 無法判定：沒有收到任何請求的紀錄/);
});

test('cpu_report：只要有一筆請求缺少有效的 CPU 數值，整體就是「無法判定」，不是通過（Codex 複核的案例）', () => {
  // 案例：GET / 有 cpuTime = 1，POST /photos 缺少 cpuTime —— 以前回 pass
  const reported = summarize([tailEvent('GET', 'https://x.example/', 1), tailEvent('POST', 'https://x.example/photos', undefined)]);
  assert.equal(reported.verdict, 'unknown');
  assert.deepEqual([reported.total, reported.measured, reported.missing], [2, 1, 1]);
  assert.deepEqual([rowOf(reported, 'GET /').status, rowOf(reported, 'POST /photos').status], ['pass', 'unknown']);

  // 同一操作部分缺值：三筆 GET /，其中一筆沒有數值
  const partial = summarize([tailEvent('GET', `${SITE}/`, 1), tailEvent('GET', `${SITE}/`, undefined), tailEvent('GET', `${SITE}/`, 3), tailEvent('POST', `${SITE}/login`, 4)]);
  assert.equal(partial.verdict, 'unknown');
  assert.deepEqual([rowOf(partial, 'GET /').count, rowOf(partial, 'GET /').measured, rowOf(partial, 'GET /').missing, rowOf(partial, 'GET /').status], [3, 2, 1, 'unknown']);
  assert.deepEqual([rowOf(partial, 'GET /').min, rowOf(partial, 'GET /').median, rowOf(partial, 'GET /').max], [1, 1, 3], '統計只用有數值的那幾筆');
  assert.equal(rowOf(partial, 'POST /login').status, 'pass');
  const partialReport = formatReport(partial);
  assert.match(partialReport, /GET \/\s+2／3\s+1／1／3\s+？ 無法判定　1 筆沒有有效的 CPU 數值/);
  assert.match(partialReport, /POST \/login\s+1／1\s+4／4／4\s+✔/);
  assert.match(partialReport, /？ 無法判定：收到 4 筆請求，其中 1 筆沒有有效的 CPU 數值.*：GET \/（2／3）。/);
  assert.match(partialReport, /有數值的 3 筆都低於 10 ms，但缺的那幾筆可能超過，不能當作通過/);
  assert.ok(!partialReport.includes('✔ 收到的'), '整體不可以說通過');

  // 另一主要操作整組缺值：開頁面、看照片都有數值，上傳照片的兩筆都沒有
  const id = 'ef'.repeat(16);
  const wholeGroup = summarize([
    tailEvent('GET', `${SITE}/`, 1), tailEvent('GET', `${SITE}/`, 2), tailEvent('GET', `${SITE}/photo/${id}/full`, 2),
    tailEvent('POST', 'https://ayaka-room-admin.example.workers.dev/photos', undefined), tailEvent('POST', 'https://ayaka-room-admin.example.workers.dev/photos', undefined),
  ]);
  assert.equal(wholeGroup.verdict, 'unknown');
  assert.deepEqual([rowOf(wholeGroup, 'POST /photos').count, rowOf(wholeGroup, 'POST /photos').measured, rowOf(wholeGroup, 'POST /photos').max, rowOf(wholeGroup, 'POST /photos').status], [2, 0, null, 'unknown']);
  assert.deepEqual(wholeGroup.rows.filter((row) => row.status === 'pass').map((row) => row.operation), ['GET /', 'GET /photo/:id/full']);
  const wholeReport = formatReport(wholeGroup);
  assert.match(wholeReport, /POST \/photos\s+0／2\s+—／—／—\s+？ 無法判定　2 筆都沒有有效的 CPU 數值/);
  assert.match(wholeReport, /其中 2 筆沒有有效的 CPU 數值.*：POST \/photos（0／2）。/);

  // 全部都沒有數值
  const blind = summarize([tailEvent('GET', 'https://x.example/', undefined), tailEvent('POST', 'https://x.example/login', undefined)]);
  assert.equal(blind.verdict, 'unknown');
  assert.match(formatReport(blind), /？ 無法判定：收到 2 筆請求，其中 2 筆沒有有效的 CPU 數值/);
  assert.match(formatReport(blind), /沒有任何一筆可以判斷/);

  // 明確超限或 exceededCpu 優先：有缺值時仍然是沒通過，而且報告同時指出缺的是哪些
  const overAndMissing = summarize([tailEvent('GET', `${SITE}/`, 12), tailEvent('POST', `${SITE}/photos`, undefined), tailEvent('POST', `${SITE}/login`, 3)]);
  assert.equal(overAndMissing.verdict, 'fail');
  assert.deepEqual(overAndMissing.rows.map((row) => [row.operation, row.status]), [['GET /', 'fail'], ['POST /login', 'pass'], ['POST /photos', 'unknown']]);
  assert.match(formatReport(overAndMissing), /✖ 有操作的 CPU 時間達到或超過 10 ms[\s\S]*另外有 1 筆請求沒有有效的 CPU 數值：POST \/photos（0／1）。/);
  const killed = summarize([tailEvent('GET', `${SITE}/`, 1), tailEvent('POST', `${SITE}/photos`, undefined, 'exceededCpu')]);
  assert.equal(killed.verdict, 'fail', '被平台以超過 CPU 上限中止的那一筆就算沒有數值，也是沒通過');
  assert.equal(rowOf(killed, 'POST /photos').status, 'fail');
  assert.match(formatReport(killed), /POST \/photos\s+0／1\s+—／—／—\s+✖ 被平台以「超過 CPU 上限」中止/);
  // 被平台中止的事件就算認不出是哪個請求（沒有 request），也不可以因此不算
  for (const stray of [{ outcome: 'exceededCpu', event: null }, { outcome: 'exceededCpu' }, { outcome: 'exceededCpu', event: { cron: '* * * * *' } }]) {
    const summary = summarize([tailEvent('GET', `${SITE}/`, 1), stray]);
    assert.equal(summary.verdict, 'fail', JSON.stringify(stray));
    assert.equal(rowOf(summary, OTHER_EVENT).status, 'fail');
  }
  assert.equal(summarize([tailEvent('GET', `${SITE}/`, 1), { outcome: 'ok', event: { cron: '* * * * *' } }]).verdict, 'pass', '其他不是請求的事件照舊不列入');
  const sameRow = summarize([tailEvent('POST', `${SITE}/photos`, 11), tailEvent('POST', `${SITE}/photos`, undefined)]);
  assert.deepEqual([sameRow.verdict, rowOf(sameRow, 'POST /photos').status, rowOf(sameRow, 'POST /photos').missing], ['fail', 'fail', 1]);
});

test('cpu_report：CPU 數值只接受有限、非負的數字；不拿 wallTime 代替（統計與判定完全不看它）；讀不出網址的請求照樣算一筆', () => {
  for (const good of [0, 1, 9.5, 123]) { assert.equal(validCpu(good), true, String(good)); }
  for (const bad of [undefined, null, '5', '', true, false, -1, -0.001, NaN, Infinity, -Infinity, [], {}, [5]]) { assert.equal(validCpu(bad), false, String(bad)); }
  // 每一種不合格的值都會讓那一筆變成「缺值」，整體無法判定
  for (const bad of [null, '5', true, -1, NaN, Infinity, { ms: 5 }, [5]]) {
    const summary = summarize([tailEvent('GET', `${SITE}/`, 1), tailEvent('GET', `${SITE}/`, bad)]);
    assert.deepEqual([summary.verdict, summary.measured, summary.missing], ['unknown', 1, 1], `cpuTime = ${JSON.stringify(bad)}`);
  }
  // JSON 裡寫得出來的「無限大」（1e999）也不算
  const huge = summarize(parseEvents(`{"outcome":"ok","event":{"request":{"method":"GET","url":"${SITE}/"}},"cpuTime":1e999}`));
  assert.deepEqual([huge.total, huge.measured, huge.verdict], [1, 0, 'unknown']);
  // 只有 wallTime、沒有 cpuTime：不會被當成 CPU 時間（就算 wallTime 很小）
  const wallOnly = summarize([tailEvent('GET', `${SITE}/`, undefined, 'ok', { wallTime: 3 }), tailEvent('POST', `${SITE}/reply`, undefined, 'ok', { wallTime: 250 })]);
  assert.equal(wallOnly.verdict, 'unknown');
  assert.deepEqual(wallOnly.rows.map((row) => [row.measured, row.min, row.median, row.max]), [[0, null, null, null], [0, null, null, null]]);
  assert.ok(!('wallMax' in wallOnly.rows[0]));
  // wallTime 很大但 cpuTime 在上限以內：通過（比的是 CPU，不是經過的時間）
  assert.equal(summarize([tailEvent('GET', `${SITE}/`, 2, 'ok', { wallTime: 900 })]).verdict, 'pass');
  // 程式裡唯一讀 wallTime 的地方是逐筆紀錄（toRecords）裡照抄的那一行；統計、判定、報告的文字都沒有碰它
  const code = noComments(source('scripts/cpu_report.mjs'));
  const wallLines = code.split('\n').filter((line) => line.includes('wallTime'));
  assert.deepEqual(wallLines.map((line) => line.trim()), ['wallTime: validCpu(event.wallTime) ? event.wallTime : null,']);
  const bodyOf = (name) => { const from = code.indexOf(`function ${name}(`); assert.ok(from >= 0, name); return code.slice(from, code.indexOf('\n}\n', from)); };
  assert.ok(bodyOf('toRecords').includes('wallTime'));
  for (const name of ['summarize', 'formatReport', 'operationOf', 'recordOperation', 'outcomeOf', 'validCpu', 'main']) { assert.ok(!bodyOf(name).includes('wallTime'), `${name} 不讀 wallTime`); }
  // 行為上也一樣：把每一筆的 wallTime 拿掉、換成很大或很小或不合格的值，統計、判定與報告的文字都不變
  const mixed = [
    tailEvent('GET', `${SITE}/`, 1, 'ok', { wallTime: 40 }), tailEvent('POST', `${SITE}/login`, 9.5, 'ok', { wallTime: 180 }), tailEvent('POST', `${SITE}/reply`, undefined, 'ok', { wallTime: 2 }),
    tailEvent('GET', `${SITE}/photo/REDACTED/thumb`, 11, 'ok', { wallTime: 1 }), tailEvent('GET', `${SITE}/photo/REDACTED/full`, 3, 'exceededCpu', { wallTime: 30000 }),
  ];
  for (const events of [mixed, mixed.slice(0, 2), mixed.slice(0, 3), [mixed[0]], []]) {
    for (const options of [{}, { expect: MAIN_OPERATIONS.visitor }, { limitMs: 5 }]) {
      const original = summarize(events, options);
      for (const wall of [undefined, 0, 0.001, 9, 10, 99999, -5, null, '3', NaN]) {
        const changed = events.map((event) => { const copy = { ...event }; if (wall === undefined) { delete copy.wallTime; } else { copy.wallTime = wall; } return copy; });
        const summary = summarize(changed, options);
        assert.deepEqual(summary, original, `wallTime = ${String(wall)}`);
        assert.equal(formatReport(summary, options.limitMs || 10), formatReport(original, options.limitMs || 10));
      }
    }
  }

  // 是請求、但網址讀不出來：不會被默默略過。它沒有數值的話，一樣讓整體無法判定
  const noUrl = { outcome: 'ok', event: { request: { method: 'post' } } };
  assert.equal(operationOf(noUrl), `POST ${UNREADABLE_URL}`);
  assert.equal(operationOf({ event: { request: { method: 'GET', url: 'not a url' } } }), `GET ${UNREADABLE_URL}`);
  const withStray = summarize([tailEvent('GET', `${SITE}/`, 1), noUrl]);
  assert.deepEqual([withStray.verdict, withStray.total, withStray.missing], ['unknown', 2, 1]);
  assert.equal(summarize([tailEvent('GET', `${SITE}/`, 1), { ...noUrl, cpuTime: 2 }]).verdict, 'pass');
  assert.equal(summarize([tailEvent('GET', `${SITE}/`, 1), { ...noUrl, cpuTime: 20 }]).verdict, 'fail');
  // 方法欄位裡的怪東西不會被原樣印出來
  assert.equal(operationOf({ event: { request: { method: 'GET\n<script>', url: `${SITE}/` } } }), 'GETSCRIPT /');

  // 結束狀態欄位裡的怪東西不會被原樣印出來
  const oddOutcome = formatReport(summarize([{ ...tailEvent('GET', `${SITE}/`, 1), outcome: 'ok\n<b>INJECTED</b>' }, { ...tailEvent('GET', `${SITE}/`, 1), outcome: { a: 1 } }]));
  assert.ok(!oddOutcome.includes('INJECTED') && oddOutcome.includes('unknown×2'));

  // 結束狀態不是 ok 的請求：報告裡會提醒（數字只到中斷為止），判定仍然只看 CPU 數值
  const interrupted = summarize([tailEvent('GET', `${SITE}/`, 1), tailEvent('POST', `${SITE}/reply`, 2, 'exception'), tailEvent('GET', `${SITE}/photo/${'ab'.repeat(16)}/full`, 1, 'canceled')]);
  assert.equal(interrupted.verdict, 'pass');
  assert.match(formatReport(interrupted), /注意：有請求的結束狀態不是 ok（.*exception×1.*）/);
  assert.ok(!formatReport(summarize([tailEvent('GET', `${SITE}/`, 1)])).includes('注意'));
});

test('cpu_report --expect：驗收時要求每一種主要操作都至少有一筆有效的量測；還沒量到的不算通過', () => {
  const id = 'ab'.repeat(16);
  const visitorAll = [
    tailEvent('POST', `${SITE}/login`, 3), tailEvent('GET', `${SITE}/`, 2), tailEvent('GET', `${SITE}/photo/${id}/thumb`, 1),
    tailEvent('GET', `${SITE}/photo/${id}/full`, 1), tailEvent('POST', `${SITE}/reply`, 4),
  ];
  assert.deepEqual(MAIN_OPERATIONS.visitor, ['POST /login', 'GET /', 'GET /photo/:id/thumb', 'GET /photo/:id/full', 'POST /reply']);
  assert.deepEqual(MAIN_OPERATIONS.admin, ['GET /', 'POST /photos', 'POST /access/generate']);
  // ACCEPTANCE.md 的 B-4 表格裡列的操作，和這裡要求的是同一組
  const acceptance = source('ACCEPTANCE.md');
  for (const operation of [...MAIN_OPERATIONS.visitor, ...MAIN_OPERATIONS.admin]) { assert.ok(acceptance.includes(`\`${operation}\``), `ACCEPTANCE.md 的 B-4 要有 ${operation}`); }

  // 每一種都量到、都有數值、都在上限以內：通過
  const complete = summarize(visitorAll, { expect: MAIN_OPERATIONS.visitor });
  assert.deepEqual([complete.verdict, complete.uncovered], ['pass', []]);
  assert.match(formatReport(complete, 10, { expectLabel: '訪客端' }), /✔ 收到的 5 筆請求都有 CPU 數值，而且都低於 10 ms；訪客端的每一種主要操作都至少量到一筆/);
  // 多量到別的操作不影響
  assert.equal(summarize([...visitorAll, tailEvent('GET', `${SITE}/session`, 0)], { expect: MAIN_OPERATIONS.visitor }).verdict, 'pass');

  // 只量到開頁面：其他主要操作還沒量到 → 無法判定，表裡把沒量到的列出來
  const onlyHome = summarize([tailEvent('GET', `${SITE}/`, 1)], { expect: MAIN_OPERATIONS.visitor });
  assert.equal(onlyHome.verdict, 'unknown');
  assert.deepEqual(onlyHome.uncovered, ['GET /photo/:id/full', 'GET /photo/:id/thumb', 'POST /login', 'POST /reply']);
  assert.deepEqual([rowOf(onlyHome, 'POST /reply').count, rowOf(onlyHome, 'POST /reply').measured, rowOf(onlyHome, 'POST /reply').status], [0, 0, 'unknown']);
  const onlyHomeReport = formatReport(onlyHome, 10, { expectLabel: '訪客端' });
  assert.match(onlyHomeReport, /POST \/reply\s+0／0\s+—／—／—\s+？ 無法判定　還沒量到/);
  assert.match(onlyHomeReport, /？ 無法判定：量到的 1 筆都低於 10 ms，但一定要量的操作裡還有沒量到的：.*POST \/reply/);
  assert.ok(!onlyHomeReport.includes('✔ 收到的'));
  // 沒有指定 --expect 時，同樣的資料是通過，但報告會說明沒有核對涵蓋範圍
  const loose = summarize([tailEvent('GET', `${SITE}/`, 1)]);
  assert.equal(loose.verdict, 'pass');
  assert.match(formatReport(loose), /沒有核對是不是每一種主要操作都量過；驗收時請加 --expect visitor 或 --expect admin/);

  // 主要操作有請求、但整組沒有數值（Codex 複核的第二種案例，換成有 --expect 的情況）：無法判定
  const admin = 'https://ayaka-room-admin.example.workers.dev';
  const uploadBlind = summarize([tailEvent('GET', `${admin}/`, 2), tailEvent('POST', `${admin}/photos`, undefined), tailEvent('POST', `${admin}/access/generate`, 3)], { expect: MAIN_OPERATIONS.admin });
  assert.deepEqual([uploadBlind.verdict, uploadBlind.uncovered], ['unknown', ['POST /photos']]);
  // 超限優先：就算還有沒量到的，也是沒通過；報告同時列出沒量到的
  const overAndUncovered = summarize([tailEvent('GET', `${admin}/`, 2), tailEvent('POST', `${admin}/photos`, 14)], { expect: MAIN_OPERATIONS.admin });
  assert.equal(overAndUncovered.verdict, 'fail');
  assert.match(formatReport(overAndUncovered, 10, { expectLabel: '管理端' }), /✖ 有操作的 CPU 時間達到或超過 10 ms[\s\S]*還沒有有效量測的：POST \/access\/generate。/);
});

test('cpu_report：照片編號被顯示成 REDACTED 時，只有已確認的兩種路徑算成照片的操作；其他路徑不會被誤算', () => {
  // 2026-12-10 第一次對正式環境的輸出執行：wrangler tail 把網址裡的照片編號換成字面上的 REDACTED
  const id = 'ab'.repeat(16);
  const op = (method, pathAndQuery) => operationOf(tailEvent(method, `${SITE}${pathAndQuery}`, 1));
  const photoOps = ['GET /photo/:id/thumb', 'GET /photo/:id/full'];

  // 已確認的兩種路徑
  assert.equal(op('GET', '/photo/REDACTED/thumb'), 'GET /photo/:id/thumb');
  assert.equal(op('GET', '/photo/REDACTED/full'), 'GET /photo/:id/full');
  assert.equal(op('GET', '/photo/REDACTED/full?v=1&secret=should-not-appear'), 'GET /photo/:id/full', '網址參數照樣不列入');
  // 32 個字的編號（本機、或沒有被遮住的時候）和原本一樣
  assert.equal(op('GET', `/photo/${id}/thumb`), 'GET /photo/:id/thumb');
  assert.equal(op('GET', `/photo/${id}/full`), 'GET /photo/:id/full');
  // 方法不同就是另一種操作，不會算進「GET 照片」那兩列
  assert.equal(op('HEAD', '/photo/REDACTED/thumb'), 'HEAD /photo/:id/thumb');
  assert.equal(op('POST', '/photo/REDACTED/full'), 'POST /photo/:id/full');

  // 其他路徑：照原樣列成另一種操作，不是照片的操作
  const others = {
    '/photo/REDACTED': 'GET /photo/REDACTED',
    '/photo/REDACTED/': 'GET /photo/REDACTED/',
    '/photo/REDACTED/thumb/': 'GET /photo/REDACTED/thumb/',
    '/photo/REDACTED/thumb/extra': 'GET /photo/REDACTED/thumb/extra',
    '/photo/REDACTED/other': 'GET /photo/REDACTED/other',
    '/photo/REDACTED/thumbnail': 'GET /photo/REDACTED/thumbnail',
    '/photo/REDACTED/full.jpg': 'GET /photo/REDACTED/full.jpg',
    '/photo/REDACTED/THUMB': 'GET /photo/REDACTED/THUMB',
    '/photo/redacted/thumb': 'GET /photo/redacted/thumb',
    '/photo/REDACTED2/thumb': 'GET /photo/REDACTED2/thumb',
    '/photo/XREDACTED/thumb': 'GET /photo/XREDACTED/thumb',
    '/photo/REDACTED/REDACTED': 'GET /photo/REDACTED/REDACTED',
    '/photo//thumb': 'GET /photo//thumb',
    '/photo/thumb': 'GET /photo/thumb',
    '/photos/REDACTED/thumb': 'GET /photos/REDACTED/thumb',
    '/photos/REDACTED/delete': 'GET /photos/REDACTED/delete',
    '/replies/REDACTED/delete': 'GET /replies/REDACTED/delete',
    '/x/photo/REDACTED/thumb': 'GET /x/photo/REDACTED/thumb',
    '/REDACTED/thumb': 'GET /REDACTED/thumb',
    '/REDACTED': 'GET /REDACTED',
    // 有人直接要「:id」這種字面上的網址：冒號會被換掉，不會和換出來的 :id 混在一起
    '/photo/:id/thumb': 'GET /photo/%3Aid/thumb',
    '/photo/:id/full': 'GET /photo/%3Aid/full',
    // 編號的長度不對：不是照片的網址
    [`/photo/${id}${id}/thumb`]: 'GET /photo/:id:id/thumb',
    [`/photo/${id}a/full`]: 'GET /photo/:ida/full',
    [`/photo/${id.slice(1)}/thumb`]: `GET /photo/${id.slice(1)}/thumb`,
  };
  for (const [pathname, expected] of Object.entries(others)) {
    assert.equal(op('GET', pathname), expected, pathname);
    assert.ok(!photoOps.includes(op('GET', pathname)), `${pathname} 不可以被算成照片的操作`);
  }

  // 這些路徑有量到，也補不了「照片還沒量到」：要求的仍然是那兩種操作
  const strays = Object.keys(others).map((pathname) => tailEvent('GET', `${SITE}${pathname}`, 1));
  const base = [tailEvent('POST', `${SITE}/login`, 3), tailEvent('GET', `${SITE}/`, 2), tailEvent('POST', `${SITE}/reply`, 4)];
  const withoutPhotos = summarize([...base, ...strays], { expect: MAIN_OPERATIONS.visitor });
  assert.equal(withoutPhotos.verdict, 'unknown');
  assert.deepEqual(withoutPhotos.uncovered, ['GET /photo/:id/full', 'GET /photo/:id/thumb']);
  assert.deepEqual([rowOf(withoutPhotos, 'GET /photo/:id/thumb').count, rowOf(withoutPhotos, 'GET /photo/:id/full').count], [0, 0]);
  assert.equal(withoutPhotos.total, base.length + strays.length, '每一筆請求都還在統計裡，沒有被丟掉');
  // 加上真正的兩種之後才算量到
  const withPhotos = summarize([...base, ...strays, tailEvent('GET', `${SITE}/photo/REDACTED/thumb`, 2), tailEvent('GET', `${SITE}/photo/REDACTED/full`, 2)], { expect: MAIN_OPERATIONS.visitor });
  assert.deepEqual([withPhotos.verdict, withPhotos.uncovered], ['pass', []]);
  assert.deepEqual([rowOf(withPhotos, 'GET /photo/:id/thumb').count, rowOf(withPhotos, 'GET /photo/:id/full').count], [1, 1], '那些別的路徑沒有混進這兩列');
  // 遮住的和沒遮住的編號算在同一列
  const mixed = summarize([tailEvent('GET', `${SITE}/photo/REDACTED/thumb`, 2), tailEvent('GET', `${SITE}/photo/${id}/thumb`, 3)]);
  assert.deepEqual([rowOf(mixed, 'GET /photo/:id/thumb').count, rowOf(mixed, 'GET /photo/:id/thumb').max, mixed.rows.length], [2, 3, 1]);
});

test('cpu_report：照 2026-12-10 正式環境那一次的形狀（照片編號是 REDACTED、登入 11 ms）：照片認得出來，11 ms 仍然是沒通過', () => {
  // 這不是那一次的原始紀錄——那一次只留下統計表，沒有逐筆的資料。這裡是照統計表上的筆數與數值寫的測試資料
  const production = [
    tailEvent('GET', `${SITE}/`, 0), tailEvent('GET', `${SITE}/`, 1), tailEvent('GET', `${SITE}/`, 3),
    tailEvent('GET', `${SITE}/photo/REDACTED/thumb`, 2), tailEvent('GET', `${SITE}/photo/REDACTED/thumb`, 3),
    tailEvent('GET', `${SITE}/photo/REDACTED/full`, 2),
    tailEvent('POST', `${SITE}/login`, 11), tailEvent('POST', `${SITE}/logout`, 2), tailEvent('POST', `${SITE}/reply`, 5),
  ];
  const expect = MAIN_OPERATIONS.visitor;
  const summary = summarize(production, { expect });
  assert.equal(summary.verdict, 'fail', '登入 11 ms：達到或超過 10 ms，沒通過');
  assert.deepEqual(summary.uncovered, [], '五種主要操作都有量到（修正之前，照片的兩種被當成還沒量到）');
  assert.deepEqual([summary.total, summary.measured, summary.missing], [9, 9, 0], '九筆請求、九個 CPU 數值，一筆都沒有少');
  assert.deepEqual(summary.rows.map((row) => [row.operation, row.count, row.measured, row.min, row.median, row.max, row.status, row.outcomes]), [
    ['GET /', 3, 3, 0, 1, 3, 'pass', { ok: 3 }],
    ['GET /photo/:id/full', 1, 1, 2, 2, 2, 'pass', { ok: 1 }],
    ['GET /photo/:id/thumb', 2, 2, 2, 2, 3, 'pass', { ok: 2 }],
    ['POST /login', 1, 1, 11, 11, 11, 'fail', { ok: 1 }],
    ['POST /logout', 1, 1, 2, 2, 2, 'pass', { ok: 1 }],
    ['POST /reply', 1, 1, 5, 5, 5, 'pass', { ok: 1 }],
  ]);
  const report = formatReport(summary, 10, { expectLabel: '訪客端' });
  assert.match(report, /POST \/login\s+1／1\s+11／11／11\s+✖ 達到或超過上限　ok×1/);
  assert.match(report, /GET \/photo\/:id\/thumb\s+2／2\s+2／2／3\s+✔　ok×2/);
  assert.match(report, /GET \/photo\/:id\/full\s+1／1\s+2／2／2\s+✔　ok×1/);
  assert.match(report, /^✖ 有操作的 CPU 時間達到或超過 10 ms/m);
  for (const absent of ['REDACTED', '還沒量到', '還沒有有效量測的', '✔ 收到的', '？', 'example.workers.dev', 'login_ok']) { assert.ok(!report.includes(absent), `報告裡不應該有「${absent}」`); }

  // 10 ms 的門檻沒有變：剛好 10 也是沒通過，9 才是通過
  const withLogin = (cpu) => production.map((event) => (operationOf(event) === 'POST /login' ? { ...event, cpuTime: cpu } : event));
  assert.equal(summarize(withLogin(10), { expect }).verdict, 'fail');
  assert.equal(summarize(withLogin(10.5), { expect }).verdict, 'fail');
  assert.equal(summarize(withLogin(9), { expect }).verdict, 'pass');
  assert.match(formatReport(summarize(withLogin(9), { expect }), 10, { expectLabel: '訪客端' }), /✔ 收到的 9 筆請求都有 CPU 數值，而且都低於 10 ms；訪客端的每一種主要操作都至少量到一筆/);
  // 之後量到比較低的數值，蓋不掉那一筆：同一批裡只要有一筆達到上限就是沒通過，最大值還是 11
  const later = summarize([...production, ...[3, 4, 3, 5, 4].map((cpu) => tailEvent('POST', `${SITE}/login`, cpu))], { expect });
  assert.equal(later.verdict, 'fail');
  assert.deepEqual([rowOf(later, 'POST /login').count, rowOf(later, 'POST /login').min, rowOf(later, 'POST /login').max, rowOf(later, 'POST /login').status], [6, 3, 11, 'fail']);

  // 缺值、缺操作、被平台中止：判定都和原本一樣
  const calm = withLogin(4);
  const missingValue = summarize(calm.map((event, i) => (i === 3 ? { ...event, cpuTime: undefined } : event)), { expect });
  assert.equal(missingValue.verdict, 'unknown', '照片的請求少了 CPU 數值：無法判定，不是通過');
  assert.deepEqual([rowOf(missingValue, 'GET /photo/:id/thumb').count, rowOf(missingValue, 'GET /photo/:id/thumb').measured, rowOf(missingValue, 'GET /photo/:id/thumb').missing, rowOf(missingValue, 'GET /photo/:id/thumb').status], [2, 1, 1, 'unknown']);
  const missingOperation = summarize(calm.filter((event) => operationOf(event) !== 'GET /photo/:id/full'), { expect });
  assert.deepEqual([missingOperation.verdict, missingOperation.uncovered], ['unknown', ['GET /photo/:id/full']]);
  const killed = summarize([...calm, tailEvent('GET', `${SITE}/photo/REDACTED/full`, 1, 'exceededCpu')], { expect });
  assert.equal(killed.verdict, 'fail');
  assert.deepEqual(rowOf(killed, 'GET /photo/:id/full').outcomes, { ok: 1, exceededCpu: 1 });
  const wallOnly = summarize(calm.map((event, i) => (i === 5 ? { ...event, cpuTime: undefined, wallTime: 2 } : event)), { expect });
  assert.equal(wallOnly.verdict, 'unknown', '不拿 wallTime 代替 CPU 時間');

  // 命令列：結束代碼也一樣（1＝達到上限、0＝通過、2＝無法判定）
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cpu-report-redacted-'));
  try {
    const run = (events, args = ['--expect', 'visitor']) => {
      const file = path.join(dir, `events-${Math.random().toString(16).slice(2)}.json`);
      writeFileSync(file, events.map((event) => JSON.stringify(event, null, 2)).join('\n'));
      const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'cpu_report.mjs'), file, ...args], { encoding: 'utf8' });
      return { code: result.status, out: result.stdout };
    };
    const real = run(production);
    assert.equal(real.code, 1);
    assert.match(real.out, /POST \/login\s+1／1\s+11／11／11\s+✖ 達到或超過上限/);
    assert.ok(!real.out.includes('REDACTED') && !real.out.includes('還沒量到'));
    assert.equal(run(withLogin(9)).code, 0);
    assert.equal(run(calm.filter((event) => !String(operationOf(event)).startsWith('GET /photo/'))).code, 2, '照片的兩種操作都沒有量到');
    assert.equal(run([...calm.filter((event) => !String(operationOf(event)).startsWith('GET /photo/')), tailEvent('GET', `${SITE}/photo/REDACTED/other`, 1), tailEvent('GET', `${SITE}/photos/REDACTED/thumb`, 1)]).code, 2, '別的路徑不能代替');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cpu_report --records：逐筆紀錄只有固定的八個欄位（網址只取路徑；不抄標頭與記錄內容）；每一筆列入統計的請求都在、順序不變', () => {
  const id = 'ab'.repeat(16), other = 'cd'.repeat(16);
  const events = [
    tailEvent('GET', `${SITE}/?lang=zh&secret=should-not-appear`, 3, 'ok', { wallTime: 41, eventTimestamp: 1765335900000 }),
    { ...tailEvent('POST', `${SITE}/login`, 11, 'ok', { wallTime: 187, eventTimestamp: 1765335912345 }), event: { request: { method: 'POST', url: `${SITE}/login`, headers: { cookie: 'REDACTED' } }, response: { status: 303 } } },
    tailEvent('GET', `${SITE}/photo/REDACTED/thumb`, 2, 'ok', { wallTime: 60 }),
    tailEvent('GET', `${SITE}/photo/${id}/full?v=${other}`, undefined, 'ok', { wallTime: 75 }),          // 沒有 CPU 數值
    tailEvent('POST', `${SITE}/reply`, '5', 'exception'),                                                 // CPU 數值不是數字
    { outcome: 'ok', event: { cron: '* * * * *' }, cpuTime: 1 },                                          // 不是請求：不列入
    { outcome: 'exceededCpu', event: null, cpuTime: 30 },                                                 // 不是請求、但被平台中止：列入
    { outcome: 'ok\n<b>x</b>', event: { request: { method: 'GET', url: 'not a url' }, response: { status: 9999 } }, cpuTime: 1, wallTime: -4, eventTimestamp: 'yesterday' },
  ];
  const records = toRecords(events);
  assert.deepEqual(records, [
    { record: 1, seq: 1, operation: 'GET /', cpuTime: 3, wallTime: 41, outcome: 'ok', status: 200, eventTimestamp: 1765335900000 },
    { record: 1, seq: 2, operation: 'POST /login', cpuTime: 11, wallTime: 187, outcome: 'ok', status: 303, eventTimestamp: 1765335912345 },
    { record: 1, seq: 3, operation: 'GET /photo/:id/thumb', cpuTime: 2, wallTime: 60, outcome: 'ok', status: 200, eventTimestamp: 1 },
    { record: 1, seq: 4, operation: 'GET /photo/:id/full', cpuTime: null, wallTime: 75, outcome: 'ok', status: 200, eventTimestamp: 1 },
    { record: 1, seq: 5, operation: 'POST /reply', cpuTime: null, wallTime: null, outcome: 'exception', status: 200, eventTimestamp: 1 },
    { record: 1, seq: 6, operation: OTHER_EVENT, cpuTime: 30, wallTime: null, outcome: 'exceededCpu', status: null, eventTimestamp: null },
    { record: 1, seq: 7, operation: `GET ${UNREADABLE_URL}`, cpuTime: 1, wallTime: null, outcome: 'unknown', status: null, eventTimestamp: null },
  ]);
  assert.equal(RECORD_VERSION, 1);
  // 每一筆只有這八個欄位（wallTime 只是照抄，供對照；不合格的值寫成 null）。
  // 這一批輸入裡的主機名稱、網址參數、標頭、記錄內容、32 個字的編號都沒有被抄進去；
  // 但路徑本身是照原樣留下的，所以逐筆紀錄不是「保證去識別」的資料（見下面「不是已經去識別的資料」那個測試）
  for (const record of records) { assert.deepEqual(Object.keys(record), ['record', 'seq', 'operation', 'cpuTime', 'wallTime', 'outcome', 'status', 'eventTimestamp']); }
  for (const bad of [-4, '41', null, NaN, Infinity, { ms: 4 }, true]) { assert.equal(toRecords([tailEvent('GET', `${SITE}/`, 1, 'ok', { wallTime: bad })])[0].wallTime, null, String(bad)); }
  assert.equal(toRecords([tailEvent('GET', `${SITE}/`, 1)])[0].wallTime, null, '沒有這個欄位');
  const written = records.map((record) => JSON.stringify(record)).join('\n');
  for (const leak of ['should-not-appear', 'lang=zh', 'REDACTED', 'cookie', 'login_ok', id, other, 'example.workers.dev', 'ayaka-room', 'https://', '<b>', 'not a url', 'yesterday']) {
    assert.ok(!written.includes(leak), `逐筆紀錄裡不應該有 ${leak}`);
  }
  assert.equal(outcomeOf({ outcome: 'ok' }), 'ok');
  for (const odd of [{}, null, { outcome: 5 }, { outcome: 'ok ' }, { outcome: 'a'.repeat(41) }]) { assert.equal(outcomeOf(odd), 'unknown'); }
  assert.deepEqual(toRecords([]), []);
});

test('cpu_report --records：把逐筆紀錄讀回來重算，報告與判定和原本的一模一樣；紀錄被改壞的那一筆照樣算一筆', () => {
  const sameSummary = (events, options, label) => {
    const original = summarize(events, options);
    const text = toRecords(events).map((record) => JSON.stringify(record)).join('\n');
    const replayed = summarize(parseEvents(text), options);
    assert.deepEqual(replayed, original, label);
    assert.equal(formatReport(replayed, options.limitMs || 10, { expectLabel: '訪客端' }), formatReport(original, options.limitMs || 10, { expectLabel: '訪客端' }), label);
    // 再存一次、再讀一次，還是一樣（順序重新編號，內容不變）
    assert.deepEqual(toRecords(parseEvents(text)), toRecords(events), label);
    return original;
  };
  // 照 2026-12-10 那一次統計表的形狀：登入 11 ms，重算之後仍然是沒通過
  const production = [
    tailEvent('GET', `${SITE}/`, 0), tailEvent('GET', `${SITE}/`, 1), tailEvent('GET', `${SITE}/`, 3),
    tailEvent('GET', `${SITE}/photo/REDACTED/thumb`, 2), tailEvent('GET', `${SITE}/photo/REDACTED/thumb`, 3), tailEvent('GET', `${SITE}/photo/REDACTED/full`, 2),
    tailEvent('POST', `${SITE}/login`, 11), tailEvent('POST', `${SITE}/logout`, 2), tailEvent('POST', `${SITE}/reply`, 5),
  ];
  const replay = sameSummary(production, { expect: MAIN_OPERATIONS.visitor }, '2026-12-10 的形狀');
  assert.deepEqual([replay.verdict, replay.uncovered, rowOf(replay, 'POST /login').max], ['fail', [], 11]);

  // 固定種子的亂數：各種缺值、超限、被中止、不是請求的事件、讀不出來的網址
  let seed = 20261210;
  const next = () => { seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const pick = (list) => list[Math.floor(next() * list.length)];
  const id = 'ab'.repeat(16);
  const urls = [
    `${SITE}/`, `${SITE}/login`, `${SITE}/reply`, `${SITE}/photo/${id}/thumb`, `${SITE}/photo/REDACTED/full`, `${SITE}/photo/REDACTED/other`, `${SITE}/photo/:id/thumb`, 'not a url',
    // 很長的路徑、中文與空白（網址會把它們編碼）、奇怪的符號：存下來再讀回來，名稱要一模一樣
    `${SITE}/${'a'.repeat(3000)}`, `${SITE}/照片/測試 頁?x=1`, `${SITE}/a%0Ab/%7F/~!$&'()*+,;=@[]|^\`{}<>"x`, `${SITE}//double//slash/`, `${SITE}/%E2%80%A8line`,
    // 不是 http 的網址（正式環境不會有，但讀得出來的就照樣算）：路徑裡可能留著空白
    'mailto:a b', 'data:text/plain,hi there\u2028x', 'about:blank', 'file:///etc/x y', 'x:\u0001\u007f\u00e9 q',
  ];
  const methods = { [`${SITE}/login`]: 'POST', [`${SITE}/reply`]: 'POST', [`${SITE}//double//slash/`]: 'delete', [`${SITE}/%E2%80%A8line`]: 'P0ST-x' };
  const cpuValues = [0, 1, 3, 9, 9.99, 10, 10.5, 25, undefined, null, -1, '5', NaN, Infinity];
  const outcomes = ['ok', 'ok', 'ok', 'exception', 'canceled', 'exceededCpu', 'not valid!'];
  const seen = { pass: 0, fail: 0, unknown: 0, odd: 0 };
  for (let round = 0; round < 1500; round++) {
    const events = [];
    let odd = 0;
    for (let i = Math.floor(next() * 8); i > 0; i--) {
      if (next() < 0.1) { events.push({ outcome: pick(['ok', 'exceededCpu']), event: pick([null, { cron: '* * * * *' }]), cpuTime: pick(cpuValues) }); continue; }
      // 偶爾混進「自稱是逐筆紀錄、卻不是支援版本」的資料：存下來再讀回來，它們不能不見，結果也不能變
      if (round % 5 === 4 && next() < 0.15) {
        odd += 1;
        const marker = pick([{ record: 2 }, { record: '1' }, { record: null }, { record: 0 }, {}]);
        events.push({ ...marker, seq: 1, operation: pick(['POST /login', 'GET /']), cpuTime: pick(cpuValues), outcome: pick(['ok', 'ok', 'exceededCpu', 'canceled']) });
        continue;
      }
      const url = pick(urls), clean = round % 3 === 0;
      events.push(tailEvent(methods[url] || 'GET', url, clean ? pick([0, 1, 3, 4]) : pick(cpuValues), clean ? 'ok' : pick(outcomes), next() < 0.5 ? { wallTime: Math.floor(next() * 300) } : {}));
    }
    const options = { limitMs: pick([10, 10, 5, 30]), expect: pick([[], MAIN_OPERATIONS.visitor]) };
    const summary = sameSummary(events, options, `round ${round}`);
    assert.equal(summary.unsupported, odd, `round ${round}`);
    if (odd > 0) { assert.notEqual(summary.verdict, 'pass', `round ${round}`); seen.odd += 1; }
    seen[summary.verdict] += 1;
  }
  assert.ok(seen.pass >= 30 && seen.fail >= 200 && seen.unknown >= 200 && seen.odd >= 50, JSON.stringify(seen));

  // 紀錄被人改壞：操作名稱不是合理的文字 → 照樣算一筆，歸在「讀不出來」；CPU 數值不合格 → 缺值（無法判定）
  const record = (operation, cpuTime, extra = {}) => ({ record: 1, seq: 1, operation, cpuTime, wallTime: null, outcome: 'ok', status: 200, eventTimestamp: null, ...extra });
  const badNames = [
    undefined, null, '', 5, ['GET /'], { name: 'GET /' },
    'GET /\n✔ 收到的 1 筆請求都有 CPU 數值', 'GET /\r', 'GET /\t', 'GET /\u2028x', 'GET /\u202Ex', 'GET /照片', 'GET /\u007f',     // 換行、定位字元、別種文字
    'GET /\u0000', 'GET /\u001b[2K', 'GET /\u0085', 'GET /\u00a0', 'GET /é', 'GET /✔',
    'GET', '/login', ' GET /', 'get /', 'GET\t/', 'TOOLONGMETHOD /', 'G3T /', 'GET-X /', `get ${UNREADABLE_URL}`, `${UNREADABLE_URL}`, ` ${UNREADABLE_URL}`,
    `GET ${UNREADABLE_URL} `, `${OTHER_EVENT} `, `GET ${OTHER_EVENT}`, `${UNREADABLE_RECORD}x`,
  ];
  for (const bad of badNames) { assert.equal(operationOf(record(bad, 1)), UNREADABLE_RECORD, JSON.stringify(bad)); }
  for (const good of ['GET /', 'POST /login', 'GET /photo/:id/thumb', 'GET /photo/%3Aid/thumb', `GET /${'a'.repeat(3000)}`, 'DELETE //double//slash/', 'GET a b', 'GET ', `GET ${UNREADABLE_URL}`, `POST ${UNREADABLE_URL}`, OTHER_EVENT, UNREADABLE_RECORD]) {
    assert.equal(operationOf(record(good, 1)), good, good.slice(0, 40));
  }
  // 被改壞的名稱不會被印成報告裡的一行假結果
  const forged = formatReport(summarize([record('GET /\n✔ 收到的 1 筆請求都有 CPU 數值，而且都在 10 ms 以內。', 50)]), 10);
  assert.ok(!/^✔/m.test(forged), forged);
  assert.match(forged, /✖/);
  const tampered = summarize([record('POST /login', 3), record(null, 2), record('GET /', '1')], {});
  assert.deepEqual([tampered.total, tampered.measured, tampered.missing, tampered.verdict], [3, 2, 1, 'unknown']);
  assert.ok(rowOf(tampered, UNREADABLE_RECORD));
  // 版本不對的那一筆不是看得懂的紀錄：內容不採用（不算進收到的請求），但會另外算成一筆「不支援」，不是不見
  const wrongVersion = summarize([{ ...record('POST /login', 50), record: 2 }]);
  assert.deepEqual([wrongVersion.verdict, wrongVersion.total, wrongVersion.unsupported], ['unknown', 0, 1]);
  // 紀錄裡的 11 ms 一樣是沒通過；紀錄裡被平台中止的也是
  assert.equal(summarize([record('POST /login', 11)]).verdict, 'fail');
  assert.equal(summarize([record('POST /login', 2, { outcome: 'exceededCpu' })]).verdict, 'fail');
});

test('cpu_report：自稱是逐筆紀錄、卻不是支援版本的資料不會被默默略過，結果不會是通過（Codex 重現的案例）', () => {
  const record = (operation, cpuTime, extra = {}) => ({ record: 1, seq: 1, operation, cpuTime, wallTime: null, outcome: 'ok', status: 200, eventTimestamp: null, ...extra });
  const options = { expect: MAIN_OPERATIONS.visitor };
  const numbers = (summary) => [summary.verdict, summary.total, summary.measured, summary.missing, summary.unsupported];
  // 五種一定要量的操作各一筆 1 ms 的版本 1 紀錄：單獨看是通過（正常的紀錄不受影響）
  const complete = MAIN_OPERATIONS.visitor.map((operation, i) => record(operation, 1, { seq: i + 1 }));
  assert.deepEqual(numbers(summarize(complete, options)), ['pass', 5, 5, 0, 0]);
  assert.deepEqual(numbers(summarize(complete)), ['pass', 5, 5, 0, 0]);

  // Codex 的案例：再混進一筆 record: 2、POST /login、cpuTime 11、outcome ok。修正前這一筆被當成雜訊略過，結果是通過
  const codex = { record: 2, seq: 6, operation: 'POST /login', cpuTime: 11, outcome: 'ok' };
  const mixed = summarize([...complete, codex], options);
  assert.deepEqual(numbers(mixed), ['unknown', 5, 5, 0, 1]);
  const row = rowOf(mixed, UNSUPPORTED_RECORD);
  assert.deepEqual([row.count, row.measured, row.missing, row.min, row.max, row.status, row.outcomes], [1, 0, 1, null, null, 'unknown', {}]);
  assert.deepEqual([rowOf(mixed, 'POST /login').count, rowOf(mixed, 'POST /login').max], [1, 1], '那一筆的內容沒有被採用，也沒有被算進登入那一列');
  const report = formatReport(mixed, 10, { expectLabel: '訪客端' });
  assert.match(report, /（不支援的逐筆紀錄）\s+0／1\s+—／—／—\s+？ 無法判定　1 筆的格式不是這支工具支援的，內容沒有採用/);
  assert.match(report, /^？ 無法判定：有 1 筆資料自稱是逐筆紀錄，但不是這支工具支援的格式（支援的版本：1）。它們的內容沒有採用，也不能當作不存在，所以不能判定通過。/m);
  assert.ok(!report.includes('✔ 收到的') && !/^✖/m.test(report), report);

  // 各種「帶著標記、卻不是版本 1」的寫法，放在前面、中間、後面，有沒有 --expect、內容寫什麼，都一樣：算一筆不支援，不會是通過
  const markers = [
    { record: 2 }, { record: 0 }, { record: -1 }, { record: 1.5 }, { record: 3 }, { record: 100 }, { record: '1' }, { record: '2' }, { record: 'v1' }, { record: '' },
    { record: null }, { record: true }, { record: false }, { record: [1] }, { record: { version: 1 } }, { record: undefined },
    {},                                    // 沒有 record 欄位，但有 operation 而沒有 event：標記被拿掉的紀錄
  ];
  const contents = [
    { operation: 'POST /login', cpuTime: 11, outcome: 'ok' }, { operation: 'POST /login', cpuTime: 1, outcome: 'ok' }, { operation: 'GET /', cpuTime: 0 },
    { operation: 'GET /photo/:id/thumb', outcome: 'canceled' }, { operation: 5, cpuTime: '11' }, { operation: null },
  ];
  let checked = 0;
  for (const marker of markers) {
    for (const content of contents) {
      const odd = { ...content, ...marker, seq: 9 };
      assert.equal(isUnsupportedRecord(odd), true, JSON.stringify(odd));
      assert.equal(operationOf(odd), UNSUPPORTED_RECORD, JSON.stringify(odd));
      for (const events of [[odd, ...complete], [...complete.slice(0, 2), odd, ...complete.slice(2)], [...complete, odd]]) {
        for (const opts of [options, {}, { limitMs: 30 }]) {
          const summary = summarize(events, opts);
          assert.deepEqual(numbers(summary), ['unknown', 5, 5, 0, 1], JSON.stringify(odd));
          assert.match(formatReport(summary, opts.limitMs || 10), /^？ 無法判定：有 1 筆資料自稱是逐筆紀錄/m);
          checked += 1;
        }
      }
    }
  }
  assert.equal(checked, markers.length * contents.length * 9);
  // 只有不支援的資料、沒有別的：無法判定，而且說得出原因（不是「沒有收到任何請求」）
  const alone = summarize([codex]);
  assert.deepEqual(numbers(alone), ['unknown', 0, 0, 0, 1]);
  assert.match(formatReport(alone, 10), /^？ 無法判定：有 1 筆資料自稱是逐筆紀錄[^\n]*\n  另外，沒有其他看得懂的請求紀錄。/m);
  // 好幾筆不支援的：每一筆都算
  assert.equal(summarize([codex, ...complete, { record: 3 }, { operation: 'GET /' }], options).unsupported, 3);
  // 同時還有缺值或沒量到的操作：一樣是無法判定，三種原因都列出來
  const several = summarize([codex, record('POST /login', undefined), record('GET /', 1)], options);
  assert.deepEqual(numbers(several), ['unknown', 2, 1, 1, 1]);
  const severalReport = formatReport(several, 10, { expectLabel: '訪客端' });
  assert.match(severalReport, /另外有 1 筆請求沒有有效的 CPU 數值：POST \/login（0／1）。/);
  assert.match(severalReport, /另外，一定要量的操作裡還沒有有效量測的：GET \/photo\/:id\/full、GET \/photo\/:id\/thumb、POST \/login、POST \/reply。/);

  // 原本的規則照舊：版本 1 的紀錄 10 ms、11 ms、被平台中止，都是沒通過；混了不支援的資料時也是（沒通過優先），而且報告會提到那些資料
  for (const failing of [record('POST /login', 10), record('POST /login', 11), record('POST /login', 10.5), record('GET /', 1, { outcome: 'exceededCpu' })]) {
    assert.equal(summarize([...complete, failing], options).verdict, 'fail');
    const both = summarize([...complete, failing, codex], options);
    assert.deepEqual([both.verdict, both.unsupported], ['fail', 1]);
    const text = formatReport(both, 10, { expectLabel: '訪客端' });
    assert.match(text, /^✖ 有操作的 CPU 時間達到或超過 10 ms/m);
    assert.match(text, /^  另外，有 1 筆資料自稱是逐筆紀錄，但不是這支工具支援的格式/m);
  }
  assert.equal(summarize([...complete, record('POST /login', 9.99)], options).verdict, 'pass', '低於上限的版本 1 紀錄照舊是通過');
  // 不支援的那一筆寫著被平台中止：沿用「exceededCpu 不管是什麼資料都算沒通過」的規則（修正前就是這樣，沒有變鬆）
  const exceeded = summarize([...complete, { ...codex, cpuTime: 1, outcome: 'exceededCpu' }], options);
  assert.deepEqual(numbers(exceeded), ['fail', 5, 5, 0, 1]);
  assert.deepEqual([rowOf(exceeded, UNSUPPORTED_RECORD).status, rowOf(exceeded, UNSUPPORTED_RECORD).outcomes], ['fail', { exceededCpu: 1 }]);
  // 它的 CPU 數值不會被讀：就算寫的是 1 ms 也不算有效的量測、寫 50 ms 也不會因此變成「沒通過」（看不懂的格式不照自己的意思讀）
  for (const cpuTime of [0, 1, 9, 10, 11, 50, 1e9, -1, null, '11']) {
    assert.deepEqual(numbers(summarize([...complete, { ...codex, cpuTime }], options)), ['unknown', 5, 5, 0, 1], String(cpuTime));
  }

  // 不算「自稱是逐筆紀錄」的：wrangler tail 的事件（有 event；就算剛好也有 operation）、其他不是請求的事件——這些照原本的規則
  const tail = tailEvent('POST', `${SITE}/login`, 3);
  for (const plain of [tail, { ...tail, operation: 'POST /whatever' }, { outcome: 'ok', event: null }, { outcome: 'ok', event: { cron: '* * * * *' } }, {}, { cpuTime: 11, outcome: 'ok' }, { seq: 6, cpuTime: 11 }, null, 5, 'x', [1]]) {
    assert.equal(isUnsupportedRecord(plain), false, JSON.stringify(plain));
  }
  assert.equal(operationOf({ ...tail, operation: 'POST /whatever' }), 'POST /login');
  assert.deepEqual(numbers(summarize([...complete, { outcome: 'ok', event: null }, {}, { cpuTime: 11, outcome: 'ok' }], options)), ['pass', 5, 5, 0, 0]);
  // record 是數字 1 就是支援的版本（JSON 裡寫 1.0、1e0 讀進來也是 1）
  assert.deepEqual(numbers(summarize(parseEvents('{"record":1.0,"operation":"GET /","cpuTime":1,"outcome":"ok"}\n{"record":1e0,"operation":"GET /","cpuTime":2,"outcome":"ok"}'))), ['pass', 2, 2, 0, 0]);
});

test('cpu_report --records：不支援的逐筆紀錄另存之後記號還在，再重算一樣不會是通過（洗不掉）', () => {
  const record = (operation, cpuTime, extra = {}) => ({ record: 1, seq: 1, operation, cpuTime, wallTime: null, outcome: 'ok', status: 200, eventTimestamp: null, ...extra });
  const options = { expect: MAIN_OPERATIONS.visitor };
  const complete = MAIN_OPERATIONS.visitor.map((operation, i) => record(operation, 1, { seq: i + 1 }));
  const codex = { record: 2, seq: 6, operation: 'POST /login', cpuTime: 11, outcome: 'ok', status: 303, wallTime: 190, eventTimestamp: 1765335912345, secret: 'should-not-appear' };
  const lines = (records) => records.map((item) => JSON.stringify(item)).join('\n');
  const marker = (seq, outcome = 'unknown') => ({ record: 1, seq, operation: UNSUPPORTED_RECORD, cpuTime: null, wallTime: null, outcome, status: null, eventTimestamp: null });

  // 另存：不支援的那一筆留下一筆記號，位置不變；原本的內容（11、POST /login、其他欄位）沒有抄過來
  const events = [...complete.slice(0, 3), codex, ...complete.slice(3)];
  const original = summarize(events, options);
  assert.deepEqual([original.verdict, original.unsupported], ['unknown', 1]);
  const saved = toRecords(events);
  assert.equal(saved.length, 6);
  assert.deepEqual(saved[3], marker(4));
  assert.deepEqual(saved.map((item) => item.seq), [1, 2, 3, 4, 5, 6]);
  for (const item of saved) { assert.deepEqual(Object.keys(item), ['record', 'seq', 'operation', 'cpuTime', 'wallTime', 'outcome', 'status', 'eventTimestamp']); }
  for (const leak of ['should-not-appear', '190', '303', '1765335912345', '"cpuTime":11']) { assert.ok(!lines(saved).includes(leak), leak); }

  // 另存、重算、再另存、再重算…：每一輪的統計、判定、報告文字都和第一次一樣，記號一直在
  let text = lines(saved);
  for (let cycle = 1; cycle <= 4; cycle++) {
    const replayed = parseEvents(text);
    const again = summarize(replayed, options);
    assert.deepEqual(again, original, `第 ${cycle} 輪`);
    assert.equal(formatReport(again, 10, { expectLabel: '訪客端' }), formatReport(original, 10, { expectLabel: '訪客端' }), `第 ${cycle} 輪`);
    assert.deepEqual(toRecords(replayed), saved, `第 ${cycle} 輪`);
    text = lines(toRecords(replayed));
  }
  // 記號就算被人填上看起來正常的內容（1 ms、ok、200），還是不支援：不會被當成一筆有效的量測
  for (const filled of [{ cpuTime: 1 }, { cpuTime: 1, outcome: 'ok', status: 200, wallTime: 5, eventTimestamp: 1 }, { cpuTime: 0, seq: 1 }]) {
    const tampered = summarize([...complete, { ...marker(6), ...filled }], options);
    assert.deepEqual([tampered.verdict, tampered.total, tampered.unsupported], ['unknown', 5, 1], JSON.stringify(filled));
    assert.deepEqual(toRecords([{ ...marker(6), ...filled }]), [marker(1)], '再另存時又變回空白的記號');
  }
  // 記號的名稱不會被當成一般的操作名稱；別的名稱也不會被當成記號
  assert.equal(operationOf(marker(1)), UNSUPPORTED_RECORD);
  assert.equal(isUnsupportedRecord(marker(1)), true);
  assert.equal(isUnsupportedRecord(record('GET /', 1)), false);
  assert.equal(operationOf(record(`${UNSUPPORTED_RECORD} `, 1)), UNREADABLE_RECORD);

  // 寫著被平台中止的不支援資料：另存之後還是「被平台中止」，重算還是沒通過
  const exceededEvents = [...complete, { ...codex, outcome: 'exceededCpu' }];
  const exceeded = summarize(exceededEvents, options);
  assert.equal(exceeded.verdict, 'fail');
  assert.deepEqual(toRecords(exceededEvents)[5], marker(6, 'exceededCpu'));
  assert.deepEqual(summarize(parseEvents(lines(toRecords(exceededEvents))), options), exceeded);
  // 其他的結束狀態不抄（看不懂的格式不照自己的意思讀），一律記成 unknown
  for (const outcome of ['ok', 'canceled', 'exception', 'not valid!', undefined, 5]) {
    assert.deepEqual(toRecords([{ ...codex, outcome }]), [marker(1)], String(outcome));
  }

  // 命令列：結束代碼、訊息、另存的檔案、拿另存的檔案再重算
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cpu-report-unsupported-'));
  try {
    const script = path.join(ROOT, 'scripts', 'cpu_report.mjs');
    const run = (args, extra = {}) => { const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', ...extra }); return { code: result.status, out: result.stdout, err: result.stderr }; };
    const write = (name, items) => { const file = path.join(dir, name); writeFileSync(file, `${lines(items)}\n`); return file; };
    // 正常的版本 1 紀錄：通過，結束代碼 0（沒有受這次修改影響）
    const clean = run([write('clean.jsonl', complete), '--expect', 'visitor']);
    assert.equal(clean.code, 0);
    assert.match(clean.out, /^✔ 收到的 5 筆請求都有 CPU 數值/m);
    // Codex 的案例：修正前結束代碼是 0；現在是 2（無法判定）
    const input = write('codex.jsonl', [...complete, { record: 2, seq: 6, operation: 'POST /login', cpuTime: 11, outcome: 'ok' }]);
    const resaved = path.join(dir, 'resaved.jsonl');
    const first = run([input, '--expect', 'visitor', '--records', resaved]);
    assert.equal(first.code, 2);
    assert.match(first.out, /^？ 無法判定：有 1 筆資料自稱是逐筆紀錄/m);
    assert.ok(!first.out.includes('✔ 收到的'));
    assert.match(first.out, /\n逐筆紀錄：6 筆，寫到 /);
    assert.match(first.out, /\n其中 1 筆是「不支援的逐筆紀錄」的記號：原本的內容沒有抄過來；之後拿這個檔案重算，一樣不會是通過。/);
    const resavedLines = readFileSync(resaved, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(resavedLines[5], marker(6));
    assert.deepEqual(resavedLines.slice(0, 5), complete);
    // 拿另存的檔案重算、再另存、再重算：一直是 2
    const second = run([resaved, '--expect', 'visitor', '--records', path.join(dir, 'resaved-2.jsonl')]);
    assert.equal(second.code, 2);
    assert.equal(readFileSync(path.join(dir, 'resaved-2.jsonl'), 'utf8'), readFileSync(resaved, 'utf8'));
    assert.equal(run([path.join(dir, 'resaved-2.jsonl'), '--expect', 'visitor']).code, 2);
    assert.equal(run([path.join(dir, 'resaved-2.jsonl')]).code, 2, '不加 --expect 也一樣');
    assert.equal(run(['--expect', 'visitor'], { input: readFileSync(input, 'utf8') }).code, 2, '從管線讀也一樣');
    // 標記被拿掉的那一種
    assert.equal(run([write('no-marker.jsonl', [...complete, { seq: 6, operation: 'POST /login', cpuTime: 11, outcome: 'ok' }]), '--expect', 'visitor']).code, 2);
    // 同時有版本 1 的 11 ms：沒通過（結束代碼 1），而且提到那筆不支援的資料
    const failing = run([write('fail.jsonl', [...complete, record('POST /login', 11), { record: 2, operation: 'GET /', cpuTime: 1 }]), '--expect', 'visitor']);
    assert.equal(failing.code, 1);
    assert.match(failing.out, /^  另外，有 1 筆資料自稱是逐筆紀錄/m);
    // 不支援的那一筆寫著被平台中止：沒通過
    assert.equal(run([write('exceeded.jsonl', [...complete, { record: 2, operation: 'GET /', outcome: 'exceededCpu' }]), '--expect', 'visitor']).code, 1);
    // 沒有不支援的資料時，另存的訊息不會提到記號
    const plain = run([path.join(dir, 'clean.jsonl'), '--records', path.join(dir, 'clean-2.jsonl')]);
    assert.equal(plain.code, 0);
    assert.ok(!plain.out.includes('記號'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cpu_report：報告與逐筆紀錄不是「已經去識別」的資料——認不得的路徑照原樣留下，讀回來的紀錄照抄', () => {
  const id = 'ab'.repeat(16);
  // 會被整理掉的：主機名稱、網址參數與 # 後面的部分、標頭、記錄內容、32 個小寫十六進位字的編號
  const cleaned = operationOf(tailEvent('GET', `${SITE}/photo/${id}/thumb?token=should-not-appear#frag`, 1));
  assert.equal(cleaned, 'GET /photo/:id/thumb');
  // 不會被整理掉的：其餘的路徑。這些都可能帶著可以辨識的內容，會原樣出現在報告與逐筆紀錄裡
  const kept = [
    ['/users/someone@example.com/profile', 'GET /users/someone@example.com/profile'],          // 路徑裡的電子郵件
    [`/photo/${'AB'.repeat(16)}/thumb`, `GET /photo/${'AB'.repeat(16)}/thumb`],                  // 大寫的 32 個字
    [`/photo/${'ab'.repeat(15)}a/thumb`, `GET /photo/${'ab'.repeat(15)}a/thumb`],                // 31 個字
    ['/orders/1234567890', 'GET /orders/1234567890'],                                            // 數字的編號
    ['/u/123e4567-e89b-12d3-a456-426614174000', 'GET /u/123e4567-e89b-12d3-a456-426614174000'],  // 有連字號的編號
    ['/reset/eyJhbGciOiJIUzI1NiJ9.e30.abc_DEF-123', 'GET /reset/eyJhbGciOiJIUzI1NiJ9.e30.abc_DEF-123'],   // 寫在路徑裡的憑證
    ['/replies/REDACTED/delete', 'GET /replies/REDACTED/delete'],                                // wrangler 自己遮掉的照原樣
  ];
  const events = kept.map(([pathname]) => tailEvent('GET', `${SITE}${pathname}`, 1));
  assert.deepEqual(events.map(operationOf), kept.map(([, name]) => name));
  const report = formatReport(summarize(events), 10);
  const written = toRecords(events).map((item) => JSON.stringify(item)).join('\n');
  for (const [, name] of kept) {
    assert.ok(report.includes(name), `報告裡照原樣出現：${name}`);
    assert.ok(written.includes(JSON.stringify(name)), `逐筆紀錄裡照原樣出現：${name}`);
  }
  // 讀回來的紀錄：operation 是照抄的，不會再整理一次——裡面如果有參數或編號，就留在報告與另存的檔案裡
  const record = (operation) => ({ record: 1, seq: 1, operation, cpuTime: 1, wallTime: null, outcome: 'ok', status: 200, eventTimestamp: null });
  for (const name of ['GET /search?q=someone&token=abc', `GET /photo/${id}/thumb`, 'POST /login#fragment', 'GET /users/someone@example.com']) {
    assert.equal(operationOf(record(name)), name);
    assert.ok(formatReport(summarize([record(name)]), 10).includes(name));
    assert.equal(toRecords([record(name)])[0].operation, name);
  }
  // 所以工具自己的說明與訊息不可以保證「沒有參數或編號」「已經去識別」
  const tool = source('scripts/cpu_report.mjs');
  for (const claim of ['去識別的逐筆紀錄', '沒有網址、參數、編號', '不含：網址、網址參數、照片或回覆的編號']) { assert.ok(!tool.includes(claim), claim); }
  assert.match(tool, /不保證不含可以辨識的內容/);
  const readme = source('README.md');
  assert.ok(!readme.includes('裡面沒有網址、網址參數、編號、標頭與記錄內容'));
  assert.match(readme, /不是保證去識別的資料/);
});

test('cpu_report：印在畫面上的檔案位置，家目錄的部分寫成 ~', () => {
  assert.equal(displayPath('/Users/someone/room-cpu-1.jsonl', '/Users/someone'), '~/room-cpu-1.jsonl');
  assert.equal(displayPath('/Users/someone/a/b.jsonl', '/Users/someone'), '~/a/b.jsonl');
  assert.equal(displayPath('/Users/someone', '/Users/someone'), '~');
  // 不在家目錄底下的照原樣；名字只是開頭一樣的別的資料夾不算
  assert.equal(displayPath('/tmp/x.jsonl', '/Users/someone'), '/tmp/x.jsonl');
  assert.equal(displayPath('/Users/someone-else/x.jsonl', '/Users/someone'), '/Users/someone-else/x.jsonl');
  assert.equal(displayPath('relative/x.jsonl', '/Users/someone'), 'relative/x.jsonl');
  // 家目錄讀不到、或是根目錄時，不做替換
  assert.equal(displayPath('/tmp/x.jsonl', ''), '/tmp/x.jsonl');
  assert.equal(displayPath('/tmp/x.jsonl', '/'), '/tmp/x.jsonl');
});

test('cpu_report --records：命令列——寫到指定的檔案；檔案已經存在就不開始、不覆蓋；之後可以拿那個檔案重算', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cpu-report-records-'));
  try {
    const script = path.join(ROOT, 'scripts', 'cpu_report.mjs');
    const production = [
      tailEvent('GET', `${SITE}/`, 3, 'ok', { wallTime: 20 }), tailEvent('POST', `${SITE}/login?x=should-not-appear`, 11, 'ok', { wallTime: 190 }),
      tailEvent('GET', `${SITE}/photo/REDACTED/thumb`, 2), tailEvent('GET', `${SITE}/photo/REDACTED/full`, 2), tailEvent('POST', `${SITE}/reply`, 5),
    ];
    const input = path.join(dir, 'tail.json');
    writeFileSync(input, production.map((event) => JSON.stringify(event, null, 2)).join('\n'));
    const out = path.join(dir, 'records.jsonl');
    const run = (args, options = {}) => { const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', ...options }); return { code: result.status, out: result.stdout, err: result.stderr }; };

    // 從檔案讀、寫出紀錄
    const first = run([input, '--expect', 'visitor', '--records', out]);
    assert.equal(first.code, 1, '登入 11 ms：沒通過（結束代碼不因為寫了紀錄而改變）');
    assert.match(first.out, /POST \/login\s+1／1\s+11／11／11\s+✖ 達到或超過上限/);
    assert.match(first.out, /\n逐筆紀錄：5 筆，寫到 .*路徑是照原樣留下的，不保證不含可以辨識的內容。只留在這台電腦、放在 repo 以外，不要提交。/);
    assert.ok(!first.out.includes('去識別'), '訊息不再說紀錄是去識別的');
    const saved = readFileSync(out, 'utf8');
    assert.equal(saved.trim().split('\n').length, 5);
    assert.deepEqual(saved.trim().split('\n').map((line) => JSON.parse(line)).map((r) => [r.seq, r.operation, r.cpuTime, r.wallTime, r.outcome, r.status]), [
      [1, 'GET /', 3, 20, 'ok', 200], [2, 'POST /login', 11, 190, 'ok', 200], [3, 'GET /photo/:id/thumb', 2, null, 'ok', 200], [4, 'GET /photo/:id/full', 2, null, 'ok', 200], [5, 'POST /reply', 5, null, 'ok', 200],
    ]);
    // 經過的時間只在紀錄檔裡；畫面上的報告沒有它
    assert.ok(!first.out.includes('190') && !first.out.includes('wallTime'));
    for (const leak of ['should-not-appear', 'REDACTED', 'example.workers.dev', 'login_ok', 'cookie']) { assert.ok(!saved.includes(leak), `紀錄檔裡不應該有 ${leak}`); }
    assert.equal(statSync(out).mode & 0o077, 0, '紀錄檔只有自己讀得到');

    // 拿紀錄檔重算：報告的表格與判定一樣
    const replay = run([out, '--expect', 'visitor']);
    assert.equal(replay.code, 1);
    assert.equal(replay.out.trimEnd(), first.out.slice(0, first.out.indexOf('\n逐筆紀錄：')).trimEnd());
    // 從管線讀也可以（wrangler tail 就是這樣接的）
    const piped = run(['--expect', 'visitor', '--records', path.join(dir, 'piped.jsonl')], { input: readFileSync(input, 'utf8') });
    assert.equal(piped.code, 1);
    assert.equal(readFileSync(path.join(dir, 'piped.jsonl'), 'utf8'), saved);

    // 檔案已經存在：不開始、不覆蓋、不印報告
    const again = run([input, '--records', out]);
    assert.equal(again.code, 64);
    assert.match(again.err, /已經存在，不會覆蓋/);
    assert.ok(!again.out.includes('✔') && !again.out.includes('✖'));
    assert.equal(readFileSync(out, 'utf8'), saved, '原本的紀錄沒有被動到');
    // 檔名沒寫、資料夾不存在：一樣不開始
    for (const args of [['--records'], ['--records', '--expect', 'visitor'], ['--records', path.join(dir, 'no-such-folder', 'x.jsonl')]]) {
      const bad = run([input, ...args]);
      assert.equal(bad.code, 64, args.join(' '));
      assert.match(bad.err, /用法/);
      assert.equal(bad.out, '');
    }
    // 沒有 --records 時不寫任何檔案（在一個空的工作目錄裡跑，跑完還是空的），輸出和原本一樣
    const emptyCwd = path.join(dir, 'cwd');
    mkdirSync(emptyCwd);
    const before = readdirSync(dir).sort();
    for (const options of [{ cwd: emptyCwd }, { cwd: emptyCwd, input: readFileSync(input, 'utf8') }]) {
      const plain = run(options.input ? ['--expect', 'visitor'] : [input, '--expect', 'visitor'], options);
      assert.equal(plain.code, 1);
      assert.ok(!plain.out.includes('逐筆紀錄'));
      assert.equal(plain.out.trimEnd(), replay.out.trimEnd());
    }
    assert.deepEqual(readdirSync(emptyCwd), []);
    assert.deepEqual(readdirSync(dir).sort(), before);
    // 檔名寫相對路徑時，寫在執行當下的目錄
    assert.equal(run([input, '--records', 'here.jsonl'], { cwd: emptyCwd }).code, 1);
    assert.equal(readFileSync(path.join(emptyCwd, 'here.jsonl'), 'utf8'), saved);
    // 沒有請求的時候：寫出空的紀錄檔，判定照舊是無法判定
    const empty = run(['--records', path.join(dir, 'empty.jsonl')], { input: 'nothing here' });
    assert.equal(empty.code, 2);
    assert.equal(readFileSync(path.join(dir, 'empty.jsonl'), 'utf8'), '');
    // 寫不進去（這裡用一個指向不存在位置的連結：不會順著連結寫到別的地方）：報告照印、結束代碼照舊，並且說明這一次沒有留下紀錄
    symlinkSync(path.join(dir, 'elsewhere.jsonl'), path.join(dir, 'link.jsonl'));
    const blocked = run([input, '--expect', 'visitor', '--records', path.join(dir, 'link.jsonl')]);
    assert.equal(blocked.code, 1);
    assert.equal(blocked.out.trimEnd(), replay.out.trimEnd());
    assert.match(blocked.err, /逐筆紀錄沒有寫成功（EEXIST）.*這一次沒有留下逐筆紀錄/);
    assert.ok(!existsSync(path.join(dir, 'elsewhere.jsonl')));
    // 畫面上的檔案位置：家目錄的部分寫成 ~，不帶使用者名稱
    const home = path.join(dir, 'home', 'someone');
    mkdirSync(home, { recursive: true });
    const env = { ...process.env, HOME: home };
    const shown = run([input, '--records', path.join(home, 'room-cpu-1.jsonl')], { env });
    assert.match(shown.out, /寫到 ~\/room-cpu-1\.jsonl。/);
    assert.ok(!shown.out.includes('someone') && !shown.err.includes('someone'));
    const exists = run([input, '--records', path.join(home, 'room-cpu-1.jsonl')], { env });
    assert.equal(exists.code, 64);
    assert.match(exists.err, /已經存在，不會覆蓋：~\/room-cpu-1\.jsonl/);
    const noFolder = run([input, '--records', path.join(home, 'missing', 'x.jsonl')], { env });
    assert.match(noFolder.err, /資料夾不存在：~\/missing/);
    assert.ok(!exists.err.includes('someone') && !noFolder.err.includes('someone'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cpu_report：隨機組合的事件（有的缺數值、有的超限、有的被平台中止），判定都和「照規則逐筆算」的結果一致', () => {
  // 固定種子的亂數：每次執行產生同一批資料
  let seed = 20261115;
  const next = () => { seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const pick = (list) => list[Math.floor(next() * list.length)];
  const id = 'ab'.repeat(16);
  const urls = [`${SITE}/`, `${SITE}/login`, `${SITE}/reply`, `${SITE}/photo/${id}/thumb`, `${SITE}/photo/${id}/full`];
  const methods = { [`${SITE}/login`]: 'POST', [`${SITE}/reply`]: 'POST' };
  const cpuValues = [0, 1, 3, 9, 9.99, 10, 10.5, 25, undefined, undefined, null, -1, '5', NaN, Infinity, true];
  const outcomes = ['ok', 'ok', 'ok', 'ok', 'exception', 'canceled', 'exceededCpu'];
  const seen = { pass: 0, fail: 0, unknown: 0 };
  for (let round = 0; round < 3000; round++) {
    const limitMs = pick([10, 10, 5, 30]);
    const expect = pick([[], [], MAIN_OPERATIONS.visitor]);
    const events = [];
    for (let i = Math.floor(next() * 7); i > 0; i--) {
      if (next() < 0.08) { events.push({ outcome: pick(['ok', 'exceededCpu']), event: pick([null, { cron: '* * * * *' }]), cpuTime: pick(cpuValues) }); continue; }   // 不是 HTTP 請求的事件
      const url = pick(urls);
      // 偶爾產生一批「乾淨」的資料，不然幾乎抽不到通過的組合
      const clean = round % 3 === 0;
      events.push(tailEvent(methods[url] || 'GET', url, clean ? pick([0, 1, 3, 4]) : pick(cpuValues), clean ? 'ok' : pick(outcomes)));
    }
    // 照規則逐筆算
    const counted = events.filter((e) => operationOf(e) !== null || e.outcome === 'exceededCpu');
    const valid = (e) => typeof e.cpuTime === 'number' && Number.isFinite(e.cpuTime) && e.cpuTime >= 0;
    const over = counted.some((e) => e.outcome === 'exceededCpu' || (valid(e) && e.cpuTime >= limitMs));
    const missing = counted.filter((e) => !valid(e)).length;
    const uncovered = expect.filter((operation) => !counted.some((e) => operationOf(e) === operation && valid(e)));
    const expected = over ? 'fail' : (counted.length === 0 || missing > 0 || uncovered.length > 0 ? 'unknown' : 'pass');

    const summary = summarize(events, { limitMs, expect });
    const context = JSON.stringify({ round, limitMs, expect: expect.length, events: events.map((e) => [operationOf(e), e.cpuTime === undefined ? '缺' : String(e.cpuTime), e.outcome]) });
    assert.equal(summary.verdict, expected, context);
    assert.deepEqual([summary.total, summary.measured, summary.missing], [counted.length, counted.length - missing, missing], context);
    assert.deepEqual([...summary.uncovered].sort(), [...uncovered].sort(), context);
    // 每一列的「有效／總數」加起來要對得上；通過的那幾列一定沒有缺值、也沒有超限
    assert.equal(summary.rows.reduce((sum, row) => sum + row.count, 0), counted.length, context);
    for (const row of summary.rows) {
      assert.equal(row.measured + row.missing, row.count, context);
      if (row.status === 'pass') { assert.ok(row.missing === 0 && !row.over && row.measured > 0 && row.max < limitMs, context); }
    }
    const report = formatReport(summary, limitMs, { expectLabel: expect.length ? '訪客端' : '' });
    assert.equal(report.includes('✔ 收到的'), expected === 'pass', context);
    assert.equal(/^✖ 有操作的 CPU 時間/m.test(report), expected === 'fail', context);
    assert.equal(/^？ 無法判定/m.test(report), expected === 'unknown', context);
    seen[expected] += 1;
  }
  assert.ok(seen.pass >= 100 && seen.fail >= 300 && seen.unknown >= 300, JSON.stringify(seen));   // 三種結果都有測到
});

test('cpu_report：上限不是大於 0 的數字時不會開始統計（否則每一筆都會被算成沒超過）；命令列的結束代碼', () => {
  for (const good of [10, 0.5, 30000]) { assert.equal(validLimit(good), true); }
  for (const bad of [0, -1, NaN, Infinity, '10', null, undefined]) {
    assert.equal(validLimit(bad), false, String(bad));
    if (bad !== undefined) { assert.throws(() => summarize([tailEvent('GET', `${SITE}/`, 50)], { limitMs: bad }), RangeError, String(bad)); }
  }
  assert.equal(summarize([tailEvent('GET', `${SITE}/`, 50)]).verdict, 'fail', '沒有指定上限時用 10 ms');

  const dir = mkdtempSync(path.join(os.tmpdir(), 'cpu-report-'));
  try {
    const run = (events, args = []) => {
      const file = path.join(dir, `events-${Math.random().toString(16).slice(2)}.json`);
      writeFileSync(file, events.map((e) => JSON.stringify(e, null, 2)).join('\n'));
      const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'cpu_report.mjs'), file, ...args], { encoding: 'utf8' });
      return { code: result.status, out: result.stdout, err: result.stderr };
    };
    const good = [tailEvent('GET', `${SITE}/`, 1), tailEvent('POST', `${SITE}/photos`, 7)];
    assert.equal(run(good).code, 0);
    assert.match(run(good).out, /✔ 收到的 2 筆請求都有 CPU 數值/);
    assert.equal(run([...good, tailEvent('POST', `${SITE}/photos`, 12)]).code, 1);
    // Codex 複核的案例：一筆有數值、另一個操作沒有數值 → 結束代碼 2（無法判定），不是 0
    const missing = run([tailEvent('GET', `${SITE}/`, 1), tailEvent('POST', `${SITE}/photos`, undefined)]);
    assert.equal(missing.code, 2);
    assert.match(missing.out, /POST \/photos\s+0／1\s+—／—／—\s+？ 無法判定/);
    assert.equal(run([]).code, 2);
    assert.equal(run([tailEvent('GET', `${SITE}/`, 12), tailEvent('POST', `${SITE}/photos`, undefined)]).code, 1, '超限優先於缺值');
    assert.equal(run(good, ['--limit', '5']).code, 1);
    assert.equal(run(good, ['--limit', '8']).code, 0);
    // --expect：主要操作沒有全部量到 → 2；全部量到 → 0
    const id = 'ab'.repeat(16);
    const visitorAll = [tailEvent('POST', `${SITE}/login`, 3), tailEvent('GET', `${SITE}/`, 2), tailEvent('GET', `${SITE}/photo/${id}/thumb`, 1), tailEvent('GET', `${SITE}/photo/${id}/full`, 1), tailEvent('POST', `${SITE}/reply`, 4)];
    assert.equal(run(good, ['--expect', 'visitor']).code, 2, '只量到兩種操作');
    assert.match(run(good, ['--expect', 'visitor']).out, /還沒量到/);
    assert.equal(run(visitorAll, ['--expect', 'visitor']).code, 0);
    assert.equal(run(visitorAll, ['--expect', 'admin']).code, 2, '拿訪客端的紀錄去核對管理端的操作');
    assert.equal(run(visitorAll, ['--expect', 'visitor', '--limit', '4']).code, 1);
    for (const args of [['--limit', 'abc'], ['--limit'], ['--limit', '0'], ['--limit', '-3'], ['--limit', ''], ['--bogus'], ['--expect'], ['--expect', 'everything'], ['--expect', '__proto__']]) {
      const bad = run([tailEvent('GET', `${SITE}/`, 50)], args);
      assert.equal(bad.code, 64, args.join(' '));
      assert.match(bad.err, /用法/);
      assert.ok(!bad.out.includes('✔'), '參數不對時不會印出「通過」');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('產生的檔案是最新的（訪客端的 room.css、管理端包在程式裡的樣式與腳本）', () => {
  const out = execFileSync('python3', [path.join(ROOT, 'scripts', 'build_static.py'), '--check'], { encoding: 'utf-8' });
  assert.match(out, /up to date/);
});
