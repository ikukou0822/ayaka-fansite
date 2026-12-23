// 短片的結構檢查（scripts/mp4-check.js）本身的測試：node --test
// 這支檢查決定一支短片能不能公開，所以這裡看的不只是「好的檔案會通過」，更要看「不該公開的檔案過不了」，
// 以及檔案不管壞成什麼樣子，它都只回報問題、不會當掉。
// 做法有兩種：用程式組出一支最小的 MP4（畫面資料是假的，結構是真的），再把其中一處改壞；
// 以及把 photos/calls/ 裡真的短片讀進記憶體再改壞（不會寫回檔案）。
// 三支短片和資料是否相符（尺寸、長度、SHA-256…）由 test/clips.test.js 檢查。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { inspectMp4, readBoxes } = require('../scripts/mp4-check.js');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'photos', 'calls');
const CLIPS = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => f.endsWith('.mp4')).sort() : [];
const readClip = (name) => fs.readFileSync(path.join(DIR, name));

/* ---------- 組檔案用的小工具 ---------- */
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const hex = (text) => Buffer.from(text.replace(/\s+/g, ''), 'hex');
const box = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]); };
const full = (type, version, flags, ...parts) => box(type, Buffer.from([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...parts);
const IDENTITY = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];
const FTYP = box('ftyp', Buffer.from('mp42'), u32(1), Buffer.from('isommp41mp42'));

/** 把位元排成位元組。u(n, v) 寫 n 個位元；ue(v)、se(v) 是 Exp-Golomb（SPS、PPS 與 slice 的開頭都用這種寫法） */
function bitWriter() {
  const bits = [];
  const writer = {
    u(n, value) { for (let i = n - 1; i >= 0; i -= 1) { bits.push(Math.floor(value / 2 ** i) % 2); } return writer; },
    ue(value) { const zeros = Math.floor(Math.log2(value + 1)); return writer.u(zeros, 0).u(zeros + 1, value + 1); },
    se(value) { return writer.ue(value > 0 ? 2 * value - 1 : -2 * value); },
    /** 排成位元組，不足一個位元組的地方補 0。stop 為 true 時先加上結尾的停止位元（SPS、PPS 的結尾） */
    bytes(stop) {
      const all = stop ? bits.concat([1]) : bits.slice();
      while (all.length % 8) { all.push(0); }
      const out = Buffer.alloc(all.length / 8);
      all.forEach((bit, i) => { out[i >> 3] |= bit << (7 - (i & 7)); });
      return out;
    },
  };
  return writer;
}
/** 加上 emulation prevention：內容裡出現 00 00 後面接 00～03 時，中間插一個 03 */
function escapeRbsp(data) {
  const out = [];
  let zeros = 0;
  for (const value of data) {
    if (zeros >= 2 && value <= 3) { out.push(3); zeros = 0; }
    out.push(value);
    zeros = value === 0 ? zeros + 1 : 0;
  }
  return Buffer.from(out);
}

/**
 * 組一個 SPS。預設是 High profile、level 3.1、720×960（45×60 個 macroblock）、沒有裁切。
 * crop 的單位是 2 px（4:2:0 的寫法）；sar 是像素長寬比的編號；tail 是接在結尾之後的位元組。
 */
function makeSps(options = {}) {
  const s = { profile: 100, constraints: 0, level: 31, id: 0, chroma: 1, depth: 8, widthInMbs: 45, heightInMbs: 60, frameMbsOnly: 1, crop: null, sar: null, pocType: 2, tail: Buffer.alloc(0), ...options };
  const w = bitWriter();
  w.u(8, s.profile).u(8, s.constraints).u(8, s.level).ue(s.id);
  if (s.profile >= 100) { w.ue(s.chroma).ue(s.depth - 8).ue(s.depth - 8).u(1, 0).u(1, 0); }
  w.ue(0).ue(s.pocType);
  if (s.pocType === 0) { w.ue(2); }
  if (s.pocType === 1) { w.u(1, 0).se(0).se(0).ue(2).se(1).se(-1); }
  w.ue(1).u(1, 0).ue(s.widthInMbs - 1).ue(s.heightInMbs - 1).u(1, s.frameMbsOnly);
  if (!s.frameMbsOnly) { w.u(1, 0); }
  w.u(1, 1);
  if (s.crop) { w.u(1, 1).ue(s.crop.left || 0).ue(s.crop.right || 0).ue(s.crop.top || 0).ue(s.crop.bottom || 0); } else { w.u(1, 0); }
  if (s.sar == null) { w.u(1, 0); } else { w.u(1, 1).u(1, 1).u(8, s.sar).u(8, 0); }   // VUI 只寫像素長寬比，其餘八個旗標都是 0
  return Buffer.concat([Buffer.from([0x67]), escapeRbsp(w.bytes(true)), s.tail]);
}
function makePps(options = {}) {
  const p = { id: 0, spsId: 0, groups: 0, redundant: 0, tail: Buffer.alloc(0), ...options };
  const w = bitWriter();
  w.ue(p.id).ue(p.spsId).u(1, 1).u(1, 0).ue(p.groups).ue(0).ue(0).u(1, 0).u(2, 0).se(0).se(0).se(0).u(1, 1).u(1, 0).u(1, p.redundant);
  w.u(1, 1).u(1, 0).se(0);   // 8×8 transform、沒有 scaling matrix、第二個色度 QP 位移
  return Buffer.concat([Buffer.from([0x68]), escapeRbsp(w.bytes(true)), p.tail]);
}
/** avcC（解碼設定）。不指定時是「一組 SPS、一組 PPS、NAL 長度欄位 4 個位元組」，High profile 最後多四個位元組 */
function makeAvcC(sps, pps, options = {}) {
  const a = { lengthSize: 4, spsList: [sps], ppsList: [pps], head: Buffer.from([1, sps[1], sps[2], sps[3]]), trailer: sps[1] === 100 ? Buffer.from([0xfd, 0xf8, 0xf8, 0]) : Buffer.alloc(0), extra: Buffer.alloc(0), ...options };
  const sets = (list) => list.map((nal) => Buffer.concat([u16(nal.length), nal]));
  return box('avcC', a.head, Buffer.from([0xfc | (a.lengthSize - 1), 0xe0 | a.spsList.length]), ...sets(a.spsList), Buffer.from([a.ppsList.length]), ...sets(a.ppsList), a.trailer, a.extra);
}
/** 一個假的 slice：開頭三個欄位是真的（從第幾個 macroblock 開始、slice 的種類、用哪一組 PPS），後面是填充的位元組 */
function slice(options = {}) {
  const s = { idr: false, firstMb: 0, type: null, pps: 0, size: 24, header: null, ...options };
  const start = bitWriter().ue(s.firstMb).ue(s.type == null ? (s.idr ? 7 : 5) : s.type).ue(s.pps).bytes(false);
  return Buffer.concat([Buffer.from([s.header == null ? (s.idr ? 0x65 : 0x41) : s.header]), start, Buffer.alloc(s.size, 0xab)]);
}

/**
 * 組一支最小的 MP4。不給 options 時是一支會通過檢查的檔案；options 用來把其中一處改壞：
 *   frames、width、height、sps、pps、avcC：畫面與解碼設定
 *   samples(i)：第 i 格（從 0 數）裡的 NAL 單元；sync：stss 列的關鍵格（null＝不放 stss，每一格都是關鍵格）
 *   handler、compressor：兩個會留下文字的欄位
 *   change：{ 方塊名稱: (原本的方塊) => 換成的內容 }，可以換掉、放兩個或拿掉某一個方塊
 *   inMoov、inTrak、inMdia、inMinf、inStbl、inAvc1：多放進去的方塊；top：接在檔尾的方塊
 *   leftover：mdat 裡不屬於任何一格的位元組數；wide：mdat 用 64 位元的長度寫法；ftyp；moovFirst
 *   movieDuration、trackDuration、mediaDuration：mvhd、tkhd、mdhd 寫的長度
 */
function build(options = {}) {
  const o = {
    frames: 3, width: 720, height: 960, sps: makeSps(), pps: makePps(), avcC: null, samples: null, sync: [1],
    handler: 'VideoHandler\0', compressor: Buffer.alloc(32), change: {},
    inMoov: [], inTrak: [], inMdia: [], inMinf: [], inStbl: [], inAvc1: [], top: [],
    leftover: 0, wide: false, ftyp: FTYP, moovFirst: true, movieDuration: null, trackDuration: null, mediaDuration: null, ...options,
  };
  const n = o.frames;
  const put = (made) => { const change = o.change[made.toString('latin1', 4, 8)]; return change ? change(made) : made; };
  const samples = Array.from({ length: n }, (_, i) => {
    const nals = o.samples ? o.samples(i) : [slice({ idr: o.sync === null || o.sync.includes(i + 1), size: 20 + i })];
    return Buffer.concat(nals.map((nal) => Buffer.concat([u32(nal.length), nal])));
  });
  const movieDuration = o.movieDuration == null ? n * 20 : o.movieDuration;
  const entry = put(box('avc1', Buffer.alloc(6), u16(1), Buffer.alloc(16), u16(o.width), u16(o.height), u32(0x00480000), u32(0x00480000), u32(0), u16(1), o.compressor, u16(0x18), u16(0xffff),
    put(o.avcC || makeAvcC(o.sps, o.pps)), ...o.inAvc1));
  const moov = (offset) => {
    const stbl = put(box('stbl',
      put(full('stsd', 0, 0, u32(1), entry)),
      put(full('stts', 0, 0, ...(n ? [u32(1), u32(n), u32(1000)] : [u32(0)]))),
      ...(o.sync ? [put(full('stss', 0, 0, u32(o.sync.length), ...o.sync.map(u32)))] : []),
      put(full('stsc', 0, 0, ...(n ? [u32(1), u32(1), u32(n), u32(1)] : [u32(0)]))),
      put(full('stsz', 0, 0, u32(0), u32(n), ...samples.map((s) => u32(s.length)))),
      put(full('stco', 0, 0, ...(n ? [u32(1), u32(offset)] : [u32(0)]))),
      ...o.inStbl));
    const minf = put(box('minf', put(full('vmhd', 0, 1, Buffer.alloc(8))), put(box('dinf', put(full('dref', 0, 0, u32(1), full('url ', 0, 1))))), stbl, ...o.inMinf));
    const mdhd = put(full('mdhd', 0, 0, u32(0), u32(0), u32(30000), u32(o.mediaDuration == null ? n * 1000 : o.mediaDuration), u16(0x55c4), u16(0)));
    const hdlr = put(full('hdlr', 0, 0, u32(0), Buffer.from('vide'), Buffer.alloc(12), Buffer.from(o.handler, 'latin1')));
    const tkhd = put(full('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(o.trackDuration == null ? movieDuration : o.trackDuration), Buffer.alloc(16), Buffer.concat(IDENTITY.map(u32)), u32(o.width * 65536), u32(o.height * 65536)));
    const mvhd = put(full('mvhd', 0, 0, u32(0), u32(0), u32(600), u32(movieDuration), u32(0x00010000), u16(0x0100), Buffer.alloc(10), Buffer.concat(IDENTITY.map(u32)), Buffer.alloc(24), u32(2)));
    return put(box('moov', mvhd, put(box('trak', tkhd, put(box('mdia', mdhd, hdlr, minf, ...o.inMdia)), ...o.inTrak)), ...o.inMoov));
  };
  const data = Buffer.concat([...samples, Buffer.alloc(o.leftover, 0x11)]);
  const header = o.wide ? Buffer.concat([u32(1), Buffer.from('mdat'), u64(data.length + 16)]) : Buffer.concat([u32(data.length + 8), Buffer.from('mdat')]);
  const mdat = put(Buffer.concat([header, data]));
  if (!o.moovFirst) { return Buffer.concat([o.ftyp, mdat, moov(o.ftyp.length + header.length), ...o.top]); }
  return Buffer.concat([o.ftyp, moov(o.ftyp.length + moov(0).length + header.length), mdat, ...o.top]);
}

/* 改壞一個方塊的幾種方式（給 build 的 change 用） */
const twice = (made) => Buffer.concat([made, made]);                         // 同一個方塊放兩個
const drop = () => Buffer.alloc(0);                                          // 拿掉
const poke = (offset, bytes) => (made) => { const out = Buffer.from(made); Buffer.from(bytes).copy(out, offset); return out; };   // 改掉方塊裡某個位置的位元組（位置從方塊的開頭算）
const padded = (extra) => (made) => { const out = Buffer.concat([made, Buffer.from(extra)]); out.writeUInt32BE(out.length, 0); return out; };   // 方塊後面多塞幾個位元組（長度跟著改）

const problemsOf = (target) => inspectMp4(Buffer.isBuffer(target) ? target : build(target)).problems;
/** 這支檔案要通過 */
const accepts = (target, label) => assert.deepEqual(problemsOf(target), [], `${label}：應該通過`);
/** 這支檔案要被擋下來，而且原因裡有符合 pattern 的一條 */
const rejects = (target, pattern, label) => {
  const list = problemsOf(target);
  assert.ok(list.some((p) => pattern.test(p)), `${label} 沒有被認出來（得到：${list.join('｜') || '沒有問題'}）`);
};

/* ---------- 真的短片：找出各個方塊與每一格的內容，以及用改過的內容重組 ---------- */

/** 真的短片裡幾個方塊的位置、每一格裡的 NAL 單元（照格的順序），以及每個 chunk 從第幾格開始 */
function layout(buf) {
  const inside = (start, end) => readBoxes(buf, start, end, '', []);
  const child = (parent, type) => inside(parent.body, parent.end).find((b) => b.type === type);
  const top = inside(0, buf.length);
  const moov = top.find((b) => b.type === 'moov');
  const mdat = top.find((b) => b.type === 'mdat');
  const mdia = child(child(moov, 'trak'), 'mdia');
  const stbl = child(child(mdia, 'minf'), 'stbl');
  const at = { moov, mdat, hdlr: child(mdia, 'hdlr'), stbl, stsd: child(stbl, 'stsd'), stts: child(stbl, 'stts'), stss: child(stbl, 'stss'), stsc: child(stbl, 'stsc'), stsz: child(stbl, 'stsz'), stco: child(stbl, 'stco') };
  const count = buf.readUInt32BE(at.stsz.body + 8);
  const sizes = Array.from({ length: count }, (_, i) => buf.readUInt32BE(at.stsz.body + 12 + i * 4));
  const offsets = Array.from({ length: buf.readUInt32BE(at.stco.body + 4) }, (_, i) => buf.readUInt32BE(at.stco.body + 8 + i * 4));
  const runs = Array.from({ length: buf.readUInt32BE(at.stsc.body + 4) }, (_, i) => ({ first: buf.readUInt32BE(at.stsc.body + 8 + i * 12), perChunk: buf.readUInt32BE(at.stsc.body + 12 + i * 12) }));
  const samples = [];
  const firstInChunk = [];
  offsets.forEach((offset, chunk) => {
    const run = runs.filter((r) => r.first <= chunk + 1).pop();
    firstInChunk.push(samples.length);
    let pos = offset;
    for (let i = 0; i < run.perChunk && samples.length < count; i += 1) {
      const end = pos + sizes[samples.length];
      const nals = [];
      while (pos < end) { const length = buf.readUInt32BE(pos); nals.push(buf.subarray(pos + 4, pos + 4 + length)); pos += 4 + length; }
      samples.push(nals);
    }
  });
  return { ...at, samples, firstInChunk };
}
/** 用新的每一格內容重組一支短片：stsz（每格大小）、stco（chunk 位置）與 mdat 的長度跟著改，其他位元組不動 */
function rebuild(buf, samples) {
  const at = layout(buf);
  const packed = samples.map((nals) => Buffer.concat(nals.map((nal) => Buffer.concat([u32(nal.length), nal]))));
  const head = Buffer.from(buf.subarray(0, at.mdat.body));
  packed.forEach((sample, i) => head.writeUInt32BE(sample.length, at.stsz.body + 12 + i * 4));
  let pos = at.mdat.body;
  let next = 0;
  at.firstInChunk.forEach((first, chunk) => {
    while (next < first) { pos += packed[next].length; next += 1; }
    head.writeUInt32BE(pos, at.stco.body + 8 + chunk * 4);
  });
  const data = Buffer.concat(packed);
  if (at.mdat.body - at.mdat.start === 16) { head.writeBigUInt64BE(BigInt(data.length + 16), at.mdat.start + 8); } else { head.writeUInt32BE(data.length + 8, at.mdat.start); }
  return Buffer.concat([head, data]);
}
/** 把 hdlr 的名稱欄位整個換掉（長度不變，後面補 0） */
function renameHandler(buf, name) {
  const { hdlr } = layout(buf);
  const out = Buffer.from(buf);
  assert.ok(hdlr.end - (hdlr.body + 24) > name.length, 'hdlr 的名稱欄位放不下這個名字');
  out.fill(0, hdlr.body + 24, hdlr.end);
  out.write(name, hdlr.body + 24, 'latin1');
  return out;
}
/** 固定種子的亂數（每次跑的結果都一樣） */
function randomFrom(seed) {
  let state = seed >>> 0;
  return (below) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 0x100000000) * below); };
}

