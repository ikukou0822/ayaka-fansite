// data.js 的資料檢查：node --test
// 確認每段文字都有日文與中文、照片（活動照片與視訊回憶）檔案存在且尺寸正確、日期格式正確、{佔位符} 沒有漏掉。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
global.window = {};
require(path.join(ROOT, 'data.js'));
const DATA = global.window.SITE_DATA;

/** 走訪整個資料物件，收集所有 { ja, zh } 文字物件 */
function collectPairs(value, p, out) {
  if (!value || typeof value !== 'object') { return out; }
  if (Object.prototype.hasOwnProperty.call(value, 'ja') || Object.prototype.hasOwnProperty.call(value, 'zh')) {
    out.push({ path: p, value });
    return out;
  }
  for (const [k, v] of Object.entries(value)) {
    collectPairs(v, p ? `${p}.${k}` : k, out);
  }
  return out;
}

const EMPTY_ALLOWED = [/^hero\.sloganNote$/, /^timeline\.\d+\.note$/, /^ui\.messageFrom$/];

test('每段文字都同時有日文（ja）與中文（zh）', () => {
  const pairs = collectPairs(DATA, '', []);
  assert.ok(pairs.length > 40, '文字數量異常：' + pairs.length);
  const missing = pairs.filter(({ value }) => typeof value.ja !== 'string' || typeof value.zh !== 'string');
  assert.deepEqual(missing.map((m) => m.path), []);
});

test('除了允許留白的欄位，文字不可以是空字串', () => {
  const pairs = collectPairs(DATA, '', []);
  const empty = pairs
    .filter(({ path: p }) => !EMPTY_ALLOWED.some((re) => re.test(p)))
    .filter(({ value }) => !value.ja.trim() || !value.zh.trim());
  assert.deepEqual(empty.map((m) => m.path), []);
});

test('介面文字的 {佔位符} 都在', () => {
  const need = {
    birthdayUntil: ['{age}'], birthdayTodayLead: ['{age}'],
    lightboxCounter: ['{current}', '{total}'], lightboxAnnounce: ['{current}', '{total}', '{caption}'],
    footerUpdated: ['{date}'], photoCaptionDate: ['{date}'],
  };
  for (const [key, tokens] of Object.entries(need)) {
    for (const lang of ['ja', 'zh']) {
      for (const token of tokens) {
        assert.ok(DATA.ui[key][lang].includes(token), `ui.${key}.${lang} 缺少 ${token}`);
      }
    }
  }
});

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

/** 所有相簿照片：主視覺、活動照片、視訊回憶（每張都附上所屬組別的共用日期） */
function allPhotos() {
  const call = DATA.callPhotos || { items: [] };
  return [
    { photo: DATA.hero.photo, group: 'hero' },
    ...DATA.photos.map((photo) => ({ photo, group: 'photos' })),
    ...call.items.map((photo) => ({ photo: { date: call.date, ...photo }, group: 'callPhotos' })),
  ];
}

test('相簿與主視覺的照片檔案都存在，且有 alt 與尺寸（尺寸和 JPEG 實際尺寸一致）', () => {
  for (const { photo, group } of allPhotos()) {
    const file = path.join(ROOT, photo.src);
    assert.ok(fs.existsSync(file), `找不到 ${photo.src}`);
    assert.ok(photo.alt_ja && photo.alt_zh, `${photo.src} 缺少 alt_ja / alt_zh`);
    assert.equal(typeof photo.width, 'number');
    assert.equal(typeof photo.height, 'number');
    assert.deepEqual(jpegSize(file), { width: photo.width, height: photo.height }, `${photo.src} 的尺寸和檔案不符`);
    assert.ok(Math.abs(photo.width / photo.height - 0.8) < 0.002, `${photo.src} 不是 4:5 直式`);
    if (group === 'callPhotos') {
      assert.match(photo.date || '', /^\d{4}-\d{2}(-\d{2})?$/, `視訊回憶的日期要是 YYYY-MM 或 YYYY-MM-DD（${photo.src}）`);
    } else {
      assert.match(photo.date || '', /^\d{4}-\d{2}-\d{2}$/);
    }
  }
  assert.equal(DATA.photos.length, 9);
  assert.equal(DATA.callPhotos.items.length, 9, '視訊回憶照片應有 9 張');
  assert.ok(DATA.callPhotos.items.every((p) => /^photos\/call-\d{2}\.jpg$/.test(p.src)), '視訊回憶檔名應為 photos/call-NN.jpg');
});

