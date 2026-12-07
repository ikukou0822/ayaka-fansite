/* =====================================================================
   game-memory.js — 「写真の絵合わせ／照片配對」的畫面：牌、狀態、播報、計時器、鍵盤操作、照片的載入。
   規則與狀態都在 game-memory-core.js（純邏輯）；這裡只負責把它的結果畫出來。
   - 只用 textContent / createElement / setAttribute 建立畫面，不用 innerHTML
   - 背面朝上的牌，畫面與 DOM 裡都沒有它是哪張照片的線索：照片的 <picture> 平常不放進頁面，
     翻開時才接上去、翻回去之後就拿掉；牌的名稱（aria-label）在翻開之前只有「第幾張」
   - 不儲存任何遊玩紀錄，沒有計時、分數、音效
   ===================================================================== */
(function () {
  'use strict';

  var Games = window.AyakaGames;
  var Core = window.AyakaMemoryCore;
  if (!Games || !Core) { return; }

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var FLIP_MS = 450;                  // 翻牌動畫的長度，和 games.css 的 --g-flip 相同
  var PHOTO_RE = /^photos\/ayaka-\d{2}\.jpg$/;   // 只接受活動照片（不用視訊回憶 call-*）
  // 牌的顯示寬度：1000px 以上約 140px，560px 以上四欄（最寬約 170px），手機三欄（最寬約 140px）
  var SIZES = '(min-width: 1000px) 140px, (min-width: 560px) min(22vw, 170px), min(30vw, 140px)';

  /** 用 <use> 取用 games.html 裡定義的圖樣（牌背的花、進度的小花） */
  function sprite(id, className) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', className);
    svg.setAttribute('viewBox', id === 'game-back' ? '0 0 80 100' : '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '#' + id);
    svg.appendChild(use);
    return svg;
  }

  Games.register('memory', function (section, ctx) {
    var DATA = ctx.data;
    var conf = (DATA.games && DATA.games.memory) || {};
    var el = ctx.el;

    // 照片：data.js 的 games.memory.photos（src）→ 相簿 photos 裡的那一筆（說明文字沿用相簿的）
    var seen = {};
    var photos = (conf.photos || []).map(function (src) {
      if (!PHOTO_RE.test(String(src)) || seen[src]) { return null; }
      seen[src] = true;
      return (DATA.photos || []).filter(function (p) { return p.src === src; })[0] || null;
    }).filter(Boolean);
    if (photos.length < 2) { throw new Error('memory: not enough photos'); }
    var ids = photos.map(function (photo, i) { return i; });

    var mismatchMs = Number(conf.mismatchMs);
    if (!(mismatchMs >= 300 && mismatchMs <= 5000)) { mismatchMs = 1000; }

    var board = section.querySelector('#memory-board');
    var statusBox = section.querySelector('#memory-status');
    var bloomsBox = section.querySelector('#memory-blooms');
    var pairsEl = section.querySelector('#memory-pairs');
    var turnsEl = section.querySelector('#memory-turns');
    var doneBox = section.querySelector('#memory-done');
    var doneTurnsEl = section.querySelector('#memory-done-turns');
    var restartBtn = section.querySelector('#memory-restart');
    var errorBox = section.querySelector('#memory-error');
    var retryBtn = section.querySelector('#memory-retry');
    var live = section.querySelector('#memory-live');
    if (!board || !statusBox || !restartBtn || !live) { throw new Error('memory: markup missing'); }

    var game = null;
    var cards = [];            // 和 game.cards 同順序：{ btn, face, fallback, picture, img, failed, hideTimer, bloom }
    var blooms = [];
    var mismatchTimer = null;
    var doneTimer = null;
    var lastSay = null;        // 最近一次播報（切換語言時用新的語言重寫一次）

    function reducedMotion() {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
    function caption(index) { return ctx.photoAlt(photos[game.cards[index].id]); }

    /* ---------- 計時器：全部記在這裡，重新開始時一次清掉 ---------- */
    function clearTimers() {
      if (mismatchTimer !== null) { window.clearTimeout(mismatchTimer); mismatchTimer = null; }
      if (doneTimer !== null) { window.clearTimeout(doneTimer); doneTimer = null; }
      cards.forEach(function (card) {
        if (card.hideTimer !== null) { window.clearTimeout(card.hideTimer); card.hideTimer = null; }
      });
    }

    /* ---------- 照片 ----------
       每張牌有自己的 <picture>（WebP 加 JPEG 備用，和首頁相簿同樣的作法），建立後就開始載入，但不放進頁面；
       載入失敗時記下來，出現「重新載入」。 */
    function buildPicture(card, photo) {
      var picture = el('picture');
      if (DATA.site.webp) {
        var stem = String(photo.src).replace(/\.jpe?g$/i, '');
        var source = el('source');
        source.setAttribute('type', 'image/webp');
        source.setAttribute('srcset', stem + '-480.webp 480w, ' + stem + '-800.webp 800w');
        source.setAttribute('sizes', SIZES);
        picture.appendChild(source);
      }
      var img = el('img', 'memory-card__img');
      img.setAttribute('alt', '');            // 牌的名稱已經寫在按鈕的 aria-label
      img.setAttribute('decoding', 'async');
      img.setAttribute('draggable', 'false');
      if (photo.width) { img.setAttribute('width', photo.width); }
      if (photo.height) { img.setAttribute('height', photo.height); }
      img.addEventListener('load', function () {
        if (card.img !== img) { return; }
        card.failed = false;
        syncFailed(card);
        refreshError();
      });
      img.addEventListener('error', function () {
        if (card.img !== img) { return; }
        card.failed = true;
        syncFailed(card);
        refreshError();
      });
      picture.appendChild(img);
      card.picture = picture;
      card.img = img;
      card.failed = false;
      img.setAttribute('src', photo.src);     // 最後才設定：這時 <source> 已經在 <picture> 裡
    }
    /** 載入失敗的記號只放在翻開的牌上：背面朝上時，DOM 裡看不出哪兩張是同一張（失敗的）照片 */
    function syncFailed(card) {
      card.face.classList.toggle('is-failed', card.failed && card.btn.classList.contains('is-up'));
    }
    function refreshError() {
      if (!errorBox) { return; }
      var failed = cards.some(function (card) { return card.failed; });
      if (errorBox.hidden === !failed) { return; }
      errorBox.hidden = !failed;
    }
    /** 只重新載入失敗的照片；遊戲的狀態（牌的順序、翻開的牌、回合數）完全不動 */
    function retryImages() {
      cards.forEach(function (card, index) {
        if (!card.failed) { return; }
        var attached = card.picture.parentNode === card.face;
        if (attached) { card.face.removeChild(card.picture); }
        buildPicture(card, photos[game.cards[index].id]);
        syncFailed(card);
        if (attached) { card.face.insertBefore(card.picture, card.fallback); }
      });
      refreshError();
      // 按鈕會跟著那一行說明一起消失，焦點移到第一張牌，鍵盤操作才不會中斷
      if (cards[0] && errorBox && errorBox.hidden) { cards[0].btn.focus({ preventScroll: true }); }
    }

    /* ---------- 牌的畫面 ---------- */
    function labelCard(index) {
      var card = cards[index];
      var st = game.cards[index].state;
      var params = { n: index + 1, caption: st === 'down' ? '' : caption(index) };
      var key = st === 'matched' ? 'memoryCardMatched' : (st === 'up' ? 'memoryCardUp' : 'memoryCardDown');
      card.btn.setAttribute('aria-label', ctx.fill(ctx.ui(key), params));
      card.fallback.textContent = st === 'down' ? '' : params.caption;
    }
    function showFace(index) {
      var card = cards[index];
      if (card.hideTimer !== null) { window.clearTimeout(card.hideTimer); card.hideTimer = null; }
      if (card.picture.parentNode !== card.face) { card.face.insertBefore(card.picture, card.fallback); }
      card.btn.classList.add('is-up');
      syncFailed(card);
      labelCard(index);
    }
    function hideFace(index) {
      var card = cards[index];
      card.btn.classList.remove('is-up');
      labelCard(index);
      var detach = function () {
        card.hideTimer = null;
        if (card.picture.parentNode === card.face) { card.face.removeChild(card.picture); }
        syncFailed(card);
      };
      if (card.hideTimer !== null) { window.clearTimeout(card.hideTimer); card.hideTimer = null; }
      // 翻回背面之後才把照片拿掉（沒有翻轉動畫時馬上拿掉）
      if (reducedMotion()) { detach(); } else { card.hideTimer = window.setTimeout(detach, FLIP_MS + 60); }
    }
    function markMatched(index, bloom) {
      var card = cards[index];
      card.bloom = bloom;
      card.btn.classList.add('is-matched', 'is-bloom-' + bloom);
      card.btn.setAttribute('aria-disabled', 'true');
      card.btn.appendChild(sprite('game-bloom', 'memory-card__badge'));
      labelCard(index);
    }

    /* ---------- 狀態與播報 ---------- */
    function renderStatus() {
      var done = Core.isComplete(game);
      if (pairsEl) { pairsEl.textContent = ctx.fill(ctx.ui('memoryPairsValue'), { matched: game.matched, total: game.total }); }
      if (turnsEl) { turnsEl.textContent = String(game.turns); }
      if (doneTurnsEl) { doneTurnsEl.textContent = ctx.fill(ctx.ui('memoryDoneTurns'), { turns: game.turns }); }
      blooms.forEach(function (bloom, i) { bloom.classList.toggle('is-on', i < game.matched); });
      statusBox.classList.toggle('is-done', done);
      if (doneBox) { doneBox.hidden = !done; }
      // 完成後焦點會移到「再玩一次」：把完成訊息掛成按鈕的描述，螢幕閱讀器在那裡也聽得到
      if (done && doneBox) { restartBtn.setAttribute('aria-describedby', doneBox.id); } else { restartBtn.removeAttribute('aria-describedby'); }
    }
    function say(build) {
      lastSay = build;
      live.textContent = build ? build() : '';
    }

    /* ---------- 翻牌 ---------- */
    function onFlip(index) {
      var result = Core.flip(game, index);
      if (result.type === 'ignored') { return; }   // 等待翻回的期間、重複點同一張、已配對的牌：什麼都不做

      if (result.type === 'first') {
        showFace(index);
        say(function () { return ctx.fill(ctx.ui('memorySayFirst'), { caption: caption(index) }); });
        return;
      }

      showFace(index);
      if (result.type === 'match') {
        var bloom = ((game.matched - 1) % 6) + 1;
        result.indices.forEach(function (i) { markMatched(i, bloom); });
        renderStatus();
        if (result.done) {
          say(function () {
            return ctx.fill(ctx.ui('memorySayDone'), {
              caption: caption(index),
              done: ctx.ui('memoryDone'),
              turns: ctx.fill(ctx.ui('memoryDoneTurns'), { turns: game.turns })
            });
          });
          // 等最後一張翻完，再把完成訊息帶進畫面、焦點移到「再玩一次」（原本在牌上的鍵盤焦點才不用往回按十幾次 Tab）
          doneTimer = window.setTimeout(function () {
            doneTimer = null;
            var onBoard = board.contains(document.activeElement);
            if (onBoard) { restartBtn.focus({ preventScroll: true }); }
            if (statusBox.scrollIntoView) { statusBox.scrollIntoView({ block: 'nearest' }); }
          }, reducedMotion() ? 0 : FLIP_MS + 150);
        } else {
          say(function () {
            return ctx.fill(ctx.ui('memorySayMatch'), { caption: caption(index), matched: game.matched, total: game.total });
          });
        }
        return;
      }

      // 不同的兩張：停留一下（減少動態效果時也一樣停留），再翻回去
      renderStatus();
      say(function () { return ctx.fill(ctx.ui('memorySayMiss'), { caption: caption(index) }); });
      mismatchTimer = window.setTimeout(function () {
        mismatchTimer = null;
        var back = Core.resolveMismatch(game);
        if (back.type === 'hidden') { back.indices.forEach(hideFace); }
      }, mismatchMs);
    }

    /* ---------- 開始新的一局：清掉計時器、重新洗牌、重畫所有的牌 ---------- */
    function newGame(announce) {
      clearTimers();
      game = Core.createGame(ids);
      ctx.clear(board);
      cards = game.cards.map(function (unused, index) {
        var cell = el('li', 'memory-board__cell');
        var btn = el('button', 'memory-card');
        btn.type = 'button';
        var inner = el('span', 'memory-card__inner');
        var back = el('span', 'memory-card__back');
        back.appendChild(sprite('game-back', 'memory-card__art'));
        var face = el('span', 'memory-card__face');
        var fallback = el('span', 'memory-card__fallback');
        face.appendChild(fallback);
        inner.appendChild(back);
        inner.appendChild(face);
        btn.appendChild(inner);
        btn.addEventListener('click', function () { onFlip(index); });
        cell.appendChild(btn);
        board.appendChild(cell);
        var card = { btn: btn, face: face, fallback: fallback, picture: null, img: null, failed: false, hideTimer: null, bloom: 0 };
        buildPicture(card, photos[game.cards[index].id]);
        return card;
      });
      cards.forEach(function (card, index) { labelCard(index); });
      renderStatus();
      refreshError();
      say(announce ? function () { return ctx.ui('memorySayNew'); } : null);
    }

    /* ---------- 鍵盤：方向鍵在牌之間移動（Tab 也可以），Enter／Space 翻牌（按鈕本來的行為） ---------- */
    function columns() {
      if (!cards.length) { return 1; }
      var top = cards[0].btn.getBoundingClientRect().top;
      var n = 0;
      while (n < cards.length && Math.abs(cards[n].btn.getBoundingClientRect().top - top) < 2) { n++; }
      return Math.max(1, n);
    }
    board.addEventListener('keydown', function (event) {
      if (event.altKey || event.ctrlKey || event.metaKey) { return; }
      var current = -1;
      for (var i = 0; i < cards.length; i++) { if (cards[i].btn === event.target) { current = i; break; } }
      if (current === -1) { return; }
      var cols = columns();
      var next = current;
      switch (event.key) {
        case 'ArrowLeft': next = current - 1; break;
        case 'ArrowRight': next = current + 1; break;
        case 'ArrowUp': next = current - cols; break;
        case 'ArrowDown': next = current + cols; break;
        case 'Home': next = 0; break;
        case 'End': next = cards.length - 1; break;
        default: return;
      }
      event.preventDefault();   // 方向鍵不捲動頁面
      if (next < 0 || next >= cards.length) { return; }   // 到邊就停，不繞回另一頭
      cards[next].btn.focus();
    });

    restartBtn.addEventListener('click', function () { newGame(true); });
    if (retryBtn) { retryBtn.addEventListener('click', retryImages); }

    // 進度列的六朵花（裝飾；數字在旁邊）
    ctx.clear(bloomsBox);
    blooms = ids.map(function (unused, i) {
      var bloom = sprite('game-bloom', 'bloom bloom--' + ((i % 6) + 1));
      bloomsBox.appendChild(bloom);
      return bloom;
    });

    newGame(false);

    return {
      /** 切換語言：只換文字（牌的名稱、狀態、最近一次的播報），不重置、不重新洗牌 */
      setLang: function () {
        cards.forEach(function (card, index) { labelCard(index); });
        renderStatus();
        if (lastSay) { live.textContent = lastSay(); }
      }
    };
  });
}());
