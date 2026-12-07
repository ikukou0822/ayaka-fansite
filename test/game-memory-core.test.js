// 「写真の絵合わせ／照片配對」的純邏輯（game-memory-core.js）：node --test
// 洗牌、翻牌的狀態機、回合與配對的計數、完成判定、重新開始。這個模組不碰 DOM、不用計時器。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const Core = require(path.join(__dirname, '..', 'game-memory-core.js'));
const IDS = ['a', 'b', 'c', 'd', 'e', 'f'];

/** 可以重現的亂數（mulberry32）：同一個種子每次都給同樣的序列 */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** 一局裡某個代號的兩個位置 */
function positions(game, id) {
  return game.cards.map((card, i) => (card.id === id ? i : -1)).filter((i) => i !== -1);
}
/** 找兩張不同照片的牌 */
function mismatchPair(game) {
  const first = game.cards.findIndex((card) => card.state === 'down');
  const second = game.cards.findIndex((card, i) => i !== first && card.state === 'down' && card.id !== game.cards[first].id);
  return [first, second];
}
function snapshot(game) { return JSON.parse(JSON.stringify(game)); }

test('瀏覽器用的全域物件與 Node 的 module.exports 是同一組函式', () => {
  for (const name of ['shuffle', 'createDeck', 'createGame', 'flip', 'resolveMismatch', 'isComplete']) {
    assert.equal(typeof Core[name], 'function', name);
  }
  const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'game-memory-core.js'), 'utf8');
  assert.match(src, /root\.AyakaMemoryCore = factory\(\)/);
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');   // 去掉註解再檢查
  assert.doesNotMatch(code, /document|window\.|setTimeout|setInterval|localStorage|Date\.now/, '純邏輯不碰 DOM、計時器、儲存空間');
});

test('一副牌：每張照片恰好兩張，共 12 張', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const deck = Core.createDeck(IDS, seeded(seed));
    assert.equal(deck.length, 12);
    for (const id of IDS) { assert.equal(deck.filter((x) => x === id).length, 2, `${id} 應該恰好兩張（seed ${seed}）`); }
  }
  assert.throws(() => Core.createDeck(['a', 'a', 'b']), /duplicate/);
  assert.throws(() => Core.createDeck([]), /non-empty/);
});

test('洗牌（Fisher–Yates）：結果是原本內容的排列，不改動原陣列', () => {
  const input = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const copy = input.slice();
  for (let seed = 1; seed <= 50; seed++) {
    const out = Core.shuffle(input, seeded(seed));
    assert.deepEqual(input, copy, '原陣列不可以被改動');
    assert.notEqual(out, input);
    assert.deepEqual(out.slice().sort((a, b) => a - b), copy);
  }
});

test('洗牌：注入同樣的亂數，結果固定；不同的亂數，結果不同', () => {
  const a = Core.createDeck(IDS, seeded(20260823));
  const b = Core.createDeck(IDS, seeded(20260823));
  const c = Core.createDeck(IDS, seeded(7));
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  // 亂數永遠回傳 0：Fisher–Yates 每一步都和第 0 個交換，結果可以手算
  assert.deepEqual(Core.shuffle([1, 2, 3, 4], () => 0), [2, 3, 4, 1]);
  // 亂數永遠接近 1：每一步都和自己交換，順序不變
  assert.deepEqual(Core.shuffle([1, 2, 3, 4], () => 0.999999), [1, 2, 3, 4]);
  // 亂數來源壞掉（回傳 1、NaN、負數）時索引也不會跑出範圍
  for (const bad of [() => 1, () => NaN, () => -0.5, () => Infinity]) {
    assert.deepEqual(Core.shuffle([1, 2, 3, 4], bad).sort(), [1, 2, 3, 4]);
  }
});

test('洗牌：每個位置出現每個值的機會大致相等（沒有偏向）', () => {
  const rnd = seeded(12345);
  const counts = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const N = 30000;
  for (let i = 0; i < N; i++) {
    Core.shuffle([0, 1, 2], rnd).forEach((value, pos) => { counts[pos][value]++; });
  }
  for (const row of counts) { for (const n of row) { assert.ok(Math.abs(n / N - 1 / 3) < 0.02, `偏差太大：${n / N}`); } }
});

test('沒有注入亂數時用 Math.random，連續兩局的順序不同', () => {
  const decks = new Set();
  for (let i = 0; i < 20; i++) { decks.add(Core.createGame(IDS).cards.map((c) => c.id).join('')); }
  assert.ok(decks.size >= 19, '20 局幾乎都應該不一樣：' + decks.size);
});