test('photos/call-photos.json 與 data.js 的 callPhotos 一致（形狀相同：{ date, items }）', () => {
  const json = JSON.parse(fs.readFileSync(path.join(ROOT, 'photos', 'call-photos.json'), 'utf8'));
  assert.deepEqual(json, DATA.callPhotos, 'call-photos.json 和 data.js 的 callPhotos 不同（兩邊都要改）');
});

test('相簿第二組的介面文字都在', () => {
  for (const key of ['galleryCallTitle', 'galleryCallLead', 'callPhotoCaptionDate']) {
    assert.ok(DATA.ui[key] && DATA.ui[key].ja && DATA.ui[key].zh, `ui.${key} 缺少日文或中文`);
  }
  for (const lang of ['ja', 'zh']) {
    assert.ok(DATA.ui.callPhotoCaptionDate[lang].includes('{date}'), `ui.callPhotoCaptionDate.${lang} 缺少 {date}`);
    assert.ok(/ビデオ通話|視訊/.test(DATA.footer.photoNotice[lang]), `footer.photoNotice.${lang} 應提到視訊截圖`);
    assert.ok(DATA.about.paragraphs.some((p) => /ビデオ通話|視訊/.test(p[lang])), `about 應提到視訊截圖（${lang}）`);
    assert.ok(/ビデオ通話|視訊/.test(DATA.site.description[lang]), `site.description.${lang} 應提到視訊回憶（分享預覽與搜尋摘要）`);
  }
});

test('index.html 的 meta description 和 data.js 的日文 site.description 一致', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const m = html.match(/<meta name="description" content="([^"]*)">/);
  assert.ok(m, 'index.html 找不到 meta description');
  assert.equal(m[1], DATA.site.description.ja);
});

test('site.webp 為 true 時，每張照片的 WebP 版本都存在（scripts/make_images.py）', { skip: !DATA.site.webp }, () => {
  const photos = allPhotos().map((x) => x.photo);
  for (const photo of photos) {
    const stem = photo.src.replace(/\.jpe?g$/i, '');
    for (const suffix of ['-480.webp', '-800.webp', '-1024.webp', '-full.webp']) {
      assert.ok(fs.existsSync(path.join(ROOT, stem + suffix)), `找不到 ${stem}${suffix}`);
    }
  }
});

test('年表日期格式為 YYYY、YYYY-MM、YYYY-MM-DD 或 null', () => {
  for (const item of DATA.timeline) {
    if (item.placeholder) { continue; }
    assert.ok(item.date === null || /^\d{4}(-\d{2}){0,2}$/.test(item.date), `日期格式錯誤：${item.date}`);
    assert.ok(item.title && item.title.ja && item.title.zh, '年表項目缺少標題');
  }
});