// 編碼器放在關鍵格前面的 SEI 長這個樣子：user_data_unregistered（種類 5）＝16 個位元組的 UUID 加幾個位元組的參數，
// 內容裡有 00 00 所以帶著 emulation prevention 的 03。這裡的 UUID 是假的。
const ENCODER_SEI = hex('06 05 15 00112233445566778899aabbccddeeff 03 00 00 03 00 01 80');
const WRITER_NAME = 'Some Writer Tool';   // 代用的名稱：寫檔的程式會留下它自己預設的名稱，真正的那個不寫在這裡（任何不是 VideoHandler 的名稱都要被擋）

/* ---------- 目前的三支短片 ---------- */

test('資料夾裡的短片都通過；視訊資料裡只有畫面（NAL 種類只有 1 與 5），兩個文字欄位是固定的內容', { skip: !CLIPS.length }, () => {
  for (const name of CLIPS) {
    const { problems, info } = inspectMp4(readClip(name));
    assert.deepEqual(problems, [], `${name} 沒有通過`);
    assert.deepEqual(info.nalTypes, { 1: info.frames - info.keyframes, 5: info.keyframes }, `${name}：每一格一個 slice，關鍵格是 IDR，沒有別種 NAL`);
    assert.equal(info.seiTypes, undefined, `${name}：沒有 SEI`);
    assert.equal(info.handlerName, 'VideoHandler', `${name}：hdlr 的名稱`);
    assert.equal(info.compressorName, '', `${name}：編碼器名稱是空的`);
    assert.deepEqual(info.brands, ['mp42', 'isom', 'mp41'], `${name}：ftyp 的種類`);
    assert.deepEqual([info.profile, info.level], [100, 3.1], `${name}：High profile、level 3.1`);
    // 編碼的畫面只比顯示的大「對齊用」的幾個像素，沒有被裁切藏起來的畫面
    const { left, right, top, bottom } = info.crop;
    assert.ok(left + right < 16 && top + bottom < 16, `${name}：裁切不到一個 macroblock`);
    assert.deepEqual([info.codedWidth - left - right, info.codedHeight - top - bottom], [info.width, info.height], `${name}：編碼的畫面扣掉裁切等於顯示的大小`);
    assert.ok(info.codedWidth % 16 === 0 && info.codedWidth - info.width < 16 && info.codedHeight % 16 === 0 && info.codedHeight - info.height < 16);
  }
});

test('和清理之前同樣的情況過不了：關鍵格前面有編碼器的 SEI、hdlr 的名稱是寫檔程式的預設值（用真的短片在記憶體裡還原）', { skip: !CLIPS.length }, () => {
  for (const name of CLIPS) {
    const clean = readClip(name);
    const at = layout(clean);
    assert.ok(rebuild(clean, at.samples).equals(clean), `${name}：照原樣重組要和原檔一模一樣（確認這裡的重組沒有寫錯）`);
    const keyframes = at.samples.filter((nals) => (nals[0][0] & 0x1f) === 5).length;
    assert.ok(keyframes >= 1);
    const withSei = rebuild(clean, at.samples.map((nals) => ((nals[0][0] & 0x1f) === 5 ? [ENCODER_SEI, ...nals] : nals)));
    assert.equal(withSei.length, clean.length + keyframes * (4 + ENCODER_SEI.length));

    // 只有 SEI
    let result = inspectMp4(withSei);
    assert.equal(result.problems.length, 1, `${name}（只加 SEI）：${result.problems.join('｜')}`);
    assert.match(result.problems[0], /畫面以外的 NAL 單元：種類 6（SEI/);
    assert.deepEqual(result.info.nalTypes, { 1: at.samples.length - keyframes, 5: keyframes, 6: keyframes });
    assert.deepEqual(result.info.seiTypes, { 5: keyframes }, `${name}：SEI 裡只有種類 5 的訊息（讀的時候要先去掉 emulation prevention，不然會多讀出不存在的種類）`);
    // 只有名稱
    result = inspectMp4(renameHandler(clean, WRITER_NAME));
    assert.equal(result.problems.length, 1, `${name}（只改名稱）：${result.problems.join('｜')}`);
    assert.match(result.problems[0], /hdlr 的名稱是「Some Writer Tool」/);
    // 兩個都有
    result = inspectMp4(renameHandler(withSei, WRITER_NAME));
    assert.equal(result.problems.length, 2, `${name}（兩個都有）：${result.problems.join('｜')}`);
    // 把 SEI 拿掉、名稱改回來，就又通過了
    const restored = rebuild(renameHandler(withSei, WRITER_NAME), layout(withSei).samples.map((nals) => nals.filter((nal) => (nal[0] & 0x1f) !== 6)));
    assert.ok(renameHandler(restored, 'VideoHandler').equals(clean), `${name}：還原之後和原檔一模一樣`);
  }
});

