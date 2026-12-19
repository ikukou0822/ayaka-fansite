/* =====================================================================
   calls.js — calls.html（ビデオ通話の思い出／視訊回憶）這一頁的程式。
   頁首（品牌字標、語言切換、導覽）與頁尾和首頁、遊戲頁一樣（文字來自 data.js）；
   照片來自 calls-data.js（每一通視訊一組），最後接上 data.js 的 callPhotos（2026-10-08，首頁相簿也在用的那 9 張）。
   - 每一組：小標（日期、第幾通、括號裡的姿勢名）、張數、照片格子；有官方合照裁切的那一通，那一張是第一格，照片下面加註記
   - 格子裡只有照片，沒有圖說：alt_ja／alt_zh 只當替代文字（螢幕閱讀器、圖片載不出來時），不顯示在畫面上
   - 版面不裁掉畫面：每張都整張顯示，比例和格子不同的照片（剛開始通話時的幾張）在格子裡留邊
   - 放大檢視（燈箱）的寫法和 app.js 相同，在同一組裡循環；樣式共用 styles.css
   - WebP：只列出實際存在的尺寸（比 JPEG 寬的尺寸不產生，見 scripts/make_call_images.py），絕不放大
   - 只用 textContent / createElement 寫入資料，不用 innerHTML
   - localStorage 只讀寫語言設定（和首頁共用同一個鍵），讀寫都包在 try/catch 裡
   - 不依賴任何第三方程式庫
   ===================================================================== */