test('基本設定合理', () => {
  assert.ok(['ja', 'zh'].includes(DATA.site.defaultLang));
  assert.match(DATA.site.lastUpdated, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(Object.keys(DATA.site.birthday).sort(), ['day', 'month', 'year']);
  // 留言可以是空的：範例文字拿掉之後，留言區只放「給彩花的信」的入口小卡（之後要放自己的短句，最多 5 則）
  assert.ok(Array.isArray(DATA.messages) && DATA.messages.length <= 5, '應援留言最多 5 則（可以是空的）');
  for (const msg of DATA.messages) {
    assert.ok(msg && typeof msg.ja === 'string' && msg.ja.trim() && typeof msg.zh === 'string' && msg.zh.trim(), '每則留言都要有日文與中文');
  }
  assert.ok(DATA.profile.some((row) => row.showAge), '生日欄位要有 showAge');
});

/* ---------- 出處、個人資料、作品、訪談、年表（2026-11-14 內容補充） ---------- */

const DATE_RE = /^\d{4}(-\d{2}){0,2}$/;

/** 每一筆公開資料用到的出處代號：[{ where, id }] */
function sourceRefs() {
  const refs = [];
  const add = (where, ids) => (ids || []).forEach((id) => refs.push({ where, id }));
  DATA.profile.forEach((row) => add(`profile「${row.label.ja}」`, row.sources));
  add('hobbies', DATA.hobbies.sources);
  DATA.timeline.forEach((item) => add(`timeline ${item.date}`, item.sources));
  DATA.works.forEach((work) => { add(`works.${work.id}`, work.sources); add(`works.${work.id}.official`, [work.official]); });
  (DATA.magazines || []).forEach((mag) => { add(`magazines.${mag.id}.official`, [mag.official]); add(`magazines.${mag.id}`, mag.sources); });
  DATA.interviews.forEach((item) => add(`interviews「${item.title.ja}」`, item.sources));
  DATA.links.forEach((link) => add(`links ${link.url}`, link.sources));
  return refs;
}

test('出處清單：每一筆都有名稱、https 網址、刊登日期（或 null）與查證日期', () => {
  const entries = Object.entries(DATA.sources);
  assert.ok(entries.length >= 20, '出處數量異常：' + entries.length);
  for (const [id, src] of entries) {
    assert.match(id, /^[a-z0-9-]+$/, `出處代號只能用小寫英數與連字號：${id}`);
    const name = typeof src.name === 'string' ? { ja: src.name, zh: src.name } : src.name;
    assert.ok(name && name.ja && name.zh, `${id} 缺少名稱`);
    assert.match(src.url, /^https:\/\/[^\s]+$/, `${id} 的網址要是 https://`);
    assert.ok(src.published === null || DATE_RE.test(src.published), `${id} 的 published 要是 YYYY、YYYY-MM、YYYY-MM-DD 或 null`);
    assert.match(src.checked, /^\d{4}-\d{2}-\d{2}$/, `${id} 的 checked 要是 YYYY-MM-DD`);
    if (src.published && src.published.length === 10) { assert.ok(src.published <= src.checked, `${id} 的刊登日期晚於查證日期`); }
  }
});

test('每個出處代號都找得到，清單裡也沒有用不到的出處', () => {
  const refs = sourceRefs();
  assert.deepEqual(refs.filter((r) => !DATA.sources[r.id]).map((r) => `${r.where} → ${r.id}`), []);
  const used = new Set(refs.map((r) => r.id));
  assert.deepEqual(Object.keys(DATA.sources).filter((id) => !used.has(id)), []);
});

test('個人資料：有內容的每一列都有出處；還沒確認的欄位保持 null（不顯示），沒有暱稱欄', () => {
  for (const row of DATA.profile) {
    assert.ok(row.label && row.label.ja && row.label.zh, '個人資料缺少欄位名稱');
    if (row.value === null) { continue; }
    assert.ok(row.value.ja && row.value.zh, `「${row.label.ja}」缺少內容`);
    assert.ok(Array.isArray(row.sources) && row.sources.length, `「${row.label.ja}」沒有出處`);
  }
  const byLabel = (ja) => DATA.profile.find((row) => row.label.ja === ja);
  assert.equal(byLabel('身長').value, null, '身高還沒有可靠來源，要保持 null');
  assert.equal(byLabel('ニックネーム'), undefined, '暱稱欄已改成「自己紹介フレーズ」');
  assert.equal(byLabel('血液型').value.ja, 'A型');
  assert.equal(byLabel('出身地').value.ja, '東京都');
  assert.equal(byLabel('自己紹介フレーズ').value.ja, 'NiziUのふわふわビューティー');
  assert.match(byLabel('デビュー').value.ja, /2020年12月2日/);
  assert.match(byLabel('デビュー').value.zh, /2020 年 12 月 2 日/);
  assert.match(byLabel('NIZOOキャラクター').value.ja, /ANO（アノ）.*ナマケモノ/);
});

test('興趣：每一項都有名稱與說明，整塊有出處，說明裡標明年月、不用「最近」', () => {
  assert.ok(DATA.hobbies.items.length >= 1 && DATA.hobbies.sources.length >= 1);
  for (const item of DATA.hobbies.items) {
    assert.ok(item.label.ja && item.label.zh && item.text.ja && item.text.zh);
    assert.doesNotMatch(item.text.ja + item.text.zh, /最近/, '興趣的說明不要用「最近」（要交代年月）');
  }
  assert.match(DATA.ui.hobbiesLead.ja, /\d{4}年\d{1,2}月/);
  assert.match(DATA.ui.hobbiesLead.zh, /\d{4} 年 \d{1,2} 月/);
});

test('作品：代號不重複、有官方作品頁與出處；作詞寫「參與／共同」，不寫作曲', () => {
  const ids = DATA.works.map((work) => work.id);
  assert.equal(new Set(ids).size, ids.length, '作品代號重複');
  for (const work of DATA.works) {
    assert.match(work.id, /^[a-z0-9-]+$/);
    assert.ok(work.title && work.members.ja && work.members.zh && work.release.ja && work.release.zh && work.text.ja && work.text.zh, `${work.id} 資料不完整`);
    assert.ok(DATA.sources[work.official], `${work.id} 缺少官方作品頁`);
    assert.ok(work.sources.length >= 1, `${work.id} 缺少訪談出處`);
    assert.match(work.text.ja, /作詞に参加/, `${work.id}：日文請寫「作詞に参加」`);
    assert.match(work.text.zh, /參與演唱與作詞|共同作詞/, `${work.id}：中文請寫「參與作詞／共同作詞」`);
    assert.doesNotMatch(work.text.ja + work.text.zh, /作曲/, `${work.id}：不要寫成作曲`);
  }
  // 中文的成員名：真子、彩花、梨久、未光
  assert.doesNotMatch(JSON.stringify(DATA.works.map((w) => [w.members.zh, w.text.zh])), /MIIHI|MAKO|RIKU/, '中文請用「真子、梨久、未光」');
});

test('訪談摘錄：每一則都有標題、摘要與出處（有刊登日期）', () => {
  assert.ok(DATA.interviews.length >= 1);
  for (const item of DATA.interviews) {
    assert.ok(item.title.ja && item.title.zh && item.text.ja && item.text.zh);
    assert.ok(item.sources.length >= 1 && item.sources.every((id) => DATA.sources[id] && DATA.sources[id].published), `「${item.title.ja}」的出處要有刊登日期`);
  }
});

test('年表：日期由早到晚、同一天不重複；每一筆都有出處（網站主人自己的經歷標 own）', () => {
  const items = DATA.timeline.filter((item) => !item.placeholder);
  const dates = items.map((item) => item.date);
  assert.deepEqual(dates, [...dates].sort(), '年表沒有照日期排列');
  assert.equal(new Set(dates).size, dates.length, '年表有重複的日期');
  assert.ok(items.length >= 18, '年表筆數變少了：' + items.length);
  for (const item of items) {
    if (item.own) { assert.equal(item.sources, undefined, `${item.date}：自己的經歷不用寫出處`); continue; }
    assert.ok(Array.isArray(item.sources) && item.sources.length, `${item.date} 沒有出處`);
    if (item.link) { assert.ok(DATA.works.some((work) => work.id === item.link), `${item.date} 的 link 找不到作品：${item.link}`); }
  }
  for (const date of ['2020-06-26', '2020-06-30', '2020-12-02', '2023-10-30']) { assert.ok(dates.includes(date), `年表缺少 ${date}`); }
  // 寫到「作詞」的項目：官方作品頁只說明收錄在哪一張專輯，談到作詞的那一篇訪談或節目也要列為出處（和作品區用同一個出處）
  for (const item of items.filter((entry) => entry.link)) {
    const work = DATA.works.find((entry) => entry.id === item.link);
    assert.match(item.note.ja, /作詞/, `${item.date} 連到作品，文字要提到作詞`);
    for (const id of work.sources) { assert.ok(item.sources.includes(id), `${item.date}（${work.title}）的出處要包含 ${id}`); }
    assert.ok(item.sources.includes(work.official), `${item.date}（${work.title}）的出處要包含官方作品頁`);
  }
  const lyricSources = Object.fromEntries(items.filter((entry) => entry.link).map((entry) => [entry.link, entry.sources]));
  assert.ok(lyricSources['love-yourself'].includes('thefirsttimes-2023-08-01'));
  assert.ok(lyricSources['fairy-magic'].includes('tfm-2025-12-11'));
});

/* ---------- 雜誌介紹（2026-12-08）：magazines、年表的雜誌條目 ---------- */

const MAGAZINE_GROUPS = ['solo', 'members', 'group'];
/** 'YYYY-MM-DD' 是不是真的存在的日期（2023-02-30 之類的不算） */
function isRealDate(str) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) { return false; }
  const [y, m, d] = str.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