/* ---------- 用程式組出來的檔案 ---------- */

test('組出來的檔案本身會通過（之後每一項都是把它改壞一處）；幾種合法的寫法也通過', () => {
  const { problems, notes, info } = inspectMp4(build());
  assert.deepEqual(problems, []);
  assert.deepEqual(notes, []);
  assert.deepEqual(info.nalTypes, { 1: 2, 5: 1 });
  assert.deepEqual([info.width, info.height, info.codedWidth, info.codedHeight, info.frames, info.fps, info.keyframes], [720, 960, 720, 960, 3, 30, 1]);
  accepts({ frames: 1 }, '只有一格');
  accepts({ frames: 61, sync: [1, 31, 61] }, '好幾個關鍵格');
  accepts({ sync: null, frames: 2 }, '沒有 stss：每一格都是關鍵格');
  accepts({ wide: true }, 'mdat 用 64 位元的長度寫法');
  accepts({ top: [box('free', Buffer.alloc(16))] }, '內容全部是 0 的空位');
  accepts({ handler: 'VideoHandler\0\0\0\0\0' }, '名稱後面補了好幾個 0');
  accepts({ handler: `VideoHandler${'\0'.repeat(20)}` }, '名稱欄位剛好 32 個位元組');
  accepts({ inAvc1: [box('colr', Buffer.from('nclx'), u16(1), u16(1), u16(1), Buffer.from([0])), box('pasp', u32(1), u32(1)), box('btrt', u32(0), u32(2000000), u32(1500000))] }, 'colr（nclx）、pasp（1:1）、btrt');
  accepts({ inStbl: [full('sdtp', 0, 0, Buffer.from([0x20, 0x10, 0x10]))] }, 'sdtp：關鍵格 0x20，其他 0x10');
  accepts({ samples: (i) => [slice({ idr: i === 0, firstMb: 0 }), slice({ idr: i === 0, firstMb: 1350 })] }, '一張畫面分成兩個 slice');
  accepts({ change: { stco: (made) => full('co64', 0, 0, u32(1), u64(made.readUInt32BE(16))) } }, 'chunk 的位置用 co64（64 位元）');
  // version 1 的 mvhd／tkhd／mdhd：時間欄位是 64 位元，方塊比較長
  const matrix = Buffer.concat(IDENTITY.map(u32));
  const version1 = {
    mvhd: () => full('mvhd', 1, 0, u64(0), u64(0), u32(600), u64(60), u32(0x00010000), u16(0x0100), Buffer.alloc(10), matrix, Buffer.alloc(24), u32(2)),
    tkhd: () => full('tkhd', 1, 3, u64(0), u64(0), u32(1), u32(0), u64(60), Buffer.alloc(16), matrix, u32(720 * 65536), u32(960 * 65536)),
    mdhd: () => full('mdhd', 1, 0, u64(0), u64(0), u32(30000), u64(3000), u16(0x55c4), u16(0)),
  };
  accepts({ change: version1 }, 'version 1 的 mvhd／tkhd／mdhd');
  rejects({ change: { ...version1, mdhd: () => full('mdhd', 1, 0, u64(2 ** 40), u64(0), u32(30000), u64(3000), u16(0x55c4), u16(0)) } }, /mdhd 的建立／修改時間不是 0/, 'version 1 的建立時間（只有高位不是 0）');
  rejects({ change: { ...version1, tkhd: () => full('tkhd', 1, 3, u64(0), u64(0), u32(1), u32(0), u64(2 ** 32 + 60), Buffer.alloc(16), matrix, u32(720 * 65536), u32(960 * 65536)) } }, /tkhd 與 mvhd 寫的長度不同/, 'version 1 的長度（只有高位不同）');
  accepts({ sps: makeSps({ pocType: 0 }) }, 'SPS：pic_order_cnt_type 0');
  accepts({ sps: makeSps({ pocType: 1 }) }, 'SPS：pic_order_cnt_type 1');
  accepts({ sps: makeSps({ sar: 1 }) }, 'SPS：寫明像素是 1:1');
  accepts({ sps: makeSps({ profile: 77 }) }, 'Main profile（avcC 最後沒有那四個位元組）');
  accepts({ sps: makeSps({ profile: 66, level: 30 }) }, 'Baseline profile、level 3.0');
  // 對齊用的裁切：732×720 要編成 736×720（46×45 個 macroblock），右邊裁 4 px。檢查會在 notes 裡提醒這 4 px 看不到
  const aligned = inspectMp4(build({ width: 732, height: 720, sps: makeSps({ widthInMbs: 46, heightInMbs: 45, crop: { right: 2 } }) }));
  assert.deepEqual(aligned.problems, []);
  assert.equal(aligned.notes.length, 1);
  assert.match(aligned.notes[0], /編碼的畫面是 736×720，顯示的是 732×720/);
  assert.deepEqual(aligned.info.crop, { left: 0, right: 4, top: 0, bottom: 0 });
});

test('別的編碼器寫的 SPS／PPS 也讀得到結尾（公開的範例：x264 的 High 與 Baseline，1280×720）', () => {
  // 這兩組不是這裡的程式組出來的，用來確認讀法沒有和上面組檔案的寫法一起錯。
  // 第一組的 SPS 帶著 VUI（像素長寬比、時間資訊、bitstream restriction）與 emulation prevention。
  const x264 = { sps: hex('6764001facd9405005bb0110000003001000000303c0f1831960'), pps: hex('68ebe3cb22c0') };
  const baseline = { sps: hex('6742001f95a814016e40'), pps: hex('68ce3c80') };
  for (const [label, sets] of [['High', x264], ['Baseline', baseline]]) {
    const result = inspectMp4(build({ width: 1280, height: 720, ...sets }));
    assert.deepEqual(result.problems, [], `x264 ${label}`);
    assert.deepEqual([result.info.codedWidth, result.info.codedHeight, result.info.crop], [1280, 720, { left: 0, right: 0, top: 0, bottom: 0 }]);
  }
  rejects({ width: 1280, height: 704, ...x264 }, /SPS 寫的畫面大小（1280×720/, 'avc1 寫的高度和 SPS 不同');
});

test('SEI 一律過不了：編碼器的參數、文字、隱藏字幕（ITU-T T.35），不管放在哪一格', () => {
  const withSei = (sei, where = 0) => ({ samples: (i) => (i === where ? [sei, slice({ idr: i === 0 })] : [slice({ idr: i === 0 })]) });
  rejects(withSei(ENCODER_SEI), /畫面以外的 NAL 單元：種類 6（SEI/, '關鍵格前面的 SEI');
  rejects(withSei(ENCODER_SEI, 2), /種類 6（SEI/, '一般的格裡的 SEI');
  rejects(withSei(Buffer.concat([hex('06 05 20'), Buffer.alloc(16, 0x11), Buffer.from('made on a phone '), hex('80')])), /種類 6（SEI/, '帶著文字的 SEI');
  rejects({ samples: (i) => [slice({ idr: i === 0 }), ENCODER_SEI] }, /種類 6（SEI.*共 3 個/, 'SEI 放在畫面後面');
  // 只有 SEI、沒有畫面的格
  rejects({ samples: (i) => (i === 1 ? [ENCODER_SEI] : [slice({ idr: i === 0 })]) }, /有的格裡沒有畫面（第 2 格）/, '只有 SEI 的格');
  // 隱藏字幕另外指出來。兩個例子都要先去掉 emulation prevention、而且不能把「種類 128」當成結尾，才讀得到後面那一則
  const afterUserData = hex('06 05 14 00112233445566778899aabbccddeeff 00 00 03 01 00 04 03 b5 00 31 80');
  const afterType128 = hex('06 80 01 00 04 03 b5 00 31 80');
  for (const [sei, types] of [[afterUserData, { 5: 1, 4: 1 }], [afterType128, { 128: 1, 4: 1 }], [hex('06 04 04 61 62 63 64 80'), { 4: 1 }]]) {
    const result = inspectMp4(build(withSei(sei)));
    assert.ok(result.problems.some((p) => /ITU-T T\.35/.test(p)), `隱藏字幕沒有被認出來（${result.problems.join('｜')}）`);
    assert.deepEqual(result.info.seiTypes, types);
  }
});

test('視訊資料裡只能有畫面：夾在裡面的 SPS／PPS、AUD、filler 與任何別種 NAL 都過不了', () => {
  const sps = makeSps();
  const extra = { 7: sps, 8: makePps(), 9: hex('09 f0'), 12: hex('0c ff ff ff 80'), 10: hex('0a'), 11: hex('0b'), 13: hex('0d 80'), 14: hex('6e 00 00 00'), 19: hex('13 88 80'), 20: hex('74 00 00 00 88 80'), 2: hex('42 88 80'), 0: hex('00 01'), 24: hex('18 00'), 31: hex('1f 00') };
  for (const [type, nal] of Object.entries(extra)) {
    assert.equal(nal[0] & 0x1f, Number(type));
    rejects({ samples: (i) => (i === 0 ? [nal, slice({ idr: true })] : [slice()]) }, new RegExp(`畫面以外的 NAL 單元：種類 ${type}[（ ]`), `種類 ${type} 的 NAL（第一格）`);
    rejects({ samples: (i) => (i === 2 ? [slice(), nal] : [slice({ idr: i === 0 })]) }, new RegExp(`畫面以外的 NAL 單元：種類 ${type}[（ ]`), `種類 ${type} 的 NAL（最後一格）`);
  }
  rejects({ samples: (i) => [slice({ idr: i === 0, header: i === 1 ? 0xc1 : null })] }, /第一個位元不是 0（第 2 格）/, 'NAL 標頭的第一個位元');
  // NAL 的長度和每一格的大小對不起來
  rejects({ change: { mdat: (made) => { const out = Buffer.from(made); out.writeUInt32BE(out.readUInt32BE(8) + 1, 8); return out; } } }, /視訊資料讀不懂/, 'NAL 的長度多 1');
  rejects({ samples: (i) => [slice({ idr: i === 0 })], change: { mdat: (made) => { const out = Buffer.from(made); out.writeUInt32BE(0, 8); return out; } } }, /視訊資料讀不懂/, 'NAL 的長度是 0');
});

