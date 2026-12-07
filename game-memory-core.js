/* =====================================================================
   game-memory-core.js — 「写真の絵合わせ／照片配對」的純邏輯。
   洗牌、翻牌的狀態機、回合與配對的計數、完成判定都在這裡；
   不碰 DOM、不用計時器、不讀寫任何儲存空間（那些在 game-memory.js）。
   瀏覽器裡會掛在 window.AyakaMemoryCore；在 Node 裡可以 require() 來測試。

   一局的流程（game.phase）：
     'idle'     沒有翻開中的牌，等第一張
     'one'      翻開了一張，等第二張
     'mismatch' 翻開的兩張不同：停在這裡，直到畫面那邊呼叫 resolveMismatch() 把它們翻回去
     'done'     全部配對完成
   每張牌的 state：'down'（背面）、'up'（翻開、還沒配對）、'matched'（已配對）。
   ===================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AyakaMemoryCore = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * Fisher–Yates 洗牌：回傳新的陣列，不改動原本的。
   * @param {Array} list
   * @param {function():number} [random]  回傳 0 以上、小於 1 的數（預設 Math.random；測試時可以換成固定的序列）
   */
  function shuffle(list, random) {
    var rnd = typeof random === 'function' ? random : Math.random;
    var out = list.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var r = Number(rnd());
      if (!(r >= 0 && r < 1)) { r = 0; }            // 亂數來源給了奇怪的值時不讓索引跑出範圍
      var j = Math.floor(r * (i + 1));
      var tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  /** 每個代號各兩張，洗好的一副牌（代號的陣列）。代號不可以重複。 */
  function createDeck(ids, random) {
    if (!Array.isArray(ids) || ids.length < 1) { throw new Error('memory: ids must be a non-empty array'); }
    var seen = {};
    var doubled = [];
    ids.forEach(function (id) {
      var key = String(id);
      if (Object.prototype.hasOwnProperty.call(seen, key)) { throw new Error('memory: duplicate id ' + key); }
      seen[key] = true;
      doubled.push(id, id);
    });
    return shuffle(doubled, random);
  }

  /** 開始新的一局。 */
  function createGame(ids, random) {
    var deck = createDeck(ids, random);
    return {
      cards: deck.map(function (id) { return { id: id, state: 'down' }; }),
      phase: 'idle',
      open: [],            // 目前翻開、還沒配對的牌的位置（最多兩張）
      turns: 0,            // 回合數：翻開第二張時加一
      matched: 0,          // 已配對的組數
      total: ids.length    // 總組數
    };
  }

  function ignored(reason) { return { type: 'ignored', reason: reason }; }

  /**
   * 翻開第 index 張牌。回傳發生了什麼事：
   *   { type: 'first',    index }
   *   { type: 'match',    indices: [a, b], id, done }   done 為 true 表示這一組配完就全部完成
   *   { type: 'mismatch', indices: [a, b] }             之後要呼叫 resolveMismatch()
   *   { type: 'ignored',  reason }                      reason: 'done'｜'waiting'｜'range'｜'matched'｜'same'
   * 被忽略的輸入不會改動任何狀態。
   */
  function flip(game, index) {
    if (game.phase === 'done') { return ignored('done'); }
    if (game.phase === 'mismatch') { return ignored('waiting'); }
    if (typeof index !== 'number' || index % 1 !== 0 || index < 0 || index >= game.cards.length) { return ignored('range'); }
    var card = game.cards[index];
    if (card.state === 'matched') { return ignored('matched'); }
    if (card.state === 'up') { return ignored('same'); }

    card.state = 'up';
    if (game.phase === 'idle') {
      game.open = [index];
      game.phase = 'one';
      return { type: 'first', index: index };
    }

    // 第二張
    var firstIndex = game.open[0];
    var first = game.cards[firstIndex];
    game.turns += 1;
    if (first.id === card.id) {
      first.state = 'matched';
      card.state = 'matched';
      game.open = [];
      game.matched += 1;
      game.phase = game.matched === game.total ? 'done' : 'idle';
      return { type: 'match', indices: [firstIndex, index], id: card.id, done: game.phase === 'done' };
    }
    game.open = [firstIndex, index];
    game.phase = 'mismatch';
    return { type: 'mismatch', indices: [firstIndex, index] };
  }

  /**
   * 把錯配的兩張翻回去（畫面那邊在停留時間結束後呼叫）。
   * 不在等待中時什麼都不做，所以上一局留下來的計時器就算沒清掉也弄不壞新的一局。
   */
  function resolveMismatch(game) {
    if (game.phase !== 'mismatch') { return ignored('not-waiting'); }
    var indices = game.open.slice();
    indices.forEach(function (i) { game.cards[i].state = 'down'; });
    game.open = [];
    game.phase = 'idle';
    return { type: 'hidden', indices: indices };
  }

  function isComplete(game) { return game.phase === 'done'; }

  return {
    shuffle: shuffle,
    createDeck: createDeck,
    createGame: createGame,
    flip: flip,
    resolveMismatch: resolveMismatch,
    isComplete: isComplete
  };
}));