test('雜誌：共 17 筆，代號不重複，分類只有三種而且三種都有', () => {
  assert.ok(Array.isArray(DATA.magazines));
  assert.equal(DATA.magazines.length, 17, '雜誌筆數變了：新增前請先照 README 的查證規則確認，並一起改這個數字');
  const ids = DATA.magazines.map((mag) => mag.id);
  assert.equal(new Set(ids).size, ids.length, '雜誌代號重複');
  for (const mag of DATA.magazines) {
    assert.match(mag.id, /^[a-z0-9-]+$/, `雜誌代號只能用小寫英數與連字號：${mag.id}`);
    assert.ok(MAGAZINE_GROUPS.includes(mag.group), `${mag.id} 的分類只能是 solo、members、group：${mag.group}`);
  }
  const count = (group) => DATA.magazines.filter((mag) => mag.group === group).length;
  assert.deepEqual(MAGAZINE_GROUPS.map(count), [2, 1, 14]);
  assert.ok(!DATA.works.some((work) => ids.includes(work.id)), '雜誌代號不要和作品代號相同');
});

test('雜誌：每一筆的必要欄位齊全，日文與中文都不是空字串', () => {
  const text = (v) => typeof v === 'string' && v.trim().length > 0;
  for (const mag of DATA.magazines) {
    assert.ok(text(mag.name), `${mag.id} 缺少雜誌名`);
    for (const key of ['issue', 'form', 'text']) {
      assert.ok(mag[key] && text(mag[key].ja) && text(mag[key].zh), `${mag.id} 的 ${key} 缺少日文或中文`);
    }
    // dateOnly：沒有「發售」的刊物（免費雜誌），只顯示日期。只能是 true（不需要時整個欄位不寫）
    if (mag.dateOnly !== undefined) { assert.equal(mag.dateOnly, true, `${mag.id} 的 dateOnly 只能是 true`); }
    if (mag.nameLang !== undefined) { assert.equal(mag.nameLang, 'ja'); }
    // 介紹文：日文用です・ます體結尾；不替本人編造發言
    assert.match(mag.text.ja, /(です|ます|ました|でした)。$/, `${mag.id}：日文介紹請用です・ます體`);
    assert.doesNotMatch(mag.text.ja + mag.text.zh, /AYAKAは.*と(話|語)|彩花說|AYAKA 說|她說/, `${mag.id}：介紹文只寫查證過的事實，不寫本人的發言`);
    const known = ['id', 'group', 'date', 'dateOnly', 'name', 'nameLang', 'issue', 'form', 'text', 'official', 'sources'];
    assert.deepEqual(Object.keys(mag).filter((key) => !known.includes(key)), [], `${mag.id} 有不認得的欄位（圖片等不放）`);
  }
  for (const key of ['magazinesTitle', 'magazinesLead', 'magazineGroupSolo', 'magazineGroupMembers', 'magazineGroupGroup', 'magazineReleased', 'magazinesGroupSummary', 'magazinesGroupNote', 'timelineMagazineLink']) {
    assert.ok(DATA.ui[key] && text(DATA.ui[key].ja) && text(DATA.ui[key].zh), `ui.${key} 缺少日文或中文`);
  }
  for (const lang of ['ja', 'zh']) {
    assert.ok(DATA.ui.magazineReleased[lang].includes('{date}'), `ui.magazineReleased.${lang} 缺少 {date}`);
    assert.ok(DATA.ui.magazinesGroupSummary[lang].includes('{count}'), `ui.magazinesGroupSummary.${lang} 缺少 {count}`);
    assert.match(DATA.ui.worksTitle[lang], /雑誌|雜誌/, `ui.worksTitle.${lang} 要讓人知道這一區有雜誌`);
    assert.match(DATA.ui.worksLead[lang], /雑誌|雜誌/, `ui.worksLead.${lang} 要讓人知道這一區有雜誌`);
  }
});