(function () {
  'use strict';

  var DATA = window.SITE_DATA;
  var CALLS = window.CALLS_DATA;
  if (!DATA || !CALLS || !Array.isArray(CALLS.groups)) {
    // data.js 或 calls-data.js 載入失敗或有語法錯誤：和 app.js 一樣改套 nojs.css，只留下提示與字標。改完資料請先跑 node --test。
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
  var state = { lang: 'ja', photoGroup: 0, photoIndex: -1, lastFocus: null, fallbackOpen: false };

  /* ---------- 小工具（和 app.js、games.js 相同） ---------- */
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

  /** 'YYYY-MM-DD' → 日文或中文的日期（放大檢視的日期標籤、頁尾） */
  function formatDate(str) {
    if (!str) { return ui('dateUnknown'); }
    var parts = String(str).split('-').map(Number);
    var y = parts[0], m = parts[1], d = parts[2];
    if (state.lang === 'zh') {
      if (parts.length === 2) { return y + ' 年 ' + m + ' 月'; }
      return y + ' 年 ' + m + ' 月 ' + d + ' 日';
    }
    if (parts.length === 2) { return y + '年' + m + '月'; }
    return y + '年' + m + '月' + d + '日';
  }
  /** 小標用的日期：'2026-12-15' → '2026.12.15'（日文、中文相同） */
  function dotDate(str) { return String(str || '').split('-').join('.'); }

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

  /* ---------- 這一頁的照片：每一通一組 ----------
     items 是這一組在放大檢視裡的順序：官方合照裁切的那一張（有的話）排第一，接著是視訊截圖。
     count 只算視訊截圖。 */
  function buildModel() {
    var groups = [];
    function add(id, date, round, pose, official, photos) {
      var items = [];
      if (official) { items.push({ photo: official, kind: 'official', img: null }); }
      (photos || []).forEach(function (photo) { items.push({ photo: photo, kind: 'call', img: null }); });
      if (!items.length) { return; }
      groups.push({ id: String(id), date: date, round: round || null, pose: pose || null, items: items, count: (photos || []).length });
    }
    CALLS.groups.forEach(function (g) { add(g.id, g.date, g.round, g.pose, g.official, g.photos); });
    // 2026-10-08 那一組：資料在 data.js 的 callPhotos（首頁相簿第二組也在用），接在最後面
    var old = DATA.callPhotos;
    if (old && old.items && old.items.length) { add(old.date, old.date, null, null, null, old.items); }
    return groups;
  }
  var GROUPS = buildModel();

  /* ---------- 格子的比例與「整張放進去」 ----------
     格子是 3:4（這一頁大部分的截圖都是這個比例）；整組都是 4:5 時（2026-10-08 那一組）格子用 4:5。
     比例和格子不同的照片整張放進去、不裁掉：比格子寬的以寬度為準、上下留邊（--wide），比格子高的以高度為準、左右留邊（--tall）。 */
  var RATIO_3X4 = 3 / 4;
  var RATIO_4X5 = 4 / 5;
  function ratioOf(photo) { return photo.width && photo.height ? photo.width / photo.height : RATIO_3X4; }
  function near(a, b) { return Math.abs(a - b) < 0.002; }
  function cellRatio(group) {
    var calls = group.items.filter(function (item) { return item.kind === 'call'; });
    var all4x5 = calls.length > 0 && calls.every(function (item) { return near(ratioOf(item.photo), RATIO_4X5); });
    return all4x5 ? RATIO_4X5 : RATIO_3X4;
  }
  function fitOf(photo, cell) {
    var r = ratioOf(photo);
    if (near(r, cell)) { return ''; }
    return r > cell ? 'wide' : 'tall';
  }

  /* ---------- 圖片：WebP 版本（<picture>）----------
     photos/calls/xxx.jpg → xxx-480.webp / -800.webp / -1024.webp（只有比 JPEG 窄的尺寸才有）/ -full.webp（和 JPEG 同尺寸）。
     和 scripts/make_call_images.py、test/calls.test.js 是同一條規則；data.js 的 callPhotos（JPEG 1204px 寬）四個尺寸都有。 */
  var WIDTHS = [480, 800, 1024];
  function webpSrcset(photo) {
    var stem = String(photo.src).replace(/\.jpe?g$/i, '');
    var parts = [];
    WIDTHS.forEach(function (w) {
      if (photo.width && w < photo.width) { parts.push(stem + '-' + w + '.webp ' + w + 'w'); }
    });
    if (photo.width) { parts.push(stem + '-full.webp ' + photo.width + 'w'); }
    return parts.join(', ');
  }
  function applyWebpSource(source, photo, sizes) {
    if (!source) { return; }
    var srcset = DATA.site.webp ? webpSrcset(photo) : '';
    if (srcset) {
      source.setAttribute('type', 'image/webp');
      source.setAttribute('srcset', srcset);
      if (sizes) { source.setAttribute('sizes', sizes); }
    } else {
      source.removeAttribute('srcset');
      source.removeAttribute('sizes');
    }
  }
  // 格子的寬度：1080px 以上 5 欄（約 191px）、1000px 以上 5 欄、600px 以上 4 欄、其餘 3 欄（calls.css 的斷點；兩處要一起改）
  var SIZES_GRID = '(min-width: 1080px) 191px, (min-width: 1000px) 18vw, (min-width: 600px) 23vw, 30vw';
  // 燈箱：照片扣掉上下列後約佔 85vh 高，寬度依每張的比例換算（3:4 約 64vh）
  function sizesLightbox(photo) { return 'min(100vw, ' + Math.round(85 * ratioOf(photo)) + 'vh)'; }

  /* ---------- 頁首、頁尾與靜態文字（data-ui） ---------- */
  function renderChrome() {
    doc.documentElement.lang = HTML_LANG[state.lang];
    doc.title = ui('callsDocTitle');
    var meta = qs('meta[name="description"]');
    if (meta) { meta.setAttribute('content', ui('callsDescription')); }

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

  /* ---------- 每一組：小標、張數、照片（只建立一次；切換語言時只更新文字） ---------- */
  function buildTile(groupIndex, index, item, cell) {
    var photo = item.photo;
    var btn = el('button', 'calls-tile__btn');
    btn.type = 'button';
    var fit = fitOf(photo, cell);
    if (fit) { btn.classList.add('calls-tile__btn--' + fit); }
    // 按鈕的名稱就是照片的替代文字（畫面上沒有圖說）；「写真を拡大表示」是按鈕的描述
    btn.setAttribute('aria-describedby', 'calls-hint');
    var frame = el('span', 'calls-tile__frame');
    var picture = el('picture');
    if (DATA.site.webp) {
      var source = el('source');
      applyWebpSource(source, photo, SIZES_GRID);
      picture.appendChild(source);
    }
    var img = el('img', 'calls-tile__img');
    img.setAttribute('src', photo.src);
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
    if (photo.width) { img.setAttribute('width', photo.width); }
    if (photo.height) { img.setAttribute('height', photo.height); }
    img.setAttribute('alt', '');
    picture.appendChild(img);
    frame.appendChild(picture);
    btn.appendChild(frame);
    btn.addEventListener('click', function () { openLightbox(groupIndex, index, btn); });
    item.img = img;
    return btn;
  }

  function buildGroups() {
    var host = doc.getElementById('calls-groups');
    if (!host) { return; }
    clear(host);
    GROUPS.forEach(function (group, groupIndex) {
      var cell = cellRatio(group);
      var section = el('section', 'calls-group');
      var titleId = 'calls-' + group.id + '-title';
      section.setAttribute('aria-labelledby', titleId);

      // 小標：2026.12.15　1回目（ハートポーズ）——日期、全形空白、第幾通、括號裡的姿勢名（小字）
      var head = el('header', 'calls-group__head');
      var title = el('h2', 'calls-group__title');
      title.id = titleId;
      var time = el('time', 'calls-group__date', dotDate(group.date));
      time.setAttribute('datetime', group.date);
      title.appendChild(time);
      if (group.round) {
        title.appendChild(doc.createTextNode('\u3000'));
        group.roundEl = el('span', 'calls-group__round');
        title.appendChild(group.roundEl);
      }
      if (group.pose) {
        group.poseEl = el('span', 'calls-group__pose');
        title.appendChild(group.poseEl);
      }
      head.appendChild(title);
      group.countEl = el('p', 'calls-group__count');
      head.appendChild(group.countEl);
      section.appendChild(head);

      // 格子：官方合照裁切的那一張（有的話）是第一格，照片下面寫明出處；接著才是視訊截圖
      var list = el('ul', 'calls-grid' + (cell === RATIO_4X5 ? ' calls-grid--4x5' : ''));
      list.setAttribute('role', 'list');
      group.items.forEach(function (item, index) {
        var li = el('li', 'calls-tile');
        if (item.kind === 'official') {
          li.classList.add('calls-tile--official');
          var figure = el('figure', 'calls-tile__figure');
          figure.appendChild(buildTile(groupIndex, index, item, cell));
          item.noteEl = el('figcaption', 'calls-tile__note');
          figure.appendChild(item.noteEl);
          li.appendChild(figure);
        } else {
          li.appendChild(buildTile(groupIndex, index, item, cell));
        }
        list.appendChild(li);
      });
      section.appendChild(list);
      host.appendChild(section);
    });
  }

  // 合照來源的註記只在日文用詞組換行，保留 data.js 裡的原句。
  function renderOfficialNote(node) {
    var label = ui('callsOfficialNote');
    var parts = state.lang === 'ja' ? label.split(/(ツーショット)/) : [label];
    if (parts.length !== 3) { node.textContent = label; return; }
    clear(node);
    parts.forEach(function (part) {
      if (part) { node.appendChild(el('span', 'calls-tile__phrase', part)); }
    });
  }

  function renderGroupsText() {
    setText('calls-hint', ui('galleryOpen'));
    GROUPS.forEach(function (group) {
      if (group.roundEl) { group.roundEl.textContent = fill(ui('callsRound'), { n: group.round }); }
      if (group.poseEl) { group.poseEl.textContent = fill(ui('callsPose'), { pose: t(group.pose) }); }
      if (group.countEl) { group.countEl.textContent = fill(ui('callsCount'), { count: group.count }); }
      group.items.forEach(function (item) {
        if (item.img) { item.img.setAttribute('alt', photoAlt(item.photo)); }
        if (item.noteEl) { renderOfficialNote(item.noteEl); }
      });
    });
  }

  /** 放大檢視時照片下面的那一行：日期＋這張是什麼（視訊截圖／官方合照裁切） */
  function photoCaption(group, item) {
    var key = item.kind === 'official' ? 'callsOfficialCaptionDate' : 'callPhotoCaptionDate';
    return group.date ? fill(ui(key), { date: formatDate(group.date) }) : '';
  }

  /* ---------- 燈箱（和 app.js 相同的寫法；在同一組裡循環） ---------- */
  var lightbox = qs('#lightbox');
  var lbImg = qs('#lightbox-img');

  function showPhoto(groupIndex, index) {
    var group = GROUPS[groupIndex];
    var total = group ? group.items.length : 0;
    if (!total || !lbImg) { return; }
    index = ((index % total) + total) % total;   // 在同一組內循環
    state.photoGroup = groupIndex;
    state.photoIndex = index;
    var item = group.items[index];
    var photo = item.photo;
    applyWebpSource(qs('#lightbox-source'), photo, sizesLightbox(photo));
    if (lbImg.getAttribute('src') !== photo.src) { lbImg.setAttribute('src', photo.src); }
    if (photo.width) { lbImg.setAttribute('width', photo.width); }
    if (photo.height) { lbImg.setAttribute('height', photo.height); }
    lbImg.setAttribute('alt', photoAlt(photo));
    setText('lightbox-date', photoCaption(group, item));
    setText('lightbox-counter', fill(ui('lightboxCounter'), { current: index + 1, total: total }));
    announcePhoto();
    // 先把前後兩張抓進快取，切換時才不會等：用和 <picture> 相同的 srcset／sizes，瀏覽器會挑和燈箱一樣的尺寸
    [index + 1, index - 1].forEach(function (i) {
      var p = group.items[((i % total) + total) % total].photo;
      if (!p || p.src === photo.src) { return; }
      var pre = new Image();
      var srcset = DATA.site.webp && supportsWebp() ? webpSrcset(p) : '';
      if (srcset) {
        pre.sizes = sizesLightbox(p);
        pre.srcset = srcset;
      } else {
        pre.src = p.src;
      }
    });
  }

  // 螢幕閱讀器用的宣告（aria-live）：換照片時唸出「18枚中3枚目：…」，文字來自 data.js；張數以目前的組為準
  function announcePhoto() {
    var status = qs('#lightbox-status');
    var group = GROUPS[state.photoGroup];
    var item = group && state.photoIndex >= 0 ? group.items[state.photoIndex] : null;
    if (!status || !item) { return; }
    status.textContent = fill(ui('lightboxAnnounce'), { current: state.photoIndex + 1, total: group.items.length, caption: photoAlt(item.photo) });
  }

  var webpSupport = null;
  function supportsWebp() {
    if (webpSupport === null) {
      try {
        var c = doc.createElement('canvas');
        webpSupport = !!(c.getContext && c.getContext('2d')) && c.toDataURL('image/webp').indexOf('data:image/webp') === 0;
      } catch (e) { webpSupport = false; }
    }
    return webpSupport;
  }

  function openLightbox(groupIndex, index, trigger) {
    if (!lightbox) { return; }
    state.lastFocus = trigger || doc.activeElement;
    showPhoto(groupIndex, index);
    doc.body.classList.add('is-locked');
    if (typeof lightbox.showModal === 'function') {
      if (!lightbox.open) { lightbox.showModal(); }
    } else {
      state.fallbackOpen = true;
      lightbox.setAttribute('open', '');
    }
    lightbox.focus();   // 焦點放在 dialog 本身：會唸出標籤，也不會在點按時出現焦點框
    announcePhoto();    // 開啟前 dialog 還是隱藏的，顯示之後再寫一次宣告區才會被唸出來
  }

  function closeLightbox() {
    if (!lightbox) { return; }
    if (state.fallbackOpen) {
      lightbox.removeAttribute('open');
      state.fallbackOpen = false;
      onLightboxClosed();
    } else if (lightbox.open) {
      lightbox.close();   // 會觸發 close 事件 → onLightboxClosed
    }
  }

  function onLightboxClosed() {
    doc.body.classList.remove('is-locked');
    state.photoIndex = -1;
    var back = state.lastFocus;
    state.lastFocus = null;
    if (back && typeof back.focus === 'function' && doc.contains(back)) { back.focus(); }
  }

  function stepPhoto(delta) {
    if (state.photoIndex < 0) { return; }
    showPhoto(state.photoGroup, state.photoIndex + delta);
  }

  function trapFocus(e) {
    var focusables = qsa('button, [href], [tabindex]:not([tabindex="-1"])', lightbox).filter(function (n) { return !n.disabled; });
    if (!focusables.length) { return; }
    var first = focusables[0], last = focusables[focusables.length - 1];
    // 剛開啟時焦點在 dialog 本身：Shift+Tab 也要留在燈箱裡（落在最後一顆按鈕），不跑到瀏覽器介面
    if (e.shiftKey && (doc.activeElement === first || doc.activeElement === lightbox)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function setupLightbox() {
    if (!lightbox) { return; }
    lightbox.addEventListener('close', onLightboxClosed);
    qs('#lightbox-close').addEventListener('click', closeLightbox);
    qs('#lightbox-prev').addEventListener('click', function () { stepPhoto(-1); });
    qs('#lightbox-next').addEventListener('click', function () { stepPhoto(1); });

    lightbox.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') { e.preventDefault(); stepPhoto(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); stepPhoto(-1); }
      else if (e.key === 'Escape' && state.fallbackOpen) { e.preventDefault(); closeLightbox(); }
      else if (e.key === 'Tab') { trapFocus(e); }   // Tab 在燈箱內循環，不會跑到瀏覽器介面
    });

    // 點在照片以外的暗色區域就關閉
    var stage = qs('#lightbox-stage');
    lightbox.addEventListener('click', function (e) {
      if (e.target === lightbox || e.target === stage || e.target.classList.contains('lightbox__figure')) {
        closeLightbox();
      }
    });

    // 觸控滑動切換
    var touchX = null, touchY = null;
    stage.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { touchX = null; return; }
      touchX = e.touches[0].clientX; touchY = e.touches[0].clientY;
    }, { passive: true });
    stage.addEventListener('touchend', function (e) {
      if (touchX == null || !e.changedTouches.length) { return; }
      var dx = e.changedTouches[0].clientX - touchX;
      var dy = e.changedTouches[0].clientY - touchY;
      touchX = null;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) { stepPhoto(dx < 0 ? 1 : -1); }
    }, { passive: true });
  }

  /* ---------- 語言切換與啟動 ---------- */
  function renderAll() {
    renderChrome();
    renderGroupsText();
  }

  function setLang(lang) {
    if (LANGS.indexOf(lang) === -1 || lang === state.lang) { return; }
    state.lang = lang;
    saveLang(lang);
    renderAll();
  }

  function init() {
    state.lang = loadLang();
    qsa('.lang-switch__btn').forEach(function (btn) {
      btn.addEventListener('click', function () { setLang(btn.getAttribute('data-lang')); });
    });
    buildGroups();
    renderAll();
    setupLightbox();
  }

  if (doc.readyState === 'loading') { doc.addEventListener('DOMContentLoaded', init); } else { init(); }
}());