test('每一格剛好一張畫面；stss 列的關鍵格就是 IDR；slice 只能是 I 與 P，而且用的是 avcC 裡的那一組 PPS', () => {
  rejects({ samples: (i) => [slice({ idr: i === 0 }), slice({ idr: i === 0 })] }, /不是剛好一張畫面（第 1、2、3 格）/, '一格裡塞了兩張畫面');
  rejects({ samples: (i) => [slice({ idr: i === 0, firstMb: i === 2 ? 5 : 0 })] }, /不是剛好一張畫面（第 3 格）/, '畫面不是從開頭開始');
  rejects({ samples: (i) => [slice({ idr: i === 0, firstMb: 0 }), slice({ idr: i === 0, firstMb: 2700 })] }, /不是剛好一張畫面/, 'slice 的起點超出畫面（45×60＝2700 個 macroblock）');
  rejects({ samples: (i) => [slice({ idr: i === 0, size: 0 }).subarray(0, 1)] }, /slice 開頭讀不懂/, '只有一個位元組的 slice');
  rejects({ samples: () => [slice({ idr: false })] }, /第一格的畫面不是 IDR/, '第一格不是關鍵格');
  rejects({ sync: [2] }, /第一格不是關鍵格/, 'stss 沒有列第一格');
  rejects({ samples: (i) => [slice({ idr: i !== 1 })] }, /stss 列的關鍵格和視訊資料裡的 IDR 對不起來（第 3 格）/, 'stss 沒有列到的 IDR');
  rejects({ sync: [1, 3], samples: (i) => [slice({ idr: i === 0 })] }, /對不起來（第 3 格）/, 'stss 列了不是 IDR 的格');
  rejects({ sync: null, frames: 2, samples: (i) => [slice({ idr: i === 0 })] }, /對不起來（第 2 格）/, '沒有 stss（每一格都要是關鍵格）但第二格不是 IDR');
  rejects({ samples: (i) => [slice({ idr: i === 0 }), ...(i === 0 ? [slice({ idr: false, firstMb: 9 })] : [])] }, /對不起來（第 1 格）/, '同一格裡混著 IDR 與一般的 slice');
  rejects({ sync: [3, 1] }, /stss（關鍵格的清單）沒有由小到大/, 'stss 的順序');
  rejects({ sync: [1, 9] }, /指到不存在的格/, 'stss 指到不存在的格');
  for (const type of [1, 6, 3, 4, 8, 9, 10, 77]) { rejects({ samples: (i) => [slice({ idr: i === 0, type: i === 1 ? type : null })] }, /不允許的 slice 種類（第 2 格）/, `slice_type ${type}`); }
  rejects({ samples: (i) => [slice({ idr: i === 0, type: 5 })] }, /不允許的 slice 種類（第 1 格）/, '關鍵格卻是 P');
  rejects({ samples: (i) => [slice({ idr: i === 0, pps: i === 2 ? 1 : 0 })] }, /不是 avcC 裡的那一組 PPS（第 3 格）/, 'slice 指到別組 PPS');
  rejects({ pps: makePps({ redundant: 1 }) }, /重複的畫面/, 'PPS 允許重複的畫面');
});

test('hdlr 的名稱只能是 VideoHandler（後面補 0）；avc1 的編碼器名稱要是空的', () => {
  const names = [`${WRITER_NAME}\0`, 'Some Phone 15 Pro\0', '+35.0+139.0/\0', 'VideoHandler', 'VideoHandler\0x', 'VideoHandler\0\0x\0', 'VideoHandlerX\0', '\x0cVideoHandler', 'videohandler\0', 'SoundHandler\0', '\0', '', `VideoHandler${'\0'.repeat(21)}`, `${'x'.repeat(40)}\0`];
  for (const handler of names) { rejects({ handler }, /hdlr 的名稱是「/, `hdlr 的名稱 ${JSON.stringify(handler)}`); }
  rejects({ change: { hdlr: poke(12, [0x6d, 0x68, 0x6c, 0x72]) } }, /hdlr 的保留欄位不是 0/, 'hdlr 的 pre_defined（QuickTime 的寫法）');
  rejects({ change: { hdlr: poke(20, Buffer.from('appl')) } }, /hdlr 的保留欄位不是 0/, 'hdlr 的保留欄位（QuickTime 在這裡寫製造者）');
  rejects({ change: { hdlr: poke(16, Buffer.from('soun')) } }, /不是視訊（handler 是 soun）/, 'handler 不是 vide');
  rejects({ change: { hdlr: (made) => { const out = made.subarray(0, 20); out.writeUInt32BE(20, 0); return Buffer.from(out); } } }, /hdlr 太短/, '太短的 hdlr');

  const compressor = (bytes) => { const field = Buffer.alloc(32); Buffer.from(bytes).copy(field); return { compressor: field }; };
  rejects(compressor(Buffer.concat([Buffer.from([14]), Buffer.from('Some Encoder 1')])), /avc1 的編碼器名稱欄位不是空的（Some Encoder 1）/, '編碼器名稱');
  rejects(compressor(Buffer.concat([Buffer.from([0]), Buffer.from('hidden after zero length')])), /編碼器名稱欄位不是空的/, '長度寫 0、後面還有字');
  rejects({ compressor: Buffer.concat([Buffer.alloc(31), Buffer.from([1])]) }, /編碼器名稱欄位不是空的/, '最後一個位元組');
});

test('SPS：被裁切藏起來的畫面過不了（編碼的畫面比顯示的大一個 macroblock 以上），尺寸、掃描方式、色彩格式不合規格的也過不了', () => {
  // 檔案說自己是 720×960（avc1 與 tkhd 都這樣寫），SPS 的裁切也算得出 720×960，但實際編進去的畫面更大
  rejects({ sps: makeSps({ widthInMbs: 46, crop: { right: 8 } }) }, /SPS 的裁切太大（左 0、右 16、上 0、下 0 px）：編碼的畫面是 736×960/, '右邊多一個 macroblock');
  rejects({ sps: makeSps({ widthInMbs: 80, heightInMbs: 90, crop: { left: 140, right: 140, top: 120, bottom: 120 } }) }, /SPS 的裁切太大.*編碼的畫面是 1280×1440/, '整個螢幕畫面只顯示中間一塊');
  rejects({ sps: makeSps({ heightInMbs: 61, crop: { top: 8 } }) }, /SPS 的裁切太大（左 0、右 0、上 16、下 0 px）/, '上面多一個 macroblock');
  rejects({ sps: makeSps({ widthInMbs: 46, crop: { left: 4, right: 4 } }) }, /SPS 的裁切太大/, '左右各 8 px，加起來一個 macroblock');
  rejects({ sps: makeSps({ heightInMbs: 61, crop: { top: 4, bottom: 4 } }) }, /SPS 的裁切太大/, '上下各 8 px');
  // 沒有用裁切，但 SPS 的大小和 avc1 寫的不同
  rejects({ sps: makeSps({ widthInMbs: 46 }) }, /SPS 寫的畫面大小（736×960，扣掉裁切是 736×960）和 avc1 寫的 720×960 不同/, 'SPS 比 avc1 大');
  rejects({ sps: makeSps({ heightInMbs: 59 }) }, /SPS 寫的畫面大小（720×944/, 'SPS 比 avc1 小');
  rejects({ width: 716, sps: makeSps({ crop: { right: 1 } }) }, /SPS 寫的畫面大小（720×960，扣掉裁切是 718×960）和 avc1 寫的 716×960 不同/, '裁切和 avc1 對不上');
  rejects({ width: 0, height: 0 }, /avc1 寫的寬或高是 0/, 'avc1 的寬高是 0');
  rejects({ change: { tkhd: poke(84, u32(1280 * 65536)) } }, /顯示尺寸（1280×960）和編碼尺寸（720×960）不同/, 'tkhd 的寬度不同');
  rejects({ change: { tkhd: poke(84, u32(0)) } }, /顯示尺寸（0×960）/, 'tkhd 的寬度是 0');
  // 規格以外的格式
  rejects({ sps: makeSps({ frameMbsOnly: 0, heightInMbs: 30 }) }, /畫面是交錯的/, '交錯（frame_mbs_only_flag 是 0）');
  rejects({ sps: makeSps({ chroma: 2 }), avcC: makeAvcC(makeSps({ chroma: 2 }), makePps(), { trailer: Buffer.from([0xfe, 0xf8, 0xf8, 0]) }) }, /色度取樣不是 4:2:0/, '4:2:2');
  rejects({ avcC: makeAvcC(makeSps({ depth: 10 }), makePps(), { trailer: Buffer.from([0xfd, 0xfa, 0xfa, 0]) }) }, /位元深度是 10 bit/, '10 bit');
  rejects({ sps: makeSps({ profile: 110 }) }, /H\.264 的 profile 是 110/, 'High 10 profile');
  accepts({ sps: makeSps({ level: 40 }) }, 'level 4.0（上限）');
  rejects({ sps: makeSps({ level: 41 }) }, /H\.264 的 level 是 4\.1，上限是 4/, 'level 4.1');
  rejects({ sps: makeSps({ sar: 14 }) }, /像素不是正方形（SPS/, 'SPS 寫的像素長寬比不是 1:1');
  rejects({ sps: makeSps({ constraints: 1 }) }, /SPS 的保留位元不是 0/, 'SPS 的保留位元');
  // SPS／PPS 要剛好讀到結尾；avcC 裡剛好各一組，最後沒有多出來的位元組
  rejects({ sps: makeSps({ tail: Buffer.from('hidden') }) }, /SPS 讀不懂（內容之後還有多出來的位元）/, 'SPS 後面多了位元組');
  rejects({ sps: makeSps({ tail: Buffer.from([0]) }) }, /SPS 讀不懂（結尾沒有停止位元/, 'SPS 後面多一個 0');
  rejects({ sps: makeSps().subarray(0, 7) }, /SPS 讀不懂/, 'SPS 被截斷');
  rejects({ sps: Buffer.from([0x67, 0x64, 0x00, 0x1f, 0xac]) }, /SPS 讀不懂/, '只有五個位元組的假 SPS');
  rejects({ sps: Buffer.concat([Buffer.from([0x68]), makeSps().subarray(1)]) }, /SPS 讀不懂（開頭不是 SPS 的 NAL 標頭）/, 'SPS 的位置放了別種 NAL');
  rejects({ pps: makePps({ tail: Buffer.from('hidden') }) }, /PPS 讀不懂/, 'PPS 後面多了位元組');
  rejects({ pps: makePps({ groups: 1 }) }, /PPS 讀不懂（用了 slice group/, 'PPS 用了 slice group');
  rejects({ pps: makePps({ spsId: 3 }) }, /PPS 指到的不是 avcC 裡的那一組 SPS/, 'PPS 指到別組 SPS');
  const sps = makeSps();
  const pps = makePps();
  rejects({ avcC: makeAvcC(sps, pps, { spsList: [sps, makeSps({ widthInMbs: 80, id: 1 })] }) }, /avcC 裡有 2 組 SPS/, '兩組 SPS');
  rejects({ avcC: makeAvcC(sps, pps, { spsList: [] }) }, /avcC 裡有 0 組 SPS/, '沒有 SPS');
  rejects({ avcC: makeAvcC(sps, pps, { ppsList: [pps, pps] }) }, /avcC 裡有 2 組 PPS/, '兩組 PPS');
  rejects({ avcC: makeAvcC(sps, pps, { ppsList: [] }) }, /avcC 裡有 0 組 PPS/, '沒有 PPS');
  rejects({ avcC: makeAvcC(sps, pps, { extra: Buffer.from('hidden') }) }, /avcC 的最後多出 6 個位元組/, 'avcC 後面多了位元組');
  rejects({ avcC: makeAvcC(sps, pps, { trailer: Buffer.from([0xfd, 0xf8, 0xf8, 1, 0, 2, 0x6d, 0x80]) }) }, /avcC 裡有 1 組 SPS 的延伸/, 'avcC 帶著 SPS 的延伸');
  rejects({ avcC: makeAvcC(sps, pps, { trailer: Buffer.alloc(0) }) }, /avcC 讀不完整（High profile/, 'High profile 少了最後四個位元組');
  rejects({ avcC: makeAvcC(sps, pps, { trailer: Buffer.from([0x01, 0x00, 0x00, 0]) }) }, /avcC 的保留位元不是 1/, 'avcC 最後的保留位元');
  rejects({ avcC: makeAvcC(sps, pps, { head: Buffer.from([1, 77, 0, 31]), trailer: Buffer.alloc(0) }) }, /avcC 開頭寫的 profile／level 和 SPS 裡的不同/, 'avcC 開頭和 SPS 不一致');
  rejects({ avcC: makeAvcC(sps, pps, { head: Buffer.from([2, 100, 0, 31]) }) }, /avcC 的版本是 2/, 'avcC 的版本');
  rejects({ avcC: makeAvcC(sps, pps, { lengthSize: 2 }) }, /NAL 單元的長度欄位是 2 個位元組/, 'NAL 長度欄位不是 4 個位元組');
  rejects({ avcC: box('avcC', Buffer.from([1, 100, 0])) }, /avcC 太短/, '太短的 avcC');
  rejects({ change: { avcC: drop } }, /avc1 裡沒有 avcC/, '沒有 avcC');
});