test('雜誌：內容規則——介紹文不含網址或圖片、不寫成本人發言、每句日文以「。」結尾；NAILEX 與 anan 不寫「初」；ch FILES 只顯示日期、期別照出版社目錄', () => {
  for (const mag of DATA.magazines) {
    const all = [mag.text.ja, mag.text.zh, mag.form.ja, mag.form.zh, mag.issue.ja, mag.issue.zh].join('\n');
    assert.doesNotMatch(all, /https?:\/\/|www\.|\.(jpe?g|png|webp|gif|svg|avif)\b/i, `${mag.id}：介紹文裡不放網址或圖片`);
    assert.doesNotMatch(all, /彩花說|彩花表示|AYAKA說|AYAKA 說|AYAKA 表示|她說|她表示|と話して|と語って|と話しま|と語りま|そうです。|とのことです/, `${mag.id}：不要寫成本人的發言`);
    assert.ok(mag.text.ja.endsWith('。'), `${mag.id}：text.ja 要以「。」結尾`);
    assert.ok(mag.text.zh.endsWith('。'), `${mag.id}：text.zh 要以「。」結尾`);
  }
  const nailex = DATA.magazines.find((mag) => mag.id === 'nailex-2026-06-se');
  assert.doesNotMatch(nailex.text.ja + nailex.text.zh + nailex.form.ja + nailex.form.zh, /初|第一次|首次/, 'NAILEX：官方頁面沒有寫「初」');
  // anan：Sony Music 的公告寫「初登場」，但同一份清單另有 2020 年 7 月的 anan（Nizi Project 的特輯），
  // 出版社的該期頁面也沒有寫「初」——來源支持的範圍有疑問，所以不寫（2026-12-09）
  const anan = DATA.magazines.find((mag) => mag.id === 'anan-2339-se');
  assert.doesNotMatch(anan.text.ja + anan.text.zh + anan.form.ja + anan.form.zh, /初|第一次|首次/, 'anan：不寫「初登場」');
  assert.equal(anan.official, 'anan-2339-cute', 'anan：主要來源是出版社的該期頁面');
  assert.deepEqual(anan.sources, ['anan-2339-cool', 'sony-media']);
  // ch FILES：期別照出版社的各期介紹頁（「2022年1月号（12月20日発行）」）。期別的 2022 和日期欄位的 2021-12-20 是兩回事
  const chfiles = DATA.magazines.find((mag) => mag.id === 'chfiles-2021-12');
  assert.equal(chfiles.issue.ja, '2022年1月号', 'ch FILES 的期別照出版社目錄');
  assert.equal(chfiles.issue.zh, '2022 年 1 月號');
  assert.equal(chfiles.date, '2021-12-20', 'ch FILES 的日期是發行日，不要改成期別的年月');
  assert.equal(chfiles.official, 'chfiles-lineup', 'ch FILES：主要來源是出版社的各期介紹頁');
  // AERA：出版社的該期頁面由網站主人提供（2026-12-09）；只連 Sony Music 媒體資訊頁的剩下 mini 一筆
  const aera = DATA.magazines.find((mag) => mag.id === 'aera-2020-12-07');
  assert.equal(aera.official, 'asahi-aera-2020-12-07', 'AERA：主要來源是出版社的該期頁面');
  assert.deepEqual(aera.sources, ['sony-media']);
  assert.equal(DATA.sources['asahi-aera-2020-12-07'].url, 'https://publications.asahi.com/product/22390.html');
  const sonyOnly = DATA.magazines.filter((mag) => mag.official === 'sony-media' && mag.sources.length === 0).map((mag) => mag.id);
  assert.deepEqual(sonyOnly, ['mini-2021-01'], '只連 Sony Music 媒體資訊頁的項目有變動時，README 與 TASKS 的紀錄要一起改');
  assert.equal(chfiles.dateOnly, true, 'ch FILES 是免費刊物，沒有「發售」：只顯示日期');
  assert.deepEqual(DATA.magazines.filter((mag) => mag.dateOnly).map((mag) => mag.id), ['chfiles-2021-12']);
  // 一覽上方的說明只講排序（有一筆不是發售日，不能說「日期是發售日」）
  for (const lang of ['ja', 'zh']) { assert.doesNotMatch(DATA.ui.magazinesGroupNote[lang], /発売|發售|配布|發放/, `ui.magazinesGroupNote.${lang}`); }
  assert.deepEqual(DATA.ui.magazinesGroupNote, { ja: '新しい順に並べています。', zh: '由新到舊排列。' });
  // app.js：dateOnly 的那一筆不加「発売」；舊的 dateLabel 作法已經拿掉
  const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.doesNotMatch(app + fs.readFileSync(path.join(ROOT, 'data.js'), 'utf8'), /dateLabel/, 'dateLabel 已改成 dateOnly');
  assert.match(app, /mag\.dateOnly \? null : template/);
});

