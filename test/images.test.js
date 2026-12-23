// 公開的圖片不帶中繼資料：node --test
// photos/ 與 icons/ 裡每一個圖片檔（JPEG、WebP、PNG）都只能有顯示影像需要的資料：
// 沒有 Content Credentials（C2PA）、Exif／GPS、XMP、ICC、IPTC、註解、內嵌縮圖，檔尾也沒有多出來的資料。
//
// 這是發布前的固定檢查。從 Claude 拿到的圖片都會帶一段 C2PA（JPEG 是 APP11 區段、PNG 是 caBX 區塊、WebP 是 C2PA 區塊），
// 手機與相機拍的照片會帶 Exif；忘了去掉就放進來的話，這裡會擋下來。
// 怎麼去掉：視訊回憶頁的照片用 scripts/import_call_stills.py（只拿掉 C2PA，不重新壓縮）；
// 首頁相簿的照片用 scripts/import_photos.py（裁成 4:5 並重新儲存，中繼資料不會留下）。
// 這裡只看檔案的結構，不解碼影像。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { inspectMp4 } = require('../scripts/mp4-check.js');

const ROOT = path.join(__dirname, '..');
const DIRS = ['photos', 'icons'];

/** 資料夾底下所有的檔案（相對於 repo 根目錄的路徑） */
function walk(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(rel) : [rel.split(path.sep).join('/')];
  }).sort();
}

// JPEG：顯示影像需要的區段（和 scripts/import_call_stills.py 的清單相同）
const JPEG_KEEP = { 0xdb: 'DQT', 0xc4: 'DHT', 0xdd: 'DRI', 0xc0: 'SOF0', 0xc1: 'SOF1', 0xc2: 'SOF2' };

/** 這個 JPEG 裡不該有的東西（空陣列＝乾淨） */
function jpegProblems(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) { return ['不是 JPEG']; }
  const problems = [];
  if (buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) { problems.push('檔尾在影像結束之後還有多出來的資料（或檔案不完整）'); }
  let pos = 2;
  let jfif = 0;
  for (;;) {
    if (pos + 4 > buf.length || buf[pos] !== 0xff) { problems.push(`結構讀不懂（位置 ${pos}）`); break; }
    const marker = buf[pos + 1];
    if (marker === 0xda) { break; }   // 掃描資料開始：後面是壓縮過的影像
    const length = buf.readUInt16BE(pos + 2);
    const end = pos + 2 + length;
    if (length < 2 || end > buf.length) { problems.push(`區段長度不對（位置 ${pos}）`); break; }
    const head = buf.toString('latin1', pos + 4, Math.min(end, pos + 36));
    if (marker === 0xe0 && head.startsWith('JFIF\0')) {
      jfif += 1;
      if (length !== 16) { problems.push('JFIF 檔頭裡有內嵌縮圖'); }
      if (jfif > 1) { problems.push('有第二個 JFIF 檔頭'); }
    } else if (marker === 0xeb) {
      problems.push('Content Credentials（C2PA，APP11 區段）');
    } else if (marker === 0xfe) {
      problems.push('註解（COM）');
    } else if (marker >= 0xe0 && marker <= 0xef) {
      const label = head.split('\0')[0];
      const known = { Exif: 'Exif（可能有拍攝地點、裝置、時間）', ICC_PROFILE: 'ICC 色彩描述檔', 'Photoshop 3.0': 'IPTC', MPF: 'MPF', Adobe: 'Adobe 色彩標記', JFXX: 'JFXX（內嵌縮圖）' };
      problems.push(label.startsWith('http://ns.adobe.com/') ? 'XMP' : (known[label] || `APP${marker - 0xe0}（${label.slice(0, 16) || '不明'}）`));
    } else if (!JPEG_KEEP[marker]) {
      problems.push(`不認得的標記 0x${marker.toString(16)}`);
    }
    pos = end;
  }
  return problems;
}

