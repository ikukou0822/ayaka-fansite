// 首頁「最新情報／最新消息」（data.js 的 news）的資料與靜態檢查：node --test
// 格式、出處、顯示幾則的設定值、區塊在首頁的位置。瀏覽器裡的結果（顯示 3 則、由新到舊、切換語言）由 scripts/qa.js 檢查。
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

function isRealDate(str) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(str))) { return false; }
  const [y, m, d] = str.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

test('news：是一個陣列，放在 timeline 前面；至少有一則', () => {
  assert.ok(Array.isArray(DATA.news));
  assert.ok(DATA.news.length >= 1);
  const keys = Object.keys(DATA);
  assert.equal(keys.indexOf('news') + 1, keys.indexOf('timeline'), 'news 緊接在 timeline 前面');
});

test('news：每一則都是 { date: YYYY-MM-DD, text: { ja, zh }, sources: [代號] }，沒有多餘的欄位', () => {
  DATA.news.forEach((item, i) => {
    assert.deepEqual(Object.keys(item).sort(), ['date', 'sources', 'text'], `news[${i}] 的欄位`);
    assert.ok(isRealDate(item.date), `news[${i}].date 不是正確的日期：${item.date}`);
    assert.deepEqual(Object.keys(item.text).sort(), ['ja', 'zh'], `news[${i}].text`);
    for (const lang of ['ja', 'zh']) {
      assert.equal(typeof item.text[lang], 'string');
      assert.ok(item.text[lang].trim().length >= 8, `news[${i}].text.${lang} 太短`);
      assert.equal(item.text[lang], item.text[lang].trim(), `news[${i}].text.${lang} 前後有空白`);
      assert.doesNotMatch(item.text[lang], /[<>]|https?:\/\//, `news[${i}].text.${lang}：只寫文字，連結放在 sources`);
    }
    assert.match(item.text.ja, /。$/, `news[${i}].text.ja 是一句話`);
    assert.match(item.text.zh, /。$/, `news[${i}].text.zh 是一句話`);
  });
});

test('news：每一則至少一個出處，而且代號都在 sources 裡（https 網址、有查證日期）', () => {
  DATA.news.forEach((item, i) => {
    assert.ok(Array.isArray(item.sources) && item.sources.length >= 1, `news[${i}] 沒有出處`);
    assert.equal(new Set(item.sources).size, item.sources.length, `news[${i}] 的出處重複`);
    for (const id of item.sources) {
      const src = DATA.sources[id];
      assert.ok(src, `news[${i}] 的出處 ${id} 不在 sources 裡`);
      assert.match(src.url, /^https:\/\//, id);
      assert.match(String(src.checked), /^\d{4}-\d{2}-\d{2}$/, `${id} 沒有查證日期`);
      const name = typeof src.name === 'string' ? { ja: src.name, zh: src.name } : src.name;
      assert.ok(name.ja.trim() && name.zh.trim(), `${id} 沒有來源名稱（連結文字）`);
    }
  });
});

test('news：沒有重複的消息；日期不晚於今天之後一年（防止打錯年份）', () => {
  const seen = new Set();
  for (const item of DATA.news) {
    const key = item.date + '|' + item.text.ja;
    assert.ok(!seen.has(key), '重複：' + key);
    seen.add(key);
    assert.ok(new Date(item.date + 'T00:00:00Z').getTime() < Date.now() + 366 * 86400 * 1000, item.date);
  }
});

test('news：出處用的來源代號 sony-media（名稱和網站既有的 Sony Music 來源同一種寫法）', () => {
  assert.deepEqual(DATA.sources['sony-media'], {
    name: { ja: 'Sony Music（メディア情報）', zh: 'Sony Music（媒體資訊）' },
    url: 'https://www.sonymusic.co.jp/artist/niziu/media/', published: null, checked: '2026-12-09',
  });
});

test('site.newsCount：首頁顯示幾則的設定值，是 1 以上的整數（預設 3）', () => {
  assert.ok(Number.isInteger(DATA.site.newsCount) && DATA.site.newsCount >= 1, String(DATA.site.newsCount));
  assert.equal(DATA.site.newsCount, 3);
  assert.match(read('app.js'), /DATA\.site\.newsCount/);
  assert.match(read('app.js'), /NEWS_DEFAULT_COUNT = 3/, '設定值不見或不是數字時，退回 3');
});

test('介面文字：最新情報／最新消息，說明一句', () => {
  assert.deepEqual(DATA.ui.newsTitle, { ja: '最新情報', zh: '最新消息' });
  assert.ok(DATA.ui.newsLead.ja.trim() && DATA.ui.newsLead.zh.trim());
});

test('index.html：#news 在主視覺之後、個人資料之前；清單由 app.js 填入；不在導覽裡', () => {
  const html = read('index.html');
  const top = html.indexOf('<section id="top"');
  const news = html.indexOf('<section id="news"');
  const profile = html.indexOf('<section id="profile"');
  assert.ok(top !== -1 && news > top && profile > news, '順序：#top → #news → #profile');
  assert.equal((html.match(/id="news"/g) || []).length, 1);
  const block = html.slice(news, profile);
  assert.match(block, /<section id="news" class="[^"]*\bsection\b[^"]*" aria-labelledby="news-title" tabindex="-1">/);
  assert.match(block, /<h2 class="section__title" id="news-title" data-ui="newsTitle"><\/h2>/);
  assert.match(block, /<p class="section__lead" data-ui="newsLead"><\/p>/);
  assert.match(block, /<ol class="news" id="news-list" role="list"><\/ol>/);
  assert.doesNotMatch(html, /href="(index\.html)?#news"/, '最新消息不加進導覽');
  assert.doesNotMatch(read('games.html'), /#news/);
});

test('最新消息的程式與樣式：只用 textContent／createElement；沒有徽章、NEW 標籤、訂閱或通知', () => {
  const app = read('app.js');
  const start = app.indexOf('function latestNews()');
  const end = app.indexOf('/* ---------- 年表 ---------- */');
  assert.ok(start !== -1 && end > start);
  const src = app.slice(start, end);
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.match(src, /sourceLink\(/, '出處用既有的來源連結作法');
  assert.doesNotMatch(app, /Notification|serviceWorker|PushManager|subscribe/i, '不做推播與訂閱');
  const css = read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = css.match(/\.news[^{]*\{[^}]*\}/g) || [];
  assert.ok(rules.length >= 5);
  assert.doesNotMatch(rules.join('\n'), /box-shadow|border-radius|gradient|content:\s*"NEW/i, '清單用細線分隔，不做卡片、徽章');
  assert.match(rules.join('\n'), /tabular-nums/);
});
