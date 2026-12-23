/* =====================================================================
   calls.js — calls.html（ビデオ通話の思い出／視訊回憶）這一頁的程式。
   頁首（品牌字標、語言切換、導覽）與頁尾和首頁、遊戲頁一樣（文字來自 data.js）；
   照片來自 calls-data.js（每一通視訊一組），最後接上 data.js 的 callPhotos（2026-10-08，首頁相簿也在用的那 9 張）。
   - 每一組：小標（日期、第幾通、括號裡的姿勢名）、張數、照片格子；有官方合照裁切的那一通，那一張是第一格，照片下面加註記
   - 格子裡只有照片，沒有圖說：alt_ja／alt_zh 只當替代文字（螢幕閱讀器、圖片載不出來時），不顯示在畫面上
   - 版面不裁掉畫面：每張都整張顯示，比例和格子不同的照片（剛開始通話時的幾張）在格子裡留邊
   - 放大檢視（燈箱）的寫法和 app.js 相同，在同一組裡循環；樣式共用 styles.css
   - 短片（無聲）：資料是照片上的 clip 欄位。有短片的那一通，張數下面有一顆文字按鈕；放大檢視裡對應的那張照片下面也有一顆播放鈕（字會依狀態換）。
     按下播放之前不建立 <video>、不請求影片檔；不自動播放、不循環；換照片或關閉時停止並拿掉來源。
     這一頁沒有計時器，也不用行內樣式：影片的大小用 width／height 屬性對齊照片量到的大小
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
  // clip：正在放大檢視裡的那支短片（{ item, video, phase }）；沒有按過播放、或已經離開那張照片時是 null
  var state = { lang: 'ja', photoGroup: 0, photoIndex: -1, lastFocus: null, fallbackOpen: false, clip: null, openedAt: 0, openedPoint: null };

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
     count 只算視訊截圖。clipIndex 是有短片的那張照片在 items 裡的位置（沒有短片是 -1）。 */
  function hasClip(photo) { return !!(photo && photo.clip && photo.clip.src); }
  function buildModel() {
    var groups = [];
    function add(id, date, round, pose, official, photos) {
      var items = [];
      if (official) { items.push({ photo: official, kind: 'official', img: null }); }
      (photos || []).forEach(function (photo) { items.push({ photo: photo, kind: 'call', img: null }); });
      if (!items.length) { return; }
      var clipIndex = -1;
      items.forEach(function (item, i) { if (clipIndex < 0 && item.kind === 'call' && hasClip(item.photo)) { clipIndex = i; } });
      groups.push({ id: String(id), date: date, round: round || null, pose: pose || null, items: items, count: (photos || []).length, clipIndex: clipIndex });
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
    btn.addEventListener('click', function (e) { openLightbox(groupIndex, index, btn, e); });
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
      // 有短片的那一通：張數下面一顆文字按鈕（沒有圖示）。按下去打開對應那張照片的放大檢視並開始播放，
      // 影片檔這時才下載。按鈕的說明指向這一組的小標，螢幕閱讀器才分得出是哪一通的短片
      if (group.clipIndex >= 0) {
        var clipRow = el('p', 'calls-group__clip');
        var playBtn = el('button', 'calls-group__clip-btn');
        playBtn.type = 'button';
        playBtn.setAttribute('aria-describedby', titleId);
        group.clipLabelEl = el('span', 'calls-group__clip-label');
        group.clipMetaEl = el('span', 'calls-group__clip-meta');
        playBtn.appendChild(group.clipLabelEl);
        playBtn.appendChild(doc.createTextNode(' '));   // 兩段字之間留一個空白：螢幕閱讀器才不會連在一起唸
        playBtn.appendChild(group.clipMetaEl);
        playBtn.addEventListener('click', function (e) {
          openLightbox(groupIndex, group.clipIndex, playBtn, e);
          playClip();
          if (clipBtn) { clipBtn.focus(); }   // 焦點放在放大檢視裡的播放鈕：接著按空白鍵就能暫停
        });
        clipRow.appendChild(playBtn);
        head.appendChild(clipRow);
      }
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
      if (group.clipLabelEl) {
        group.clipLabelEl.textContent = ui('callsClipPlay');
        group.clipMetaEl.textContent = clipMeta(group.items[group.clipIndex].photo.clip);
      }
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

  // 現在的時間（毫秒）。只用來分辨「放大檢視剛打開的那一下」，不是計時器
  function nowMs() { return window.performance && typeof window.performance.now === 'function' ? window.performance.now() : 0; }

  /* ---------- 燈箱（和 app.js 相同的寫法；在同一組裡循環） ---------- */
  var lightbox = qs('#lightbox');
  var lbImg = qs('#lightbox-img');
  var lbStage = qs('#lightbox-stage');
  var clipBox = qs('#lightbox-clip');
  var clipBtn = qs('#lightbox-clip-btn');
  var clipLive = qs('#lightbox-clip-live');

  /* ---------- 短片（無聲）：在對應那張照片的放大檢視裡播 ----------
     狀態（phase）：loading（按了播放、還沒有畫面）→ playing ⇄ paused → ended（回到照片，可以再播一次）；error（照片留著，可以重新載入）。
     矮視窗的版面裡照片還沒到、量不到影片大小的時候，loading 會多等一下（waiting）：照片有結果才開始播（見 startClip、onStillSettled）。
     按下播放之前沒有 <video>，也不會請求影片檔；離開那張照片或關閉放大檢視時整個拿掉。 */
  function currentItem() {
    var group = GROUPS[state.photoGroup];
    return group && state.photoIndex >= 0 ? group.items[state.photoIndex] : null;
  }
  function currentClip() {
    var item = currentItem();
    return item && hasClip(item.photo) ? item.photo.clip : null;
  }
  /** 按鈕旁邊那一行：「6秒・音声なし／6 秒，無聲」 */
  function clipMeta(clip) { return fill(ui('callsClipMeta'), { seconds: Math.max(1, Math.round(Number(clip.duration) || 0)) }); }
  function clipAlt(clip) { return state.lang === 'zh' ? (clip.alt_zh || clip.alt_ja || '') : (clip.alt_ja || clip.alt_zh || ''); }

  // 日期那一行：平常寫的是照片（視訊截圖）。短片顯示在畫面上的時候（播放中、暫停在影片上）換成不寫「截圖」的那一句，
  // 播完或失敗回到照片時換回來
  function renderCaption() {
    var group = GROUPS[state.photoGroup];
    var item = currentItem();
    if (!group || !item) { return; }
    var clipState = state.clip;
    var showing = !!clipState && clipState.item === item && clipState.video.classList.contains('is-shown');
    setText('lightbox-date', showing && group.date ? fill(ui('callsClipCaptionDate'), { date: formatDate(group.date) }) : photoCaption(group, item));
  }

  // 按鈕的字與旁邊那一行，依目前的狀態；這張照片沒有短片時整列收起來
  function renderClipControl() {
    if (!clipBox || !clipBtn) { return; }
    renderCaption();
    var clip = currentClip();
    // 有短片的照片另有幾條版面規則（calls.css 的 .has-clip）：照片那一區是定位的容器、矮視窗的排法、操作提示的處理
    if (lightbox) { lightbox.classList.toggle('has-clip', !!clip); }
    if (!clip) { clipBox.hidden = true; return; }
    var phase = state.clip ? state.clip.phase : 'idle';
    var key = 'callsClipPlay';
    if (phase === 'loading' || phase === 'playing') { key = 'callsClipPause'; }
    else if (phase === 'ended') { key = 'callsClipReplay'; }
    else if (phase === 'error') { key = 'callsClipRetry'; }
    clipBtn.textContent = ui(key);
    setText('lightbox-clip-meta', clipMeta(clip));
    // 載入中或失敗時，那一行字顯示在「秒數與無聲」的位置上（calls.css 的 .has-status），這一列的高度不變、照片不會跟著跳動
    var status = phase === 'loading' ? ui('callsClipLoading') : (phase === 'error' ? ui('callsClipError') : '');
    setText('lightbox-clip-status', status);
    clipBox.classList.toggle('has-status', !!status);
    setText('lightbox-clip-desc', clipAlt(clip));   // 短片的文字說明：只給螢幕閱讀器（按鈕的 aria-describedby）
    clipBox.hidden = false;
  }

  // 短片的狀態寫進它自己的宣告區（#lightbox-clip-live）：照片的「第幾張」留在原本的宣告區，不會被蓋掉。
  // 文字和上一次相同時不重寫（重寫的話，有的螢幕閱讀器會再唸一次）
  function announceClip(key) {
    var text = key ? ui(key) : '';
    if (clipLive && clipLive.textContent !== text) { clipLive.textContent = text; }
  }

  // 影片不會拿到焦點（見 createClip）。萬一焦點在它上面，藏起來或拿掉之前先移回播放鈕或放大檢視：
  // 焦點掉到放大檢視外面的話，方向鍵與 Tab 就失效了
  function keepFocusInside(video) {
    if (doc.activeElement !== video || !lightbox) { return; }
    if (clipBtn && clipBox && !clipBox.hidden) { clipBtn.focus(); } else { lightbox.focus(); }
  }

  function setClipPhase(clipState, phase) {
    if (state.clip !== clipState) { return; }   // 已經換到別張或關閉了：晚到的事件不處理
    clipState.phase = phase;
    // 影片有畫面可以顯示時才蓋在照片上；其餘時候（載入中、播完、失敗）看到的是照片
    // （暫停時還要量得到大小：還在等照片的短片寬度是 0，那時候看到的仍然是照片）
    var shown = phase === 'playing' || (phase === 'paused' && clipState.video.readyState >= 2 && !clipState.video.seeking && clipState.video.width > 0);
    if (!shown) { keepFocusInside(clipState.video); }
    clipState.video.classList.toggle('is-shown', shown);
    renderClipControl();
    announceClip({ playing: 'callsClipPlaying', paused: 'callsClipPaused', ended: 'callsClipEnded', error: 'callsClipError' }[phase]);
  }

  // 影片的框就是照片目前量到的大小，剛好蓋住照片（短片和對應的照片同比例，node --test 會核對）。
  // 大小寫在 width／height 屬性（這一頁不用行內樣式）；位置由 calls.css 置中。視窗或照片的大小改變時重新量
  function sizeClipVideo() {
    var clipState = state.clip;
    if (!clipState || !lbImg) { return; }
    var box = lbImg.getBoundingClientRect();
    var width = box.width;
    var height = box.height;
    var photo = clipState.item.photo;
    // 照片還沒載入（或載入失敗）時量不到大小：先用資料裡的照片比例，在照片那一區裡整張放進去；照片載入後會再量一次。
    // 矮視窗的版面裡，照片那一區的大小是靠照片撐開的，這時候寬或高是 0：不猜，影片先不佔面積（等照片到了再對齊）
    if (!(lbImg.complete && lbImg.naturalWidth > 0 && width > 0 && height > 0) && lbStage && photo.width && photo.height) {
      var area = lbStage.getBoundingClientRect();
      var ratio = photo.width / photo.height;
      width = area.width >= 1 && area.height >= 1 ? Math.min(area.width, area.height * ratio, photo.width) : 0;
      height = width / ratio;
    }
    if (width > 0 && height > 0) {
      clipState.video.setAttribute('width', String(Math.ceil(width)));
      clipState.video.setAttribute('height', String(Math.ceil(height)));
    }
  }

  function createClip(item) {
    var clip = item.photo.clip;
    var video = doc.createElement('video');
    video.className = 'calls-clip__video';
    // 沒有 controls、autoplay、loop。檔案本身沒有音軌；muted 是多一層保險，也讓手機允許在頁面裡直接播放
    video.muted = true;
    video.defaultMuted = true;
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('preload', 'auto');
    video.setAttribute('disablepictureinpicture', '');
    video.setAttribute('disableremoteplayback', '');
    video.setAttribute('aria-hidden', 'true');   // 螢幕閱讀器用的是播放鈕、狀態宣告與短片的文字說明
    video.setAttribute('tabindex', '-1');        // 不在 Tab 順序裡
    // 還不知道要多大之前不佔任何面積（sizeClipVideo 量到照片或照片那一區的大小才設定），不會用影片原本的尺寸蓋住畫面
    video.setAttribute('width', '0');
    video.setAttribute('height', '0');
    var clipState = { item: item, video: video, phase: 'loading' };
    // 有畫面、而且不在跳轉途中才算開始播。再播一次時要先跳回開頭：有的瀏覽器跳轉還沒完成就發 playing，
    // 那時候就顯示的話會閃一下最後一格，所以跳轉完成（seeked）時再看一次
    var onPlayable = function () {
      if (!video.paused && !video.ended && !video.seeking && video.readyState >= 2) { setClipPhase(clipState, 'playing'); }
    };
    video.addEventListener('playing', onPlayable);
    video.addEventListener('seeked', onPlayable);
    video.addEventListener('waiting', function () {
      if (state.clip === clipState && clipState.phase === 'playing') {
        setText('lightbox-clip-status', ui('callsClipLoading'));
        if (clipBox) { clipBox.classList.add('has-status'); }
        announceClip('callsClipLoading');
      }
    });
    // 播到最後瀏覽器會先發 pause 再發 ended：那一次交給 ended 處理
    video.addEventListener('pause', function () { if (!video.ended && clipState.phase !== 'error') { setClipPhase(clipState, 'paused'); } });
    video.addEventListener('ended', function () { setClipPhase(clipState, 'ended'); });
    video.addEventListener('error', function () { if (clipState.phase !== 'error') { setClipPhase(clipState, 'error'); } });
    // 點影片本身也能暫停與繼續，但不讓它拿到焦點：焦點留在原本的地方（多半是播放鈕），接著按空白鍵或方向鍵都照常有效
    video.addEventListener('mousedown', function (e) { e.preventDefault(); });
    video.addEventListener('click', toggleClip);
    video.setAttribute('src', clip.src);
    return clipState;
  }

  function startClip(clipState) {
    // 還沒有資料可以播（第一次按、播完再播、連線慢）才算載入中；暫停後繼續時資料已經在了，不閃「載入中」。
    // 暫停時停住的那一格只要還在，就留在畫面上，不換回照片
    var frozen = clipState.phase === 'paused' && clipState.video.readyState >= 2 && clipState.video.width > 0;
    if (!(frozen && clipState.video.readyState >= 3)) {
      clipState.phase = 'loading';
      if (!frozen) { keepFocusInside(clipState.video); clipState.video.classList.remove('is-shown'); }
      renderClipControl();
      announceClip('callsClipLoading');
    }
    sizeClipVideo();
    // 矮視窗的版面裡，照片還沒到就量不到影片要多大（見 sizeClipVideo）。這時候先不開始播、維持「載入中」，
    // 等照片到了（或確定載不到）再播（onStillSettled），開頭才不會在看不到的時候播掉
    if (clipState.video.getAttribute('width') === '0' && lbImg && !lbImg.complete) { clipState.waiting = true; return; }
    beginPlayback(clipState);
  }

  function beginPlayback(clipState, afterWait) {
    clipState.waiting = false;
    var promise;
    try { promise = clipState.video.play(); } catch (e) { setClipPhase(clipState, 'error'); return; }
    if (promise && typeof promise.then === 'function') {
      promise.then(null, function (err) {
        // 還沒開始播就被暫停或換掉（AbortError）不算失敗；格式不支援、或直接按播放卻被瀏覽器拒絕才算
        if (state.clip !== clipState || (err && err.name === 'AbortError')) { return; }
        // 等照片的那條路（afterWait）是照片到了才由程式開始播，不在使用者的點按裡。瀏覽器如果規定要點按才肯播
        // （NotAllowedError，例如 iPhone 的低耗電模式），這一下會被擋下來。這不是載入失敗：回到可以按播放的狀態，再按一次就會播
        if (afterWait && err && err.name === 'NotAllowedError') { setClipPhase(clipState, 'paused'); return; }
        if (clipState.phase !== 'error' && clipState.video.paused) { setClipPhase(clipState, 'error'); }
      });
    }
  }

  // 放大檢視的照片載入了（或確定載不到）：把影片的框對齊；剛才因為量不到大小而還沒開始播的短片，這時候開始播
  function onStillSettled() {
    // 照片確定載不到的時候記在放大檢視上：矮視窗的版面裡，壞掉的圖只剩一行替代文字的高度，calls.css 用這個記號替影片留一塊高度
    if (lightbox && lbImg) { lightbox.classList.toggle('still-failed', lbImg.complete && !(lbImg.naturalWidth > 0)); }
    sizeClipVideo();
    var clipState = state.clip;
    if (clipState && clipState.waiting && clipState.phase === 'loading') { beginPlayback(clipState, true); }
    revealClipButton();
  }
  /**
   * 照片晚到會把播放鈕往下推：矮視窗加上文字放大時，會推到畫面外或底部三顆按鈕的後面。
   * 焦點已經在它上面，瀏覽器不會再捲一次。這一頁的程式不自己捲動頁面：把焦點移開再移回來，
   * 讓瀏覽器照平常的規則把它帶回畫面裡（calls.css 的 scroll-margin-bottom 讓它停在底部按鈕的上面）。
   * 只在它真的被遮住或在畫面外時才做：從上緣到下緣，中線上的三個點都要點得到它。
   * 不拿底部按鈕列的位置來比：寬畫面的版面裡那一列是疊在整個畫面上的（styles.css），位置不代表它蓋住了什麼
   */
  function revealClipButton() {
    if (!lightbox || !clipBtn || doc.activeElement !== clipBtn || typeof doc.elementFromPoint !== 'function') { return; }
    var box = clipBtn.getBoundingClientRect();
    var x = box.left + box.width / 2;
    var seen = [box.top + 1, box.top + box.height / 2, box.bottom - 1].every(function (y) {
      var hit = doc.elementFromPoint(x, y);
      return !!hit && clipBtn.contains(hit);
    });
    if (seen) { return; }
    lightbox.focus({ preventScroll: true });
    clipBtn.focus();
  }

  /** 播放目前這張照片的短片：第一次按才建立 <video> 並開始下載；播完再按是從頭再播；失敗後再按是重新載入 */
  function playClip() {
    var item = currentItem();
    if (!item || !hasClip(item.photo) || !lbStage) { return; }
    var clipState = state.clip;
    if (clipState && clipState.item === item && clipState.phase !== 'error') {
      if (clipState.phase === 'ended') { try { clipState.video.currentTime = 0; } catch (e) { /* 忽略 */ } }
      startClip(clipState);
      return;
    }
    releaseClip();
    clipState = createClip(item);
    state.clip = clipState;
    lbStage.appendChild(clipState.video);
    startClip(clipState);
  }

  /** 暫停（按鈕、點影片、頁面切到背景都走這裡）。還在等照片、還沒開始播的時候沒有 pause 事件可以等，直接回到可以按播放的狀態 */
  function pauseClip(clipState) {
    if (clipState.waiting) { clipState.waiting = false; setClipPhase(clipState, 'paused'); return; }
    clipState.video.pause();   // 之後由 pause 事件把狀態改成 paused
  }

  // 連按兩下（或連點兩下）打開放大檢視時，第二下會落在剛出現的東西上：暗色區域、影片或播放鈕。那一下不算，
  // 不然一打開就關掉、或一開始播就暫停。
  // 只看打開之後的第一次點按，而且要在打開時點的位置附近（20px 以內），才算同一次連按：
  // 滑鼠連按的第二下（detail 是連按的次數），或剛打開 0.4 秒內的點按（觸控的連點，detail 多半是 1）。
  // 在別的位置按播放、暫停或關閉，之後在播放鈕上連著按，以及鍵盤按出來的 click（detail 是 0），都照常處理
  function isOpeningRepeat(e) {
    var point = state.openedPoint;
    state.openedPoint = null;
    if (!point || !e || !(e.detail > 0)) { return false; }
    var t = nowMs();
    return (e.detail > 1 || (!!t && t - state.openedAt < 400)) && Math.abs(e.clientX - point.x) <= 20 && Math.abs(e.clientY - point.y) <= 20;
  }

  function toggleClip(e) {
    if (isOpeningRepeat(e)) { return; }
    var clipState = state.clip;
    if (clipState && clipState.item === currentItem() && (clipState.phase === 'loading' || clipState.phase === 'playing')) {
      pauseClip(clipState);
      return;
    }
    playClip();
  }

  /** 離開那張照片或關閉放大檢視：停止播放，拿掉來源並 load()，讓瀏覽器停止下載，再把 <video> 移走 */
  function releaseClip() {
    var clipState = state.clip;
    if (!clipState) { return; }
    state.clip = null;
    var video = clipState.video;
    keepFocusInside(video);
    try { video.pause(); } catch (e) { /* 忽略 */ }
    video.removeAttribute('src');
    try { video.load(); } catch (e2) { /* 忽略 */ }
    if (video.parentNode) { video.parentNode.removeChild(video); }
    announceClip('');
    renderClipControl();
  }

  function showPhoto(groupIndex, index) {
    var group = GROUPS[groupIndex];
    var total = group ? group.items.length : 0;
    if (!total || !lbImg) { return; }
    index = ((index % total) + total) % total;   // 在同一組內循環
    releaseClip();   // 換照片：正在播的短片先停掉、拿掉
    state.photoGroup = groupIndex;
    state.photoIndex = index;
    var item = group.items[index];
    var photo = item.photo;
    // 播放鈕那一列：換到沒有短片的照片時會收起來。焦點如果正在那顆按鈕上，先移回放大檢視本身，方向鍵才繼續有效
    if (clipBox && !hasClip(photo) && clipBox.contains(doc.activeElement) && lightbox) { lightbox.focus(); }
    renderClipControl();
    applyWebpSource(qs('#lightbox-source'), photo, sizesLightbox(photo));
    var sameStill = lbImg.getAttribute('src') === photo.src;
    if (!sameStill) { lbImg.setAttribute('src', photo.src); }
    // 「照片載不到」的記號（見 onStillSettled）：換了照片就先拿掉，等新的結果；同一張再打開時不會再有載入的事件，照它目前的狀態補上
    if (lightbox) { lightbox.classList.toggle('still-failed', sameStill && lbImg.complete && !(lbImg.naturalWidth > 0)); }
    if (photo.width) { lbImg.setAttribute('width', photo.width); }
    if (photo.height) { lbImg.setAttribute('height', photo.height); }
    lbImg.setAttribute('alt', photoAlt(photo));
    renderCaption();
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

  function openLightbox(groupIndex, index, trigger, e) {
    if (!lightbox) { return; }
    state.lastFocus = trigger || doc.activeElement;
    state.openedAt = nowMs();
    state.openedPoint = e && e.detail > 0 ? { x: e.clientX, y: e.clientY } : null;   // 用滑鼠或觸控打開時記下位置（見 isOpeningRepeat）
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
    // 原生 <dialog> 的 close 事件是晚一步才到的：關閉之後馬上又打開的話，這個事件到的時候放大檢視已經是新的那一次了。
    // 這時什麼都不做（上一次的短片在重新打開、換照片時已經拿掉），不然會把新的影片、捲動鎖定與焦點都清掉
    if (lightbox && (lightbox.open || state.fallbackOpen)) { return; }
    releaseClip();   // 關閉（含 Esc）：短片停止播放並拿掉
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
    // 收起來的播放鈕（這張照片沒有短片時那一列是 hidden）不算在內
    var focusables = qsa('button, [href], [tabindex]:not([tabindex="-1"])', lightbox).filter(function (n) { return !n.disabled && !n.closest('[hidden]'); });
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

    // 短片：播放鈕；視窗大小或照片的大小改變時重新量影片的框；頁面被切到背景時暫停，離開頁面時拿掉
    if (clipBtn) { clipBtn.addEventListener('click', toggleClip); }
    window.addEventListener('resize', sizeClipVideo);
    if (typeof window.ResizeObserver === 'function' && lbImg) { new window.ResizeObserver(sizeClipVideo).observe(lbImg); }
    // 照片比影片晚到（或載不到）時：照片一有結果就把影片的框對齊，還在等的短片也從這裡開始播
    if (lbImg) { lbImg.addEventListener('load', onStillSettled); lbImg.addEventListener('error', onStillSettled); }
    doc.addEventListener('visibilitychange', function () {
      var clipState = state.clip;
      if (doc.hidden && clipState && (clipState.phase === 'loading' || clipState.phase === 'playing')) { pauseClip(clipState); }
    });
    window.addEventListener('pagehide', releaseClip);

    lightbox.addEventListener('keydown', function (e) {
      // 按住 Enter 不放時，重複送出的那幾下不算：從小標下的按鈕進來時焦點已經在播放鈕上，不擋的話會一直暫停又播放
      if (e.repeat && e.key === 'Enter' && e.target === clipBtn) { e.preventDefault(); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); stepPhoto(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); stepPhoto(-1); }
      else if (e.key === 'Escape' && state.fallbackOpen) { e.preventDefault(); closeLightbox(); }
      else if (e.key === 'Tab') { trapFocus(e); }   // Tab 在燈箱內循環，不會跑到瀏覽器介面
    });

    // 點在照片以外的暗色區域就關閉
    var stage = qs('#lightbox-stage');
    lightbox.addEventListener('click', function (e) {
      if (isOpeningRepeat(e)) { return; }   // 連按兩下打開時的第二下不算（見 isOpeningRepeat）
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
    renderClipControl();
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