test('一格都沒有的軌過不了；算不出每一格位置的檔案也過不了（不會因此跳過 mdat 與視訊資料的核對）', () => {
  // 原本的漏洞：格數是 0 的時候兩項核對都被跳過，mdat 裡放什麼都會通過
  rejects({ frames: 0, leftover: 64 }, /這條軌沒有任何一格/, '格數是 0，mdat 裡有別的資料');
  rejects({ frames: 0, leftover: 64 }, /算不出每一格在檔案裡的位置/, '格數是 0，mdat 裡有別的資料');
  rejects({ frames: 0 }, /這條軌沒有任何一格/, '格數是 0，mdat 是空的');
  rejects({ frames: 0, sync: null, moovFirst: false, leftover: 1000 }, /這條軌沒有任何一格/, '格數是 0（沒有 stss）');
  // 另一種寫法：表格都還在，只把格數改成 0
  rejects({ change: { stsz: (made) => full('stsz', 0, 0, u32(0), u32(0)), stts: () => full('stts', 0, 0, u32(1), u32(0), u32(1000)) } }, /這條軌沒有任何一格/, '只把格數改成 0');
  for (const type of ['stsz', 'stsc', 'stco', 'stts', 'stsd']) { rejects({ change: { [type]: drop } }, new RegExp(`stbl 裡沒有 ${type === 'stco' ? 'stco／co64' : type}`), `沒有 ${type}`); }
  for (const type of ['stsz', 'stsc', 'stco']) { rejects({ change: { [type]: drop } }, /算不出每一格在檔案裡的位置/, `沒有 ${type}`); }
  rejects({ change: { stsc: () => full('stsc', 0, 0, u32(1), u32(1), u32(2), u32(1)) } }, /chunk 的表只涵蓋 2 格，stsz 有 3 格/, 'chunk 的表少一格');
  rejects({ change: { stsc: () => full('stsc', 0, 0, u32(1), u32(1), u32(4), u32(1)) } }, /chunk 的表涵蓋的格數比 stsz 的 3 格多/, 'chunk 的表多一格');
  rejects({ change: { stco: (made) => full('stco', 0, 0, u32(2), made.subarray(16, 20), u32(0)) } }, /chunk 的表涵蓋的格數比 stsz 的 3 格多/, '多一個沒用到的 chunk 位置');
  rejects({ change: { stsc: () => full('stsc', 0, 0, u32(1), u32(1), u32(3), u32(2)) } }, /stsc 指到第一筆以外的樣本說明/, 'stsc 指到別的樣本說明');
  rejects({ change: { stsc: () => full('stsc', 0, 0, u32(1), u32(2), u32(3), u32(1)) } }, /stsc 或 chunk 的表內容不對/, 'stsc 不是從第 1 個 chunk 開始');
  rejects({ change: { stsc: () => full('stsc', 0, 0, u32(0)) } }, /stsc 或 chunk 的表內容不對/, '空的 stsc');
  rejects({ change: { stco: (made) => Buffer.concat([made, full('co64', 0, 0, u32(1), u64(made.readUInt32BE(16)))]) } }, /stbl 裡同時有 stco 與 co64/, 'stco 與 co64 都有');
  rejects({ leftover: 64 }, /mdat 有 \d+ 個位元組，視訊軌的畫面只用到 \d+ 個/, 'mdat 裡多出來的資料');
  rejects({ change: { stco: poke(16, u32(40)) } }, /有畫面的資料落在 mdat 外面/, 'chunk 的位置指到 mdat 外面');
  rejects({ change: { stsz: (made) => { const out = Buffer.from(made); out.writeUInt32BE(out.readUInt32BE(20) - 1, 20); return out; } } }, /mdat 有 \d+ 個位元組/, '第一格的大小少 1');
  rejects({ samples: (i) => (i === 1 ? [] : [slice({ idr: i === 0 })]) }, /有的格裡沒有畫面（第 2 格）/, '大小是 0 的格');
  // 兩格之間夾著不屬於任何一格的資料：前兩格一個 chunk、第三格另一個 chunk，中間空 8 個位元組（三格的大小是 27、27、28）
  const split = (gap) => ({
    stsc: () => full('stsc', 0, 0, u32(2), u32(1), u32(2), u32(1), u32(2), u32(1), u32(1)),
    stco: (made) => full('stco', 0, 0, u32(2), u32(made.readUInt32BE(16)), u32(made.readUInt32BE(16) + 54 + gap)),
  });
  accepts({ change: split(0) }, '分成兩個 chunk，中間沒有空隙');
  rejects({ change: { ...split(8), mdat: (made) => { const out = Buffer.concat([made.subarray(0, 8 + 54), Buffer.alloc(8, 0x11), made.subarray(8 + 54)]); out.writeUInt32BE(out.length, 0); return out; } } }, /mdat 有 90 個位元組，視訊軌的畫面只用到 82 個/, '兩格之間夾著別的資料');
  rejects({ change: { ...split(-8), mdat: (made) => { const out = Buffer.from(made.subarray(0, made.length - 8)); out.writeUInt32BE(out.length, 0); return out; } } }, /mdat 有 74 個位元組，視訊軌的畫面只用到 82 個/, '兩格互相重疊');
});

test('原本就有的規則還在：別的軌、中繼資料、時間欄位、目錄的位置、空位裡的資料、不是 H.264', () => {
  const extra = { udta: box('udta', box('\u00a9xyz', Buffer.from('+35.0+139.0/'))), meta: full('meta', 0, 0, Buffer.alloc(8)), uuid: box('uuid', Buffer.alloc(24, 1)), iods: full('iods', 0, 0, Buffer.alloc(4)) };
  for (const [type, made] of Object.entries(extra)) { rejects({ inMoov: [made] }, new RegExp(`moov 裡有不允許的方塊 ${type}`), `moov 裡的 ${type}`); }
  rejects({ inTrak: [box('edts', full('elst', 0, 0, u32(1), u32(60), u32(1000), u32(0x00010000)))] }, /trak 裡有不允許的方塊 edts：edit list/, 'edit list');
  rejects({ inTrak: [box('tref', box('chap', u32(2)))] }, /trak 裡有不允許的方塊 tref/, '軌道之間的參照');
  rejects({ inMdia: [box('udta', Buffer.from('name'))] }, /mdia 裡有不允許的方塊 udta/, 'mdia 裡的 udta');
  rejects({ inMinf: [full('smhd', 0, 0, Buffer.alloc(4))] }, /minf 裡有不允許的方塊 smhd/, '聲音的標頭');
  rejects({ inStbl: [full('ctts', 0, 0, u32(1), u32(3), u32(1000))] }, /stbl 裡有不允許的方塊 ctts：B-frame/, 'B-frame 的時間位移');
  rejects({ inStbl: [full('sbgp', 0, 0, Buffer.alloc(8))] }, /stbl 裡有不允許的方塊 sbgp/, '樣本分組');
  rejects({ top: [box('uuid', Buffer.alloc(24, 1))] }, /最上層 裡有不允許的方塊 uuid/, '檔尾的 uuid（XMP）');
  rejects({ top: [box('moof', Buffer.alloc(8))] }, /最上層 裡有不允許的方塊 moof/, '分段的 MP4');
  rejects({ top: [box('free', Buffer.from('hidden text'))] }, /free 裡有不是 0 的資料/, '藏在空位裡的資料');
  rejects({ top: [box('skip', Buffer.concat([Buffer.alloc(64), Buffer.from([1])]))] }, /skip 裡有不是 0 的資料/, '藏在空位最後面的資料');
  rejects({ moovFirst: false }, /moov 在 mdat 後面/, '目錄在後面（不是 fast start）');
  rejects({ change: { tkhd: poke(8 + 4, u32(3900000000)) } }, /tkhd 的建立／修改時間不是 0/, 'tkhd 的建立時間');
  rejects({ change: { tkhd: poke(8 + 4 + 4, u32(1)) } }, /tkhd 的建立／修改時間不是 0/, 'tkhd 的修改時間');
  rejects({ change: { mdhd: poke(8 + 4, u32(3900000000)) } }, /mdhd 的建立／修改時間不是 0/, 'mdhd 的建立時間');
  rejects({ change: { mdhd: poke(8 + 4 + 4, u32(1)) } }, /mdhd 的建立／修改時間不是 0/, 'mdhd 的修改時間');
  rejects({ change: { mvhd: poke(8 + 4 + 4, u32(1)) } }, /mvhd 的建立／修改時間不是 0/, 'mvhd 的修改時間');
  rejects({ change: { mvhd: poke(8 + 4 + 16 + 4 + 2 + 10, u32(0)) } }, /mvhd 有旋轉或變形/, 'mvhd 的 matrix');
  rejects({ change: { avc1: (made) => { const out = Buffer.from(made); out.write('hvc1', 4, 'latin1'); return out; } } }, /編碼是 hvc1，規格要求 H\.264/, '不是 H.264');
  rejects({ change: { avc1: (made) => { const out = Buffer.from(made); out.write('mp4a', 4, 'latin1'); return out; } } }, /編碼是 mp4a/, '聲音的樣本說明');
});