test('雜誌：同一筆裡的連結看得到的文字彼此不同（NAILEX 的兩個連結分得出來）', () => {
  const visible = (id, lang) => { const src = DATA.sources[id]; const name = typeof src.name === 'string' ? src.name : src.name[lang]; return name + '|' + (src.published || ''); };
  for (const mag of DATA.magazines) {
    for (const lang of ['ja', 'zh']) {
      const texts = [mag.official, ...mag.sources].map((id) => visible(id, lang));
      // CUT 的三篇都是「CUT 編集部日記」，靠刊登日期分辨；其餘靠名稱
      assert.equal(new Set(texts).size, texts.length, `${mag.id}（${lang}）有兩個連結的文字完全相同`);
    }
  }
  assert.deepEqual(DATA.sources['nailex-contents-2026-06'].name, { ja: 'NAILEX（特集の紹介）', zh: 'NAILEX（特輯介紹）' });
  assert.equal(DATA.sources.nailex.name, 'NAILEX', '既有的 nailex 來源名稱不改');
});

test('雜誌：發售日是 YYYY-MM-DD 而且是真實存在的日期', () => {
  assert.equal(isRealDate('2023-02-30'), false);
  assert.equal(isRealDate('2024-02-29'), true);
  for (const mag of DATA.magazines) {
    assert.match(mag.date || '', /^\d{4}-\d{2}-\d{2}$/, `${mag.id} 的日期格式錯誤：${mag.date}`);
    assert.ok(isRealDate(mag.date), `${mag.id} 的日期不存在：${mag.date}`);
    assert.ok(mag.date >= '2020-06-30' && mag.date <= DATA.site.lastUpdated.replace(/^\d{4}/, (y) => String(Number(y) + 1)), `${mag.id} 的日期不合理：${mag.date}`);
  }
});

