/* =====================================================================
   games.js — games.html（ゲーム／小遊戲）這一頁的外殼。
   頁首（品牌字標、語言切換，以及和首頁同一條的導覽）與頁尾的文字都來自 data.js，語言切換的做法和首頁、信頁一樣；
   選單鈕的展開與收合在 nav.js。
   遊戲本身不寫在這裡：每款遊戲用 AyakaGames.register('代號', mount) 登記自己，
   這裡負責在頁面準備好之後把 <section data-game="代號"> 交給它，並在切換語言時通知它。
   - 只用 textContent / createElement 寫入資料，不用 innerHTML
   - localStorage 只讀寫語言設定（和首頁共用同一個鍵），讀寫都包在 try/catch 裡；不儲存任何遊玩紀錄
   - 不依賴任何第三方程式庫
   ===================================================================== */
(function () {
  'use strict';

  var DATA = window.SITE_DATA;
  if (!DATA) {
    // data.js 載入失敗或有語法錯誤：和 app.js 一樣改套 nojs.css，只留下提示與字標。改完文字請先跑 node --test。
    var fallback = document.createElement('link');
    fallback.rel = 'stylesheet';
    fallback.href = 'nojs.css';
    document.head.appendChild(fallback);
    return;
  }

  // 被別的網站用 iframe 嵌入時：和 app.js 一樣，只留下一個開啟連結（說明見 SECURITY.md）
  if (window.top !== window.self) {
    try { window.top.location.replace(window.location.href); } catch (e) { /* 跨來源且沒有 user activation 時會失敗 */ }
    var body = document.body;
    while (body.firstChild) { body.removeChild(body.firstChild); }
    var notice = document.createElement('p');
    notice.className = 'framed-notice';
    notice.textContent = DATA.ui.framedNotice.ja + '／' + DATA.ui.framedNotice.zh;
    var link = document.createElement('a');
    link.className = 'framed-notice__link';
    link.href = window.location.href;
    link.target = '_top';
    link.rel = 'noopener noreferrer';
    link.textContent = DATA.ui.framedOpen.ja + '／' + DATA.ui.framedOpen.zh;
    body.appendChild(notice);
    body.appendChild(link);
    return;
  }

  var LANGS = ['ja', 'zh'];
  var HTML_LANG = { ja: 'ja', zh: 'zh-Hant' };
  var doc = document;
  var state = { lang: 'ja', ready: false };

  /* ---------- 小工具（和 app.js、letter.js 相同） ---------- */
  function t(obj) {
    if (obj == null) { return ''; }
    if (typeof obj === 'string') { return obj; }
    if (obj[state.lang] != null) { return String(obj[state.lang]); }
    return obj.ja != null ? String(obj.ja) : '';
  }
  function ui(key) { return t(DATA.ui[key]); }
  function fill(template, params) {
    return String(template).replace(/\{(\w+)\}/g, function (m, k) {
      return params && Object.prototype.hasOwnProperty.call(params, k) ? String(params[k]) : m;
    });
  }
  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) { node.className = className; }
    if (text != null) { node.textContent = text; }
    return node;
  }
  function clear(node) { while (node.firstChild) { node.removeChild(node.firstChild); } }
  function qs(sel, root) { return (root || doc).querySelector(sel); }
  function qsa(sel, root) { return Array.prototype.slice.call((root || doc).querySelectorAll(sel)); }
  function setText(id, text) { var node = doc.getElementById(id); if (node) { node.textContent = text; } }
  function photoAlt(photo) { return state.lang === 'zh' ? (photo.alt_zh || photo.alt_ja || '') : (photo.alt_ja || photo.alt_zh || ''); }

  function formatDate(str) {
    if (!str) { return ui('dateUnknown'); }
    var parts = String(str).split('-').map(Number);
    var y = parts[0], m = parts[1], d = parts[2];
    if (state.lang === 'zh') { return y + ' 年 ' + m + ' 月 ' + d + ' 日'; }
    return y + '年' + m + '月' + d + '日';
  }

  function loadLang() {
    try {
      var saved = window.localStorage.getItem(DATA.site.storageKey);
      if (LANGS.indexOf(saved) !== -1) { return saved; }
    } catch (e) { /* 無痕模式或被封鎖時會失敗，忽略即可 */ }
    return LANGS.indexOf(DATA.site.defaultLang) !== -1 ? DATA.site.defaultLang : 'ja';
  }
  function saveLang(lang) {
    try { window.localStorage.setItem(DATA.site.storageKey, lang); } catch (e) { /* 忽略 */ }
  }

  /* ---------- 頁首、頁尾與靜態文字（data-ui） ---------- */
  function renderChrome() {
    doc.documentElement.lang = HTML_LANG[state.lang];
    doc.title = ui('gamesDocTitle');
    var meta = qs('meta[name="description"]');
    if (meta) { meta.setAttribute('content', ui('gamesDescription')); }

    qsa('[data-ui]').forEach(function (node) { node.textContent = ui(node.getAttribute('data-ui')); });
    qsa('[data-ui-aria-label]').forEach(function (node) { node.setAttribute('aria-label', ui(node.getAttribute('data-ui-aria-label'))); });
    qsa('[data-hero]').forEach(function (node) { node.textContent = t(DATA.hero[node.getAttribute('data-hero')]); });
    qsa('.lang-switch__btn').forEach(function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-lang') === state.lang ? 'true' : 'false');
    });

    setText('footer-disclaimer', t(DATA.footer.disclaimer));
    setText('footer-photo', t(DATA.footer.photoNotice));
    setText('footer-updated', fill(ui('footerUpdated'), { date: formatDate(DATA.site.lastUpdated) }));
  }

  /* ---------- 遊戲的登記與啟動 ----------
     每款遊戲在自己的檔案裡呼叫 AyakaGames.register('代號', mount)。
     mount(section, ctx) 會在頁面準備好之後被呼叫一次：section 是 games.html 裡 data-game="代號" 的區塊，
     ctx 是下面這組小工具。mount 可以回傳 { setLang: function () {…} }，切換語言時會被呼叫——
     那時只換文字，不可以重置遊戲。遊戲之間互不相干：一款出錯只會收起它自己的區塊。 */
  var games = [];
  var ctx = {
    data: DATA,
    lang: function () { return state.lang; },
    t: t,
    ui: ui,
    fill: fill,
    el: el,
    clear: clear,
    photoAlt: photoAlt
  };
  function start(entry) {
    if (entry.started) { return; }
    entry.started = true;
    var section = qs('[data-game="' + entry.name + '"]');
    if (!section) { return; }
    try {
      entry.instance = entry.mount(section, ctx) || null;
    } catch (e) {
      entry.instance = null;
      section.hidden = true;   // 這款遊戲的設定有問題（例如 data.js 的照片清單）：不顯示壞掉的畫面
      // 不要安靜地吞掉：留一行在 console，維護的人才查得到原因（QA 也會把 console 的錯誤當成失敗）
      if (window.console && typeof window.console.error === 'function') { window.console.error(e); }
    }
  }
  window.AyakaGames = {
    register: function (name, mount) {
      if (typeof name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(name) || typeof mount !== 'function') { return; }
      var entry = { name: name, mount: mount, instance: null, started: false };
      games.push(entry);
      if (state.ready) { start(entry); }
    }
  };

  function setLang(lang) {
    if (LANGS.indexOf(lang) === -1 || lang === state.lang) { return; }
    state.lang = lang;
    saveLang(lang);
    renderChrome();
    games.forEach(function (entry) {
      if (entry.instance && typeof entry.instance.setLang === 'function') { entry.instance.setLang(); }
    });
  }

  function init() {
    state.lang = loadLang();
    qsa('.lang-switch__btn').forEach(function (btn) {
      btn.addEventListener('click', function () { setLang(btn.getAttribute('data-lang')); });
    });
    renderChrome();
    state.ready = true;
    games.forEach(start);
  }

  if (doc.readyState === 'loading') { doc.addEventListener('DOMContentLoaded', init); } else { init(); }
}());