test('ftyp：只能有一個、在最前面、很小，種類照清單', () => {
  const ftyp = (major, minor, compatible, extra = Buffer.alloc(0)) => box('ftyp', Buffer.from(major, 'latin1'), u32(minor), Buffer.from(compatible, 'latin1'), extra);
  accepts({ ftyp: ftyp('mp42', 1, 'isommp42') }, '相容的種類少一個');
  accepts({ ftyp: ftyp('mp42', 1, '') }, '沒有相容的種類');
  rejects({ top: [FTYP] }, /最上層 裡有 2 個 ftyp/, '檔尾多一個 ftyp（mdat 後面）');
  rejects({ top: [box('ftyp', Buffer.from('+35.0+139.0/ or any bytes'))] }, /最上層 裡有 2 個 ftyp/, '假裝成 ftyp 的檔尾資料');
  rejects({ change: { moov: (made) => Buffer.concat([made, FTYP]) } }, /最上層 裡有 2 個 ftyp/, 'moov 後面多一個 ftyp');
  rejects({ ftyp: Buffer.concat([FTYP, FTYP]) }, /最上層 裡有 2 個 ftyp/, '連續兩個 ftyp');
  const clean = build();
  const moved = Buffer.concat([clean.subarray(FTYP.length), FTYP]);   // ftyp 搬到 mdat 後面（位置沒有跟著修，反正第一關就過不了）
  rejects(moved, /開頭不是 ftyp/, 'ftyp 在 mdat 後面');
  rejects({ ftyp: Buffer.concat([box('free', Buffer.alloc(8)), FTYP]) }, /開頭不是 ftyp/, 'ftyp 前面有別的方塊');
  rejects({ ftyp: ftyp('isom', 512, 'isomiso2avc1mp41') }, /ftyp 寫的種類不在允許的清單裡：major 是 isom、minor 是 512、相容的種類是 isom／iso2／avc1／mp41/, '別的程式常見的寫法（要先看過檔案再加進清單）');
  rejects({ ftyp: ftyp('isom', 512, 'isomiso2avc1mp41') }, /ftyp 太大/, '相容的種類超過清單的數量');
  rejects({ ftyp: ftyp('mp42', 0, 'isommp41mp42') }, /不在允許的清單裡/, 'minor 不是 1');
  rejects({ ftyp: ftyp('mp42', 0x74657874, 'isommp41mp42') }, /不在允許的清單裡/, 'minor 裡藏了字');
  rejects({ ftyp: ftyp('mp41', 1, 'isommp41mp42') }, /不在允許的清單裡/, 'major 不是 mp42');
  rejects({ ftyp: ftyp('mp42', 1, 'isomisomisom') }, /不在允許的清單裡/, '相容的種類重複');
  rejects({ ftyp: ftyp('mp42', 1, 'isommp41XXXX') }, /不在允許的清單裡/, '清單以外的種類');
  rejects({ ftyp: ftyp('mp42', 1, 'isommp41mp42', Buffer.alloc(400)) }, /ftyp 太大/, '後面補了一大段的 ftyp');
  rejects({ ftyp: ftyp('mp42', 1, 'isommp41mp42', Buffer.alloc(4)) }, /ftyp 太大/, '多四個 0');
  rejects({ ftyp: ftyp('mp42', 1, 'isommp41', Buffer.from('xy')) }, /ftyp 的長度不對/, '長度不是 4 的倍數');
  rejects({ ftyp: box('ftyp', Buffer.from('mp42')) }, /ftyp 的長度不對/, '只有 major');
  rejects({ ftyp: ftyp('qt  ', 0, 'qt  ') }, /QuickTime/, 'QuickTime 的檔案');
});

test('每一種方塊只能有一個', () => {
  const single = { mvhd: /moov 裡有 2 個 mvhd/, trak: /有 2 條軌/, tkhd: /trak 裡有 2 個 tkhd/, mdia: /trak 裡有 2 個 mdia/, mdhd: /mdia 裡有 2 個 mdhd/, hdlr: /mdia 裡有 2 個 hdlr/, minf: /mdia 裡有 2 個 minf/,
    vmhd: /minf 裡有 2 個 vmhd/, dinf: /minf 裡有 2 個 dinf/, stbl: /minf 裡有 2 個 stbl/, dref: /dinf 裡有 2 個 dref/, stsd: /stbl 裡有 2 個 stsd/, stts: /stbl 裡有 2 個 stts/, stss: /stbl 裡有 2 個 stss/,
    stsc: /stbl 裡有 2 個 stsc/, stsz: /stbl 裡有 2 個 stsz/, stco: /stbl 裡有 2 個 stco/, avcC: /avc1 裡有 2 個 avcC/, avc1: /stsd 有 2 筆樣本說明/, moov: /最上層 裡有 2 個 moov/, mdat: /最上層有 2 個 mdat/ };
  for (const [type, pattern] of Object.entries(single)) { rejects({ change: { [type]: twice } }, pattern, `兩個 ${type}`); }
  rejects({ change: { stco: (made) => Buffer.concat([made, full('stco', 0, 0, u32(0), Buffer.from('hidden text!'))]) } }, /stbl 裡有 2 個 stco/, '第二個 stco 裡藏了字');
  rejects({ change: { stco: (made) => twice(full('co64', 0, 0, u32(1), u64(made.readUInt32BE(16)))) } }, /stbl 裡有 2 個 co64/, '兩個 co64');
  for (const type of ['colr', 'pasp', 'btrt']) {
    const one = { colr: box('colr', Buffer.from('nclx'), u16(1), u16(1), u16(1), Buffer.from([0])), pasp: box('pasp', u32(1), u32(1)), btrt: box('btrt', Buffer.alloc(12)) }[type];
    rejects({ inAvc1: [one, one] }, new RegExp(`avc1 裡有 2 個 ${type}`), `兩個 ${type}`);
  }
  const sdtp = full('sdtp', 0, 0, Buffer.from([0x20, 0x10, 0x10]));
  rejects({ inStbl: [sdtp, sdtp] }, /stbl 裡有 2 個 sdtp/, '兩個 sdtp');
  rejects({ change: { dref: () => full('dref', 0, 0, u32(2), full('url ', 0, 1), full('url ', 0, 1)) } }, /dref 指向檔案以外的資料/, 'dref 裡兩筆');
  rejects({ change: { stsd: (made) => { const out = Buffer.from(made); out.writeUInt32BE(2, 12); return out; } } }, /stsd 有 1 筆樣本說明（寫的筆數是 2）/, 'stsd 寫著兩筆');
});