test('雜誌：official 與 sources 的代號都存在，來源網址都是 https，查證日期齊全', () => {
  for (const mag of DATA.magazines) {
    assert.equal(typeof mag.official, 'string', `${mag.id} 缺少 official`);
    assert.ok(Array.isArray(mag.sources), `${mag.id} 的 sources 要是陣列（可以是空的）`);
    const ids = [mag.official, ...mag.sources];
    assert.equal(new Set(ids).size, ids.length, `${mag.id} 的來源重複`);
    for (const id of ids) {
      const src = DATA.sources[id];
      assert.ok(src, `${mag.id} 的來源代號不存在：${id}`);
      assert.match(src.url, /^https:\/\/[^\s]+$/, `${id} 的網址要是 https://`);
      assert.match(src.checked, /^\d{4}-\d{2}-\d{2}$/, `${id} 缺少查證日期`);
    }
  }
});

test('年表：新增的兩筆雜誌條目存在，magazine 都連到存在的雜誌；既有的 NAILEX 文字沒有變', () => {
  const byDate = (date) => DATA.timeline.find((item) => item.date === date);
  const magIds = DATA.magazines.map((mag) => mag.id);
  const linked = DATA.timeline.filter((item) => item.magazine !== undefined);
  assert.deepEqual(linked.map((item) => [item.date, item.magazine]), [
    ['2021-12-08', 'nylon-2022-01-se'], ['2023-08-24', 'smart-2023-10'], ['2026-04-23', 'nailex-2026-06-se'],
  ]);
  for (const item of linked) {
    assert.ok(magIds.includes(item.magazine), `${item.date} 的 magazine 找不到雜誌：${item.magazine}`);
    const mag = DATA.magazines.find((entry) => entry.id === item.magazine);
    assert.equal(item.date, mag.date, `${item.date}：年表的日期要和雜誌的發售日相同`);
    assert.ok(item.sources.includes(mag.official), `${item.date} 的出處要包含那一筆雜誌的官方頁面`);
    assert.ok(item.title.ja && item.title.zh && item.note.ja && item.note.zh, `${item.date} 缺少標題或說明`);
  }
  assert.deepEqual(byDate('2021-12-08').title, { ja: 'AYAKA、雑誌「NYLON JAPAN」のソロ表紙に登場', zh: 'AYAKA 登上雜誌《NYLON JAPAN》個人封面' });
  assert.deepEqual(byDate('2023-08-24').title, { ja: '雑誌「smart」の表紙に5人で登場', zh: '五人登上雜誌《smart》封面' });
  // 既有的 NAILEX 那一筆：標題、說明、出處都和 2026-11-11 加入時相同，只多了 magazine
  const nailex = byDate('2026-04-23');
  assert.deepEqual(nailex.title, { ja: 'AYAKA、雑誌「NAILEX」の表紙に登場', zh: 'AYAKA 登上雜誌《NAILEX》封面' });
  assert.deepEqual(nailex.note, { ja: '2026年6月号 SPECIAL EDITION。AYAKAのソロ表紙。', zh: '2026 年 6 月號 SPECIAL EDITION，AYAKA 的個人封面。' });
  assert.deepEqual(nailex.sources, ['niziu-nailex', 'oricon-nailex', 'nailex']);
  assert.deepEqual(Object.keys(nailex).sort(), ['date', 'magazine', 'note', 'sources', 'title']);
});