test('新的一局：12 張都是背面，0 回合、0 組', () => {
  const game = Core.createGame(IDS, seeded(1));
  assert.equal(game.cards.length, 12);
  assert.ok(game.cards.every((card) => card.state === 'down'));
  assert.deepEqual([game.phase, game.turns, game.matched, game.total, game.open], ['idle', 0, 0, 6, []]);
  assert.equal(Core.isComplete(game), false);
});

test('第一張：翻開、等第二張，回合數還不增加', () => {
  const game = Core.createGame(IDS, seeded(2));
  assert.deepEqual(Core.flip(game, 3), { type: 'first', index: 3 });
  assert.equal(game.cards[3].state, 'up');
  assert.deepEqual([game.phase, game.turns, game.matched, game.open], ['one', 0, 0, [3]]);
});

test('第二張相同：配對成功，兩張保持翻開並標記已配對，回合 +1、組數 +1', () => {
  const game = Core.createGame(IDS, seeded(3));
  const [a, b] = positions(game, 'c');
  Core.flip(game, a);
  assert.deepEqual(Core.flip(game, b), { type: 'match', indices: [a, b], id: 'c', done: false });
  assert.equal(game.cards[a].state, 'matched');
  assert.equal(game.cards[b].state, 'matched');
  assert.deepEqual([game.phase, game.turns, game.matched, game.open], ['idle', 1, 1, []]);
});

test('第二張不同：錯配，兩張先停在翻開的狀態；resolveMismatch 之後才翻回去', () => {
  const game = Core.createGame(IDS, seeded(4));
  const [a, b] = mismatchPair(game);
  Core.flip(game, a);
  assert.deepEqual(Core.flip(game, b), { type: 'mismatch', indices: [a, b] });
  assert.deepEqual([game.cards[a].state, game.cards[b].state], ['up', 'up']);
  assert.deepEqual([game.phase, game.turns, game.matched, game.open], ['mismatch', 1, 0, [a, b]]);

  assert.deepEqual(Core.resolveMismatch(game), { type: 'hidden', indices: [a, b] });
  assert.deepEqual([game.cards[a].state, game.cards[b].state], ['down', 'down']);
  assert.deepEqual([game.phase, game.turns, game.matched, game.open], ['idle', 1, 0, []]);
  // 翻回去之後可以照常繼續
  assert.equal(Core.flip(game, a).type, 'first');
});

test('等待翻回的期間：點第三張、點翻開中的牌、點已配對的牌，全部被忽略，狀態完全不變', () => {
  const game = Core.createGame(IDS, seeded(5));
  const [m1, m2] = positions(game, game.cards[0].id);
  Core.flip(game, m1); Core.flip(game, m2);            // 先配成一組
  const [a, b] = mismatchPair(game);
  Core.flip(game, a); Core.flip(game, b);              // 再錯配
  const before = snapshot(game);
  const third = game.cards.findIndex((card, i) => card.state === 'down' && i !== a && i !== b);
  for (const index of [third, a, b, m1, m2, 0, 11]) {
    assert.deepEqual(Core.flip(game, index), { type: 'ignored', reason: 'waiting' }, `index ${index}`);
  }
  assert.deepEqual(snapshot(game), before);
});

test('重複點同一張（快速連點）：第二下被忽略，不會自己和自己配對，回合數不變', () => {
  const game = Core.createGame(IDS, seeded(6));
  Core.flip(game, 5);
  const before = snapshot(game);
  for (let i = 0; i < 10; i++) { assert.deepEqual(Core.flip(game, 5), { type: 'ignored', reason: 'same' }); }
  assert.deepEqual(snapshot(game), before);
  assert.equal(game.turns, 0);
});

test('點已配對的牌、範圍外或奇怪的位置：被忽略，狀態不變', () => {
  const game = Core.createGame(IDS, seeded(7));
  const [a, b] = positions(game, 'a');
  Core.flip(game, a); Core.flip(game, b);
  const before = snapshot(game);
  assert.deepEqual(Core.flip(game, a), { type: 'ignored', reason: 'matched' });
  for (const bad of [-1, 12, 99, 1.5, NaN, '3', null, undefined]) {
    assert.deepEqual(Core.flip(game, bad), { type: 'ignored', reason: 'range' }, String(bad));
  }
  assert.deepEqual(snapshot(game), before);
  // 翻開一張之後點已配對的牌，也不會被當成第二張
  const c = game.cards.findIndex((card) => card.state === 'down');
  Core.flip(game, c);
  assert.deepEqual(Core.flip(game, b), { type: 'ignored', reason: 'matched' });
  assert.deepEqual([game.phase, game.turns], ['one', 1]);
});