test('方塊的長度與內容要剛好：多出來的位元組、保留欄位、沒用到的欄位都不能藏東西', () => {
  // 後面多塞幾個位元組（方塊自己的長度也跟著改，所以整個檔案的結構還是對的）
  for (const type of ['mvhd', 'tkhd', 'mdhd', 'vmhd', 'stts', 'stss', 'stsc', 'stsz', 'stco']) { rejects({ change: { [type]: padded('hidden text') } }, new RegExp(`${type} (的長度不對|寫著有 \\d+ [筆格])`), `${type} 後面多了位元組`); }
  rejects({ change: { dref: padded('xx') } }, /dref 指向檔案以外的資料/, 'dref 後面多了位元組');
  rejects({ change: { stsd: padded('abc') } }, /stsd：位置 \d+ 之後剩下 3 個位元組/, 'stsd 後面多了位元組');
  rejects({ change: { avc1: padded('abc') } }, /avc1：位置 \d+ 之後剩下 3 個位元組/, 'avc1 後面多了位元組');
  rejects({ change: { stbl: padded('abc') } }, /stbl：位置 \d+ 之後剩下 3 個位元組/, 'stbl 後面多了位元組');
  // 固定的內容
  rejects({ change: { dref: () => full('dref', 0, 0, u32(1), full('url ', 0, 0, Buffer.from('file:///somewhere/else\0'))) } }, /dref 指向檔案以外的資料/, 'dref 寫了位址');
  rejects({ change: { dref: () => full('dref', 0, 0, u32(1), full('url ', 0, 0)) } }, /dref 指向檔案以外的資料/, 'dref 的旗標不是 self-contained');
  rejects({ change: { dref: () => full('dref', 0, 0, u32(1), full('alis', 0, 1)) } }, /dref 指向檔案以外的資料/, 'dref 不是 url');
  rejects({ change: { dref: () => full('dref', 0, 0, u32(1), full('url ', 0, 0x746501)) } }, /dref 指向檔案以外的資料/, 'dref 的旗標裡有別的位元');
  rejects({ change: { vmhd: () => full('vmhd', 0, 1, Buffer.from([0, 0x40, 0x80, 0, 0x80, 0, 0x80, 0])) } }, /vmhd 的內容不是預設值/, 'vmhd');
  rejects({ change: { vmhd: () => full('vmhd', 0, 0, Buffer.alloc(8)) } }, /vmhd 的內容不是預設值/, 'vmhd 的 flags');
  rejects({ change: { mvhd: poke(8 + 4 + 16 + 4 + 2, [0, 1]) } }, /mvhd 的保留欄位不是 0/, 'mvhd 的保留欄位');
  rejects({ change: { mvhd: poke(8 + 100 - 4 - 24, Buffer.from('time')) } }, /mvhd 的保留欄位不是 0/, 'mvhd 的 pre_defined（QuickTime 在這裡記預覽與選取的時間）');
  rejects({ change: { mvhd: poke(8 + 4 + 16 + 4, [0x7f, 0xff]) } }, /mvhd 的音量欄位/, 'mvhd 的音量');
  rejects({ change: { mvhd: poke(8 + 4 + 16, u32(0x00020000)) } }, /mvhd 的播放速度不是 1 倍/, 'mvhd 的播放速度');
  rejects({ change: { mvhd: poke(8, [0, 0, 0, 1]) } }, /mvhd 的 flags 不是 0/, 'mvhd 的 flags');
  rejects({ change: { mvhd: poke(8, [2]) } }, /mvhd 的 version 是 2/, 'mvhd 的 version');
  rejects({ change: { mvhd: poke(8, [1]) } }, /mvhd 的長度不對：內容有 100 個位元組，應該是 112 個/, 'version 1 的 mvhd 長度不夠');
  rejects({ change: { mvhd: poke(8 + 4, u32(3900000000)) } }, /mvhd 的建立／修改時間不是 0/, 'mvhd 的建立時間');
  rejects({ change: { tkhd: poke(8 + 4 + 12, u32(7)) } }, /tkhd 的保留欄位、layer、alternate_group 或音量不是 0/, 'tkhd 的保留欄位');
  rejects({ change: { tkhd: poke(8 + 4 + 20 + 8, [0, 1]) } }, /tkhd 的保留欄位、layer、alternate_group 或音量不是 0/, 'tkhd 的 layer');
  rejects({ change: { tkhd: poke(8 + 4 + 20 + 12, [1, 0]) } }, /tkhd 的保留欄位、layer、alternate_group 或音量不是 0/, 'tkhd 的音量');
  rejects({ change: { tkhd: poke(8, [0, 0, 0x10, 3]) } }, /tkhd 的 flags 有沒定義的位元/, 'tkhd 的 flags');
  rejects({ change: { tkhd: poke(8, [0, 0, 0, 2]) } }, /被標成停用/, '停用的軌');
  rejects({ change: { tkhd: poke(8 + 4 + 8, u32(2)) } }, /這條軌的編號（tkhd 的 track_ID）是 2/, '軌的編號不是 1');
  rejects({ change: { mvhd: poke(8 + 100 - 4, u32(3)) } }, /mvhd 的 next_track_ID 是 3/, 'next_track_ID 不是 2（原本有別的軌）');
  rejects({ change: { mvhd: poke(8 + 100 - 4, Buffer.from('text')) } }, /mvhd 的 next_track_ID 是 \d+/, 'next_track_ID 裡藏了字');
  rejects({ change: { tkhd: poke(8 + 4 + 20 + 16, u32(0)) } }, /tkhd 有旋轉或變形/, 'tkhd 的 matrix');
  rejects({ change: { mdhd: poke(8 + 4 + 16, u16(0x15c7)) } }, /mdhd 的語言欄位是 eng/, 'mdhd 的語言');
  rejects({ change: { mdhd: poke(8 + 4 + 18, u16(1)) } }, /mdhd 的保留欄位不是 0/, 'mdhd 的保留欄位');
  rejects({ change: { mdhd: poke(8, [0, 0, 0, 1]) } }, /mdhd 的 flags 不是 0/, 'mdhd 的 flags');
  for (const [offset, bytes, label] of [[8, [1], '保留欄位'], [8 + 6, [0, 2], 'data_reference_index'], [8 + 8, [9], 'pre_defined'], [8 + 28, [0, 0x60], '解析度'], [8 + 36, [1], '保留欄位'], [8 + 40, [0, 2], 'frame_count'], [8 + 74, [0, 0x20], 'depth'], [8 + 76, [0, 0], 'pre_defined']]) {
    rejects({ change: { avc1: poke(offset, bytes) } }, /avc1 的固定欄位不是預設值/, `avc1 的 ${label}`);
  }
  for (const type of ['stts', 'stss', 'stsc', 'stsz', 'stco', 'stsd']) { rejects({ change: { [type]: poke(8, [0, 0, 0, 1]) } }, new RegExp(`${type} 的 version／flags 不是 0`), `${type} 的 flags`); }
  // 允許的子方塊也只接受固定的寫法
  const avc1With = (extra) => ({ inAvc1: [extra] });
  rejects(avc1With(box('colr', Buffer.from('prof'), Buffer.alloc(128, 0x41))), /colr 的長度不對/, 'colr 放 ICC 色彩描述檔');
  rejects(avc1With(box('colr', Buffer.from('prof'), Buffer.alloc(7))), /colr 的種類是 prof，只接受 nclx/, 'colr 的種類不是 nclx');
  rejects(avc1With(box('colr', Buffer.from('nclc'), u16(1), u16(1), u16(1))), /colr 的長度不對/, 'colr 的 nclc 寫法');
  rejects(avc1With(box('colr', Buffer.from('nclx'), u16(0x7465), u16(1), u16(1), Buffer.from([0]))), /colr 的內容不是色彩的編號/, 'colr 的數字太大');
  rejects(avc1With(box('colr', Buffer.from('nclx'), u16(1), u16(1), u16(1), Buffer.from([0x41]))), /colr 的內容不是色彩的編號/, 'colr 最後的保留位元');
  rejects(avc1With(box('pasp', u32(2), u32(1))), /像素不是正方形（pasp 不是 1:1）/, 'pasp 2:1');
  rejects(avc1With(box('pasp', u32(0), u32(0))), /像素不是正方形/, 'pasp 0:0');
  rejects(avc1With(box('pasp', u32(1), u32(1), Buffer.from('hid!'))), /pasp 的長度不對/, 'pasp 後面多了位元組');
  rejects(avc1With(box('btrt', Buffer.alloc(12), Buffer.from('hid!'))), /btrt 的長度不對/, 'btrt 後面多了位元組');
  rejects(avc1With(box('btrt', Buffer.alloc(8))), /btrt 的長度不對/, 'btrt 太短');
  rejects(avc1With(box('clap', Buffer.alloc(32))), /avc1 裡有不允許的方塊 clap/, 'clap（另一種裁切）');
  rejects({ inStbl: [full('sdtp', 0, 0, Buffer.from('hidden text'))] }, /sdtp 的長度不對/, 'sdtp 的長度和格數不同');
  rejects({ inStbl: [full('sdtp', 0, 0, Buffer.from([0x20, 0x10, 0x41]))] }, /sdtp 的內容不對/, 'sdtp 裡別的數值');
  rejects({ inStbl: [full('sdtp', 0, 0, Buffer.from([0x10, 0x10, 0x10]))] }, /sdtp 的內容不對/, 'sdtp 把關鍵格寫成會參考別的格');
  rejects({ inStbl: [full('sdtp', 0, 1, Buffer.from([0x20, 0x10, 0x10]))] }, /sdtp 的內容不對/, 'sdtp 的 flags');
  // 用了 64 位元的長度寫法（mdat 以外）：多出來的 8 個位元組沒有用處
  const wide = (made) => Buffer.concat([u32(1), made.subarray(4, 8), u64(made.length + 8), made.subarray(8)]);
  for (const type of ['moov', 'stbl', 'stsz', 'avc1', 'avcC']) { rejects({ change: { [type]: wide } }, new RegExp(`${type} 用了 64 位元的長度寫法`), `${type} 用 64 位元的長度`); }
  // 時間：每一格一樣長，沒有長度是 0 的格
  rejects({ change: { stts: () => full('stts', 0, 0, u32(2), u32(2), u32(1000), u32(1), u32(0)) } }, /長度是 0 的格/, '最後一格的長度是 0');
  rejects({ change: { stts: () => full('stts', 0, 0, u32(2), u32(1), u32(1000), u32(2), u32(500)) } }, /每一格的時間長度不一樣/, '時間長度不一樣');
  rejects({ change: { stts: () => full('stts', 0, 0, u32(1), u32(2), u32(1000)) } }, /stts 說有 2 格，stsz 說有 3 格/, 'stts 與 stsz 的格數不同');
});

test('mvhd、tkhd、mdhd 寫的長度要和實際的格數一致（寫短了，播放器播不到的那幾格就看不到）', () => {
  accepts({ frames: 30 }, '30 格');
  rejects({ frames: 30, movieDuration: 300 }, /mvhd 寫的長度（0\.5 秒）和每一格加起來的（1 秒）不同/, 'mvhd 只寫一半');
  rejects({ frames: 30, movieDuration: 580 }, /mvhd 寫的長度/, 'mvhd 少一格');
  rejects({ frames: 30, movieDuration: 620 }, /mvhd 寫的長度/, 'mvhd 多一格');
  rejects({ frames: 30, trackDuration: 300 }, /tkhd 與 mvhd 寫的長度不同/, 'tkhd 和 mvhd 不同');
  rejects({ frames: 30, mediaDuration: 15000 }, /mdhd 寫的長度（15000）和每一格加起來的（30000）不同/, 'mdhd 只寫一半');
  rejects({ frames: 30, mediaDuration: 29000 }, /mdhd 寫的長度/, 'mdhd 少一格');
  accepts({ frames: 30, mediaDuration: 30001 }, '差距遠小於一格（有的程式會四捨五入）');
  rejects({ change: { mvhd: poke(8 + 4 + 8, u32(0)) } }, /mvhd 的時間刻度是 0/, 'mvhd 的時間刻度是 0');
  rejects({ change: { mdhd: poke(8 + 4 + 8, u32(0)) } }, /mdhd 的時間刻度是 0/, 'mdhd 的時間刻度是 0');
});

/* ---------- 壞掉的檔案：只回報，不會當掉 ---------- */

/** 不丟出例外、回傳的形狀正確；而且只要說「沒有問題」，就一定看過每一格（NAL 種類只有 1 與 5） */
function inspectSafely(buf, label) {
  let result;
  assert.doesNotThrow(() => { result = inspectMp4(buf); }, `${label}：inspectMp4 不該丟出例外`);
  assert.ok(result && Array.isArray(result.problems) && Array.isArray(result.notes) && result.info && typeof result.info === 'object', `${label}：回傳的形狀不對`);
  assert.ok(result.problems.every((p) => typeof p === 'string' && p.length > 0), `${label}：問題要是文字`);
  if (!result.problems.length) {
    assert.ok(result.info.frames > 0 && result.info.nalTypes && Object.keys(result.info.nalTypes).every((t) => t === '1' || t === '5'), `${label}：通過的檔案一定看過每一格`);
  }
  return result;
}