/** 這個 WebP 裡不該有的東西 */
function webpProblems(buf) {
  if (buf.length < 16 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') { return ['不是 WebP']; }
  const problems = [];
  if (buf.readUInt32LE(4) + 8 !== buf.length) { problems.push('檔案長度和檔頭寫的不同（檔尾可能有多出來的資料）'); }
  const names = { EXIF: 'Exif', 'XMP ': 'XMP', ICCP: 'ICC 色彩描述檔', C2PA: 'Content Credentials（C2PA）' };
  const allowed = ['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF'];
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const tag = buf.toString('latin1', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (!allowed.includes(tag)) { problems.push(names[tag] || `不認得的區塊「${tag}」`); }
    pos += 8 + size + (size & 1);
  }
  return problems;
}

/** 這個 PNG 裡不該有的東西 */
function pngProblems(buf) {
  if (buf.length < 8 || buf.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n') { return ['不是 PNG']; }
  const problems = [];
  const names = { caBX: 'Content Credentials（C2PA）', eXIf: 'Exif', iCCP: 'ICC 色彩描述檔', tEXt: '文字（tEXt）', iTXt: '文字（iTXt，XMP 也放在這裡）', zTXt: '文字（zTXt）', tIME: '修改時間（tIME）' };
  const allowed = ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'sRGB', 'gAMA', 'cHRM', 'pHYs', 'bKGD', 'sBIT'];
  let pos = 8;
  let ended = false;
  while (pos + 12 <= buf.length) {
    const size = buf.readUInt32BE(pos);
    const tag = buf.toString('latin1', pos + 4, pos + 8);
    if (!allowed.includes(tag)) { problems.push(names[tag] || `不認得的區塊「${tag}」`); }
    pos += 12 + size;
    if (tag === 'IEND') { ended = true; break; }
  }
  if (!ended || pos !== buf.length) { problems.push('檔尾在影像結束之後還有多出來的資料（或檔案不完整）'); }
  return problems;
}

const CHECKS = { '.jpg': jpegProblems, '.jpeg': jpegProblems, '.webp': webpProblems, '.png': pngProblems };

test('公開的圖片都不帶 C2PA 或其他中繼資料（photos/、icons/ 裡每一個 JPEG、WebP、PNG）', () => {
  const files = DIRS.flatMap(walk);
  const images = files.filter((f) => CHECKS[path.extname(f).toLowerCase()]);
  assert.ok(images.length >= 200, '圖片數量異常：' + images.length);
  const dirty = [];
  for (const file of images) {
    const problems = CHECKS[path.extname(file).toLowerCase()](fs.readFileSync(path.join(ROOT, file)));
    if (problems.length) { dirty.push(`${file}：${[...new Set(problems)].join('、')}`); }
  }
  assert.deepEqual(dirty, [], '這些圖片帶有不該公開的資料。視訊回憶頁的照片請用 scripts/import_call_stills.py 匯入（會去掉 C2PA）；其他照片用 scripts/import_photos.py');
  // 短片（.mp4）：同樣只能有播放影像需要的資料——沒有音軌、沒有地點／裝置／日期等中繼資料（scripts/mp4-check.js；細部的規則在 test/clips.test.js）
  const clips = files.filter((f) => path.extname(f).toLowerCase() === '.mp4');
  for (const file of clips) {
    assert.deepEqual(inspectMp4(fs.readFileSync(path.join(ROOT, file))).problems, [], `${file} 帶有不該公開的資料`);
    assert.match(file, /^photos\/calls\//, '短片只放在 photos/calls/');
  }
  // 這兩個資料夾裡除了圖片與短片，只有兩份對照用的 JSON；出現別種檔案時要先決定怎麼檢查它
  const others = files.filter((f) => !CHECKS[path.extname(f).toLowerCase()] && !clips.includes(f));
  assert.deepEqual(others, ['photos/call-photos.json', 'photos/photos.json']);
});

test('這項檢查本身有效：塞進 C2PA、Exif、註解、檔尾資料的檔案都會被認出來', () => {
  const clean = fs.readFileSync(path.join(ROOT, 'photos', 'calls', 'ayaka_1217_01.jpg'));
  assert.deepEqual(jpegProblems(clean), []);
  const segment = (marker, body) => {
    const head = Buffer.from([0xff, marker, 0, 0]);
    head.writeUInt16BE(body.length + 2, 2);
    return Buffer.concat([head, body]);
  };
  const insert = (extra) => Buffer.concat([clean.subarray(0, 20), extra, clean.subarray(20)]);   // 接在 JFIF 檔頭（前 20 個位元組）後面
  // JUMBF 的寫法：'JP'、盒子編號、封包序號，接著是盒子本身（jumb → jumd，種類 c2pa）
  const jumbf = Buffer.concat([Buffer.from('JP'), Buffer.from([0, 1, 0, 0, 0, 1]), Buffer.from([0, 0, 0, 40]), Buffer.from('jumb'), Buffer.from([0, 0, 0, 25]), Buffer.from('jumd'), Buffer.from('c2pa'), Buffer.alloc(20)]);
  assert.deepEqual(jpegProblems(insert(segment(0xeb, jumbf))), ['Content Credentials（C2PA，APP11 區段）']);
  assert.deepEqual(jpegProblems(insert(segment(0xe1, Buffer.from('Exif\0\0MM')))), ['Exif（可能有拍攝地點、裝置、時間）']);
  assert.deepEqual(jpegProblems(insert(segment(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x/>')))), ['XMP']);
  assert.deepEqual(jpegProblems(insert(segment(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01')))), ['ICC 色彩描述檔']);
  assert.deepEqual(jpegProblems(insert(segment(0xfe, Buffer.from('made by')))), ['註解（COM）']);
  assert.deepEqual(jpegProblems(Buffer.concat([clean, Buffer.from('extra')])), ['檔尾在影像結束之後還有多出來的資料（或檔案不完整）']);

  const webp = fs.readFileSync(path.join(ROOT, 'photos', 'calls', 'ayaka_1217_01-480.webp'));
  assert.deepEqual(webpProblems(webp), []);
  const chunk = (tag, body) => { const head = Buffer.alloc(8); head.write(tag, 0, 'latin1'); head.writeUInt32LE(body.length, 4); return Buffer.concat([head, body, Buffer.alloc(body.length & 1)]); };
  const addChunk = (tag) => { const out = Buffer.concat([webp, chunk(tag, Buffer.from('1234'))]); out.writeUInt32LE(out.length - 8, 4); return out; };
  assert.deepEqual(webpProblems(addChunk('C2PA')), ['Content Credentials（C2PA）']);
  assert.deepEqual(webpProblems(addChunk('EXIF')), ['Exif']);
  assert.deepEqual(webpProblems(Buffer.concat([webp, Buffer.from('xx')])), ['檔案長度和檔頭寫的不同（檔尾可能有多出來的資料）']);

  const png = fs.readFileSync(path.join(ROOT, 'icons', 'icon-192.png'));
  assert.deepEqual(pngProblems(png), []);
  const pngChunk = (tag) => { const out = Buffer.alloc(12 + 4); out.writeUInt32BE(4, 0); out.write(tag, 4, 'latin1'); return out; };   // 內容 4 個位元組＋CRC（這裡不驗 CRC）
  const beforeEnd = (tag) => Buffer.concat([png.subarray(0, png.length - 12), pngChunk(tag), png.subarray(png.length - 12)]);
  assert.deepEqual(pngProblems(beforeEnd('caBX')), ['Content Credentials（C2PA）']);
  assert.deepEqual(pngProblems(beforeEnd('eXIf')), ['Exif']);
  assert.deepEqual(pngProblems(Buffer.concat([png, Buffer.from('tail')])), ['檔尾在影像結束之後還有多出來的資料（或檔案不完整）']);
});

test('匯入腳本與這項檢查用同一份「留下來的區段」清單；匯入時只拿掉 C2PA、不重新壓縮，並實際比對畫面', () => {
  const py = fs.readFileSync(path.join(ROOT, 'scripts', 'import_call_stills.py'), 'utf8');
  const keep = py.match(/^KEEP = \{([^}]*)\}/m);
  assert.ok(keep, '找不到 KEEP');
  const markers = [...keep[1].matchAll(/0x([0-9A-Fa-f]{2}):/g)].map((m) => parseInt(m[1], 16)).sort((a, b) => a - b);
  assert.deepEqual(markers, Object.keys(JPEG_KEEP).map(Number).sort((a, b) => a - b));
  const code = py.replace(/"""[\s\S]*?"""/, '');
  assert.doesNotMatch(code, /\.save\(|\.resize\(|\.crop\(|\.convert\(|ImageOps|ImageEnhance|ImageFilter/, 'import_call_stills.py 不重新儲存、不縮放、不裁切、不調整影像');
  assert.match(code, /if not same_pixels\(data, clean\):/, '寫檔之前要比對去掉 C2PA 前後的畫面');
  assert.match(code, /ia\.tobytes\(\) == ib\.tobytes\(\)/);
  assert.match(code, /raise Unsupported\("帶有其他中繼資料：/, '遇到 C2PA 以外的中繼資料要停下來，不自己決定');
});