test('雜誌：頁面與資料裡都沒有圖片；app.js 只用安全的方式建立畫面', () => {
  assert.doesNotMatch(JSON.stringify(DATA.magazines), /\.(jpe?g|png|webp|gif|svg|avif)\b/i, '雜誌資料不放任何圖片');
  const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.doesNotMatch(app, /\.innerHTML|insertAdjacentHTML|\.outerHTML|document\.write|\beval\(|new Function/, 'app.js 不可以用 innerHTML 等方式寫入畫面');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const works = html.slice(html.indexOf('<section id="works"'), html.indexOf('<section id="gallery"'));
  assert.match(works, /id="magazines"/, '雜誌小節放在 #works 裡');
  assert.doesNotMatch(works, /<img|<picture|<iframe|style=|\son[a-z]+=/, '#works 裡不放圖片、嵌入元件、行內樣式或行內事件');
});

test('官方連結：都是 https 網址，文字有日文與中文', () => {
  assert.ok(DATA.links.length >= 2);
  for (const link of DATA.links) {
    assert.match(link.url, /^https:\/\//);
    assert.ok(link.label.ja && link.label.zh);
  }
});

test('網站網址：data.js、canonical、Open Graph、Twitter Card 都是目前的網址，沒有舊帳號的網址', () => {
  const url = DATA.site.url;
  assert.equal(url, 'https://ikukou0822.github.io/ayaka-fansite/');
  const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const letter = fs.readFileSync(path.join(ROOT, 'letter.html'), 'utf8');
  const attr = (html, re) => { const m = html.match(re); assert.ok(m, '找不到 ' + re); return m[1]; };
  assert.equal(attr(index, /<link rel="canonical" href="([^"]*)">/), url);
  assert.equal(attr(index, /<meta property="og:url" content="([^"]*)">/), url);
  assert.equal(attr(index, /<meta property="og:image" content="([^"]*)">/), url + 'photos/og.jpg');
  assert.equal(attr(index, /<meta name="twitter:image" content="([^"]*)">/), url + 'photos/og.jpg');
  assert.equal(attr(letter, /<link rel="canonical" href="([^"]*)">/), url + 'letter.html');
  assert.equal(attr(letter, /<meta property="og:url" content="([^"]*)">/), url + 'letter.html');
  assert.equal(attr(letter, /<meta property="og:image" content="([^"]*)">/), url + 'photos/og.jpg');
  assert.ok(fs.existsSync(path.join(ROOT, 'photos', 'og.jpg')), '找不到分享預覽圖 photos/og.jpg');
  // 規則只看樣式，不列出任何名稱：這些檔案裡的 GitHub 網址（xxx.github.io、github.com/xxx）都必須是目前的帳號
  const owner = new URL(url).hostname.split('.')[0];
  for (const file of ['index.html', 'letter.html', '404.html', 'data.js', 'letter-data.js', 'app.js', 'letter.js', 'share.js', 'manifest.webmanifest']) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const others = [...text.matchAll(/([a-z0-9-]+)\.github\.io|github\.com\/([a-z0-9-]+)/gi)].map((m) => (m[1] || m[2]).toLowerCase()).filter((name) => name !== owner);
    assert.deepEqual(others, [], `${file} 有別的帳號的 GitHub 網址`);
  }
});

test('合言葉のページ的入口：網址還沒填時不顯示；填了一定是 https；首頁只放連結，不放任何私人內容', () => {
  const url = DATA.site.roomUrl;
  assert.ok(url === null || /^https:\/\/[a-z0-9.-]+\/?$/.test(url), 'site.roomUrl 只能是 null 或 https 網址（不含路徑與參數）');
  assert.equal(typeof DATA.ui.roomEntry.ja, 'string');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /<p class="room-entry" id="room-entry" hidden><a rel="nofollow" data-ui="roomEntry"><\/a><\/p>/, '入口預設隱藏，連結由 app.js 依 site.roomUrl 填上');
  const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.match(app, /parsed\.protocol === 'https:'/, 'app.js 只接受 https 網址');
  // 公開網站的檔案裡不可以有私密區的內容或金鑰：那些只存在部署平台（見 backend/README.md）
  for (const file of ['index.html', 'app.js', 'data.js', 'letter.html', 'letter-data.js', 'styles.css']) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const banned of ['PEPPER', 'SESSION_SECRET', 'visitor_password', 'cf-access-jwt']) {
      assert.ok(!text.includes(banned), `${file} 不應該出現 ${banned}`);
    }
  }
});

test('backend/（私密區的程式）裡沒有金鑰檔、資料庫檔或照片以外的圖片', () => {
  const dir = path.join(ROOT, 'backend');
  if (!fs.existsSync(dir)) { return; }
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((entry) => {
    if (['node_modules', '.wrangler', '.local'].includes(entry.name)) { return []; }
    const full = path.join(d, entry.name);
    return entry.isDirectory() ? walk(full) : [path.relative(dir, full)];
  });
  const files = walk(dir);
  const bad = files.filter((f) => /(^|\/)\.dev\.vars|(^|\/)\.env|\.sqlite|\.db$|\.pem$|\.key$/.test(f));
  assert.deepEqual(bad, []);
  const images = files.filter((f) => /\.(jpe?g|png|webp|heic)$/i.test(f));
  assert.ok(images.every((f) => f.startsWith('tests/fixtures/')), '圖片只能是 tests/fixtures/ 裡的合成範例圖：' + images.join(', '));
});