test('表格寫的筆數比方塊放得下的多：回報問題，不會當掉，也不會照那個數字配置記憶體', () => {
  const countAt = { stts: 12, stss: 12, stsc: 12, stsz: 16, stco: 12 };
  for (const [type, offset] of Object.entries(countAt)) {
    for (const count of [0xffffffff, 0x7fffffff, 0x10000000, 4, 0]) {
      const started = Date.now();
      const result = inspectSafely(build({ change: { [type]: poke(offset, u32(count)) } }), `${type} 的筆數寫成 ${count}`);
      assert.ok(result.problems.some((p) => new RegExp(`${type} 寫著有 ${count} [筆格]`).test(p)), `${type} 的筆數寫成 ${count}：${result.problems.join('｜')}`);
      assert.ok(Date.now() - started < 5000, `${type} 的筆數寫成 ${count}：不該花這麼久`);
    }
  }
  // 「每一格一樣大」的寫法沒有表，格數要另外擋：不可能比檔案放得下的還多
  for (const [uniform, count] of [[1, 0xffffffff], [100, 0xffffffff], [8, 0x20000000], [0x7fffffff, 3]]) {
    const result = inspectSafely(build({ change: { stsz: () => full('stsz', 0, 0, u32(uniform), u32(count)) } }), `每一格 ${uniform} 個位元組、共 ${count} 格`);
    assert.ok(result.problems.some((p) => /比整個檔案放得下的還多|有畫面的資料落在 mdat 外面/.test(p)), result.problems.join('｜'));
  }
  // 「每一格一樣大」而且真的對得上的檔案可以通過
  accepts({ samples: (i) => [slice({ idr: i === 0, size: i === 0 ? 19 : 20 })], change: { stsz: () => full('stsz', 0, 0, u32(26), u32(3)) } }, '每一格一樣大（26 個位元組）');
  rejects({ change: { stsd: poke(12, u32(0xffffffff)) } }, /stsd 有 1 筆樣本說明（寫的筆數是 4294967295）/, 'stsd 的筆數');
  rejects({ change: { dref: poke(12, u32(0xffffffff)) } }, /dref 指向檔案以外的資料/, 'dref 的筆數');
  // 位置寫到檔案外面
  for (const offset of [0xffffffff, 0x7fffffff, 100000]) { inspectSafely(build({ change: { stco: poke(16, u32(offset)) } }), `chunk 的位置寫成 ${offset}`); }
  rejects({ change: { stco: (made) => full('co64', 0, 0, u32(1), Buffer.from('ffffffffffffffff', 'hex')) } }, /有畫面的資料落在 mdat 外面/, 'co64 的位置是 64 位元的最大值');
  if (CLIPS.length) {
    const real = readClip(CLIPS[0]);
    const at = layout(real);
    for (const type of Object.keys(countAt)) {
      const touched = Buffer.from(real);
      touched.writeUInt32BE(0xffffffff, at[type].start + countAt[type]);
      const result = inspectSafely(touched, `真的短片：${type} 的筆數寫成最大值`);
      assert.ok(result.problems.length > 0);
    }
  }
});

test('檔案被截斷在任何位置：都回報問題，不會當掉', () => {
  // 組出來的檔案很小，每一個長度都試
  const small = build({ inAvc1: [box('colr', Buffer.from('nclx'), u16(1), u16(1), u16(1), Buffer.from([0]))], inStbl: [full('sdtp', 0, 0, Buffer.from([0x20, 0x10, 0x10]))] });
  assert.deepEqual(inspectMp4(small).problems, []);
  for (let length = 0; length < small.length; length += 1) {
    assert.ok(inspectSafely(small.subarray(0, length), `組出來的檔案截到 ${length}`).problems.length > 0, `截到 ${length} 個位元組還通過`);
  }
  // 真的短片：標頭每 61 個位元組截一次，再加上 mdat 裡的幾個位置
  for (const name of CLIPS.slice(0, 1)) {
    const real = readClip(name);
    const { mdat } = layout(real);
    const cuts = [];
    for (let length = 0; length <= mdat.body + 61; length += 61) { cuts.push(length); }
    cuts.push(mdat.start, mdat.start + 8, mdat.body, mdat.body + 1, mdat.body + 4, mdat.body + 5, mdat.body + 4096, Math.floor(real.length / 2), real.length - 4096, real.length - 5, real.length - 4, real.length - 1);
    for (const length of cuts) {
      assert.ok(inspectSafely(real.subarray(0, length), `${name} 截到 ${length}`).problems.length > 0, `${name} 截到 ${length} 個位元組還通過`);
    }
    // 截斷之後把 mdat 的長度改成剛好到檔尾（看起來像完整的檔案）：最後幾格的資料不見了，一樣過不了
    for (const lost of [1, 5, 4096]) {
      const cut = Buffer.from(real.subarray(0, real.length - lost));
      if (mdat.body - mdat.start === 16) { cut.writeBigUInt64BE(BigInt(cut.length - mdat.start), mdat.start + 8); } else { cut.writeUInt32BE(cut.length - mdat.start, mdat.start); }
      assert.ok(inspectSafely(cut, `${name} 少了最後 ${lost} 個位元組`).problems.length > 0);
    }
  }
});

test('把標頭的位元組隨便改掉（固定的亂數種子）：不會當掉，也不會因此跳過核對', () => {
  // 組出來的檔案：標頭的每一個位元組都改三種（最低的位元、最高的位元、全部反過來）
  const small = build({ inAvc1: [box('colr', Buffer.from('nclx'), u16(1), u16(1), u16(1), Buffer.from([0]))], inStbl: [full('sdtp', 0, 0, Buffer.from([0x20, 0x10, 0x10]))] });
  const work = Buffer.from(small);
  for (let offset = 0; offset < small.length; offset += 1) {
    for (const mask of [0x01, 0x80, 0xff]) {
      work[offset] ^= mask;
      inspectSafely(work, `組出來的檔案：位置 ${offset} 改掉 ${mask}`);
      work[offset] ^= mask;
    }
  }
  assert.ok(work.equals(small));
  // 真的短片：在標頭（mdat 之前）與 mdat 開頭的一小段裡隨機挑位置與數值，一次改一個、兩個或四個位元組
  for (const name of CLIPS.slice(0, 1)) {
    const real = readClip(name);
    const { mdat } = layout(real);
    const copy = Buffer.from(real);
    const random = randomFrom(20261223);
    let rejected = 0;
    const rounds = 1200;
    for (let round = 0; round < rounds; round += 1) {
      const changes = [];
      for (let k = [1, 1, 2, 4][random(4)]; k > 0; k -= 1) {
        const offset = random(mdat.body + 64);
        const mask = 1 + random(255);
        copy[offset] ^= mask;
        changes.push([offset, mask]);
      }
      if (inspectSafely(copy, `${name}：第 ${round + 1} 次（${changes.map(([o, m]) => `位置 ${o} 改掉 ${m}`).join('、')}）`).problems.length) { rejected += 1; }
      for (const [offset, mask] of changes) { copy[offset] ^= mask; }
    }
    assert.ok(copy.equals(real));
    // 大部分的改動都要被擋下來。會通過的只剩下改了也不影響內容的欄位（例如畫面資料本身、軌的編號）
    assert.ok(rejected >= rounds * 0.9, `${name}：${rounds} 次裡只擋下 ${rejected} 次`);
  }
});

test('不管收到什麼，inspectMp4 都不會丟出例外', () => {
  for (const value of [undefined, null, '', 'not a buffer', 0, {}, [], new Uint8Array(64), new ArrayBuffer(64)]) {
    let result;
    assert.doesNotThrow(() => { result = inspectMp4(value); });
    assert.ok(result.problems.length > 0 && /不是 MP4/.test(result.problems[0]));
  }
  const random = randomFrom(7);
  for (let round = 0; round < 300; round += 1) {
    const junk = Buffer.alloc(random(600));
    for (let i = 0; i < junk.length; i += 1) { junk[i] = random(256); }
    assert.ok(inspectSafely(junk, `亂數的內容（第 ${round + 1} 次）`).problems.length > 0);
    // 開頭是合法的 ftyp，後面是亂數
    assert.ok(inspectSafely(Buffer.concat([FTYP, junk]), `ftyp 加亂數（第 ${round + 1} 次）`).problems.length > 0);
    // 合法的檔案中間插進一段亂數
    const clean = build();
    const at = random(clean.length);
    assert.ok(inspectSafely(Buffer.concat([clean.subarray(0, at), junk.subarray(0, 1 + random(16)), clean.subarray(at)]), `中間插進亂數（第 ${round + 1} 次）`).problems.length > 0 || junk.length === 0);
  }
  // 故意讓讀取的函式出錯（正常的檔案不會走到這裡）：例外要被接住、寫成一條問題，不能讓檔案通過
  for (const method of ['readUInt32BE', 'readUInt16BE', 'readUIntBE', 'readInt32BE', 'readInt16BE', 'toString']) {
    const faulty = build();
    const original = faulty[method];
    let calls = 0;
    let failAt = Infinity;
    faulty[method] = function (...args) { calls += 1; if (calls >= failAt) { throw new RangeError('boom'); } return original.apply(this, args); };
    assert.deepEqual(inspectMp4(faulty).problems, []);
    assert.ok(calls >= 1, `檢查應該會用到 ${method}`);
    failAt = Math.ceil(calls / 2);   // 第二次：讀到一半的時候出錯
    calls = 0;
    const result = inspectSafely(faulty, `${method} 出錯`);
    assert.ok(result.problems.some((p) => /檢查到一半出錯（boom）/.test(p)), `${method} 出錯：${result.problems.join('｜')}`);
  }
  assert.ok(inspectSafely(Buffer.from('this is not a movie file at all, just text'), '文字檔').problems.some((p) => /不是 MP4/.test(p)));
  assert.ok(inspectSafely(Buffer.alloc(15), '太小').problems.some((p) => /不是 MP4/.test(p)));
  assert.ok(inspectSafely(Buffer.alloc(4096), '全部是 0').problems.length > 0);
  assert.ok(inspectSafely(Buffer.alloc(4096, 0xff), '全部是 0xFF').problems.length > 0);
});