test('不在等待中時呼叫 resolveMismatch（例如上一局留下的計時器）：什麼都不做', () => {
  const game = Core.createGame(IDS, seeded(8));
  assert.deepEqual(Core.resolveMismatch(game), { type: 'ignored', reason: 'not-waiting' });
  Core.flip(game, 0);
  const before = snapshot(game);
  assert.deepEqual(Core.resolveMismatch(game), { type: 'ignored', reason: 'not-waiting' });
  assert.deepEqual(snapshot(game), before, '翻開一張時不可以被翻回去');
});

test('完成判定：六組都配完才算完成；最後一組回傳 done，之後的輸入都被忽略', () => {
  const game = Core.createGame(IDS, seeded(9));
  IDS.forEach((id, n) => {
    const [a, b] = positions(game, id);
    Core.flip(game, a);
    assert.equal(Core.isComplete(game), false);
    const result = Core.flip(game, b);
    assert.equal(result.type, 'match');
    assert.equal(result.done, n === IDS.length - 1);
    assert.equal(Core.isComplete(game), n === IDS.length - 1);
  });
  assert.deepEqual([game.phase, game.turns, game.matched], ['done', 6, 6]);
  assert.ok(game.cards.every((card) => card.state === 'matched'));
  const before = snapshot(game);
  assert.deepEqual(Core.flip(game, 0), { type: 'ignored', reason: 'done' });
  assert.deepEqual(Core.resolveMismatch(game), { type: 'ignored', reason: 'not-waiting' });
  assert.deepEqual(snapshot(game), before);
});

test('回合數：每翻開兩張算一回合（錯配也算）', () => {
  const game = Core.createGame(IDS, seeded(10));
  for (let n = 1; n <= 3; n++) {
    const [a, b] = mismatchPair(game);
    Core.flip(game, a); Core.flip(game, b);
    assert.equal(game.turns, n);
    Core.resolveMismatch(game);
  }
  const [a, b] = positions(game, 'e');
  Core.flip(game, a); Core.flip(game, b);
  assert.deepEqual([game.turns, game.matched], [4, 1]);
});

test('亂點也弄不壞：隨機輸入一萬次，計數與牌的狀態始終一致', () => {
  const rnd = seeded(424242);
  let game = Core.createGame(IDS, rnd);
  let finished = 0;
  for (let step = 0; step < 10000; step++) {
    const r = rnd();
    if (r < 0.15) { Core.resolveMismatch(game); } else { Core.flip(game, Math.floor(rnd() * 14) - 1); }
    const up = game.cards.filter((c) => c.state === 'up').length;
    const matched = game.cards.filter((c) => c.state === 'matched').length;
    assert.equal(matched, game.matched * 2);
    assert.equal(up, { idle: 0, one: 1, mismatch: 2, done: 0 }[game.phase], `phase ${game.phase} 時翻開的張數`);
    assert.equal(game.open.length, up);
    for (const id of IDS) {
      const states = positions(game, id).map((i) => game.cards[i].state);
      assert.equal(states[0] === 'matched', states[1] === 'matched', '一組的兩張要一起變成已配對');
    }
    if (Core.isComplete(game)) { finished++; game = Core.createGame(IDS, rnd); }
  }
  assert.ok(finished >= 1, '隨機亂點也應該至少玩完一局');
});

test('重新開始：新的一局是全新的狀態，重新洗牌，舊的一局不受影響', () => {
  const rnd = seeded(11);
  const first = Core.createGame(IDS, rnd);
  const [a, b] = mismatchPair(first);
  Core.flip(first, a); Core.flip(first, b);          // 停在等待翻回
  const old = snapshot(first);

  const second = Core.createGame(IDS, rnd);           // 重新開始
  assert.notEqual(second, first);
  assert.ok(second.cards.every((card) => card.state === 'down'));
  assert.deepEqual([second.phase, second.turns, second.matched, second.open], ['idle', 0, 0, []]);
  assert.notDeepEqual(second.cards.map((c) => c.id), first.cards.map((c) => c.id), '應該重新洗牌');
  // 上一局還沒執行的「翻回去」就算跑到新的一局身上，也不會動到任何牌
  Core.flip(second, 0);
  assert.deepEqual(Core.resolveMismatch(second), { type: 'ignored', reason: 'not-waiting' });
  assert.equal(second.cards[0].state, 'up');
  assert.deepEqual(snapshot(first), old);
});
