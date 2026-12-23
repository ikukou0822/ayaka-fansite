#!/usr/bin/env node
/* =====================================================================
   mp4-check.js — 檢查要公開的短片（MP4）裡只有「播放影像需要的資料」。

   用法：node scripts/mp4-check.js photos/calls/xxx.mp4 [更多檔案…]
         有問題時列出每一項並以 1 結束；沒有問題時列出這支短片的基本資料。
   也當成模組給 test/ 裡的測試用：require('./scripts/mp4-check.js').inspectMp4(buffer)。
   inspectMp4 對任何內容都只回報、不丟出例外：讀不懂的地方一律算問題。

   為什麼要逐個方塊（box）讀：影片檔可以帶音軌、字幕軌、拍攝地點、裝置型號、建立時間、標題、縮圖，
   「把音軌拿掉」如果只改了目錄（moov），聲音的資料還會留在 mdat 裡。所以這裡不是只找幾種常見的中繼資料，
   而是列出允許的方塊、每個欄位允許的內容，其他一律算有問題；並且核對 mdat 裡的每一個位元組都屬於那一條視訊軌的某一格，
   而每一格裡只有畫面。
   只看檔案的結構，不解碼影像；不需要任何套件。所以它確認的是「檔案裡除了畫面的資料以外沒有別的東西」；
   畫面裡拍到什麼，還是要逐格看過。

   允許的內容（其餘都是問題）：
   - 最上層：開頭是唯一的一個 ftyp（種類只能是下面 FTYP 列的），再來 moov、mdat 各一個，moov 在 mdat 前面
     （先讀到目錄，瀏覽器才能邊下載邊播放）；另外允許內容全部是 0 的 free／skip（清掉某個方塊之後留下的空位）。
     檔尾不能有多出來的資料。
   - moov：mvhd 與「一條」trak。沒有 udta、meta（標題、地點、裝置、日期都放在這兩種裡）。
   - 那一條軌：H.264（avc1）視訊，yuv420p 8 bit，沒有旋轉、沒有 edit list，第一格是關鍵格，每一格的時間長度相同；
     mvhd、tkhd、mdhd 寫的長度和實際的格數一致（不然播放器播不到的那幾格，逐格檢查時也看不到）。
   - 每一種方塊最多一個，長度剛好（多出來的位元組可以藏東西），保留欄位是 0，表格的筆數和方塊的長度對得上。
   - 建立時間與修改時間（mvhd、tkhd、mdhd）都是 0。
   - 會留下文字的欄位只有兩個，內容固定：hdlr 的名稱只能是「VideoHandler」，avc1 的編碼器名稱要是空的
     （這兩個欄位平常寫的是輸出檔案的程式或裝置）。
   - 解碼設定（avcC）裡剛好一組 SPS 與 PPS，從頭讀到尾。SPS 寫的畫面大小扣掉裁切之後要等於顯示的大小，
     而且每個方向裁掉的不到 16 px（一個 macroblock，對齊用）。不查這一項的話，只改裁切的數字，
     沒顯示出來的畫面就還留在檔案裡。
   - 視訊資料裡每一格只有畫面（NAL 單元的種類只能是 1 與 5），而且剛好一張。
     SEI（編碼器的參數、隱藏字幕、使用者資料都放在這裡）、AUD、filler、夾在裡面的 SPS／PPS 都不能有。
   ===================================================================== */
'use strict';
const fs = require('node:fs');

// 容器：裡面還有方塊，要往下讀。右邊是允許出現在裡面的方塊。
const ALLOWED = {
  '': ['ftyp', 'moov', 'mdat', 'free', 'skip'],
  moov: ['mvhd', 'trak'],
  trak: ['tkhd', 'mdia'],
  mdia: ['mdhd', 'hdlr', 'minf'],
  minf: ['vmhd', 'dinf', 'stbl'],
  dinf: ['dref'],
  stbl: ['stsd', 'stts', 'stss', 'stsc', 'stsz', 'stco', 'co64', 'sdtp'],
};
// 視訊樣本說明（avc1）裡允許的子方塊
const ALLOWED_IN_AVC1 = ['avcC', 'pasp', 'colr', 'btrt'];
const WHY = {
  udta: '使用者資料（標題、地點、裝置、日期、縮圖都可能在這裡）',
  meta: '中繼資料',
  uuid: '自訂的資料（XMP 等）',
  edts: 'edit list（開頭被位移或剪接的紀錄）',
  iods: '物件描述',
  wide: 'QuickTime 的保留空位',
  moof: '分段的 MP4（fragmented）',
  mvex: '分段的 MP4（fragmented）',
  sidx: '分段的 MP4（fragmented）',
  mfra: '分段的 MP4（fragmented）',
  tref: '軌道之間的參照',
  ctts: 'B-frame 的時間位移（規格要求不用 B-frame）',
  cslg: 'B-frame 的時間位移',
  sgpd: '樣本分組', sbgp: '樣本分組', subs: '子樣本', saiz: '加密資訊', saio: '加密資訊',
};
const IDENTITY = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];

// ftyp（容器的種類）只接受明確列出來的寫法，就是目前三支短片的寫法：major 是 mp42、minor 是 1、相容的種類是 isom／mp41／mp42。
// 別的程式輸出的檔案會寫別的種類（例如 isom、iso2、avc1）。要放那樣的檔案時，先看過那支檔案，再把它的種類加進來。
const FTYP = { major: ['mp42'], minor: [1], compatible: ['isom', 'mp41', 'mp42'] };
const FTYP_MAX = 8 + 4 * FTYP.compatible.length;   // ftyp 的內容最多幾個位元組：major、minor，加上清單裡的種類各一次
// 會留下文字的欄位，內容固定
const HANDLER_NAME = 'VideoHandler';
const HANDLER_NAME_MAX = 32;     // hdlr 的名稱欄位最多幾個位元組（含後面補的 0）
// H.264
const PROFILES = [66, 77, 100];  // Baseline、Main、High
const MAX_LEVEL_IDC = 40;        // level 4.0 以下（目前三支都是 3.1；和照片一樣大的 1200×1600 需要 4.0）
const NAL_LENGTH_SIZE = 4;       // 每個 NAL 單元前面的長度欄位是幾個位元組
// SPS 在這些 profile 會多幾個欄位（色度取樣、位元深度、scaling list）。這裡只接受 PROFILES 那三種；列齊是為了讀得懂再回報
const PROFILES_WITH_CHROMA = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135];
const NAL_NAMES = {
  2: '分割的 slice', 3: '分割的 slice', 4: '分割的 slice',
  6: 'SEI：編碼器的參數、隱藏字幕、使用者資料都放在這裡',
  7: 'SPS', 8: 'PPS', 9: 'AUD', 10: '序列結束', 11: '串流結束', 12: 'filler，填充用的資料', 13: 'SPS 的延伸', 19: '輔助畫面',
};

function fourcc(buf, pos) { return buf.toString('latin1', pos, pos + 4); }
function printable(str) { return str.replace(/[^\x20-\x7e]/g, '?'); }
/** 方塊的內容（標頭之後）有幾個位元組 */
function payload(box) { return box.end - box.body; }
function allZero(buf, start, end) {
  for (let p = start; p < end; p += 1) { if (buf[p] !== 0) { return false; } }
  return true;
}

/** 讀出 [start, end) 這一段裡的方塊：[{ type, start, end, body }]。結構讀不懂時把原因放進 problems 並停止。 */
function readBoxes(buf, start, end, where, problems) {
  const out = [];
  let pos = start;
  while (pos < end) {
    if (pos + 8 > end) { problems.push(`${where || '最上層'}：位置 ${pos} 之後剩下 ${end - pos} 個位元組，不是完整的方塊`); break; }
    let size = buf.readUInt32BE(pos);
    const type = fourcc(buf, pos + 4);
    let header = 8;
    if (size === 1) {
      if (pos + 16 > end) { problems.push(`${where || '最上層'}：${printable(type)} 的 64 位元長度讀不完整`); break; }
      const big = buf.readBigUInt64BE(pos + 8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) { problems.push(`${where || '最上層'}：${printable(type)} 的長度不合理`); break; }
      size = Number(big);
      header = 16;
    } else if (size === 0) {
      problems.push(`${where || '最上層'}：${printable(type)} 的長度寫成 0（延伸到檔尾），請寫出實際的長度`);
      break;
    }
    if (size < header || pos + size > end) { problems.push(`${where || '最上層'}：${printable(type)} 的長度不對（位置 ${pos}，長度 ${size}）`); break; }
    if (!/^[\x20-\x7e]{4}$/.test(type)) { problems.push(`${where || '最上層'}：位置 ${pos} 的方塊名稱不是文字`); break; }
    out.push({ type, start: pos, end: pos + size, body: pos + header });
    pos += size;
  }
  return out;
}

/** 只有 mdat 可以用 64 位元的長度寫法（它可能很大）；別的方塊這樣寫，只是多出 8 個沒有用處的位元組 */
function plainHeaders(boxes, problems) {
  for (const box of boxes) {
    if (box.type !== 'mdat' && box.body - box.start !== 8) { problems.push(`${box.type} 用了 64 位元的長度寫法（只有 mdat 可以這樣寫）`); }
  }
}
function checkAllowed(boxes, parent, problems) {
  const allowed = ALLOWED[parent];
  for (const box of boxes) {
    if (!allowed.includes(box.type)) {
      problems.push(`${parent || '最上層'} 裡有不允許的方塊 ${box.type}${WHY[box.type] ? `：${WHY[box.type]}` : ''}`);
    }
  }
  plainHeaders(boxes, problems);
}
function only(boxes, type, parent, problems, { optional = false } = {}) {
  const found = boxes.filter((b) => b.type === type);
  if (found.length > 1) { problems.push(`${parent} 裡有 ${found.length} 個 ${type}，應該只有一個`); }
  if (!found.length && !optional) { problems.push(`${parent} 裡沒有 ${type}`); }
  return found[0] || null;
}

/** 葉子方塊的內容（標頭之後）要剛好是 size 個位元組。不對時寫進 problems 並回傳 false，呼叫的地方就不讀它的欄位。 */
function exact(box, size, problems) {
  if (payload(box) === size) { return true; }
  problems.push(`${box.type} 的長度不對：內容有 ${payload(box)} 個位元組，應該是 ${size} 個（少了讀不完整，多出來的位元組可以藏資料）`);
  return false;
}
/**
 * 有時間欄位的方塊（mvhd、tkhd、mdhd）：version 0 的時間是 32 位元，version 1 是 64 位元，方塊的長度要和 version 對得上。
 * 回傳 true 才可以讀它的欄位。
 */
function versioned(buf, box, size0, size1, problems) {
  if (payload(box) < 4) { problems.push(`${box.type} 太短，讀不完整`); return false; }
  const version = buf[box.body];
  if (version > 1) { problems.push(`${box.type} 的 version 是 ${version}，看不懂`); return false; }
  return exact(box, version === 1 ? size1 : size0, problems);
}
/**
 * 表格類的方塊：version/flags(4)、（stsz 多一個固定欄位）、筆數(4)，然後每筆 entrySize 個位元組。fixed 是表格之前的位元組數。
 * version 與 flags 要是 0，筆數要和方塊的長度剛好對得上：筆數寫得比放得下的多，會讀到別的方塊去；寫得少，後面就多出可以藏資料的位元組。
 * 回傳 { count, first }（first 是第一筆的位置）；不對時寫進 problems 並回傳 null。
 * 通過之後 count 不會超過方塊實際放得下的筆數，照它配置記憶體是安全的。
 */
function table(buf, box, fixed, entrySize, problems) {
  if (payload(box) < fixed) { problems.push(`${box.type} 太短，讀不完整`); return null; }
  if (buf.readUInt32BE(box.body) !== 0) { problems.push(`${box.type} 的 version／flags 不是 0`); return null; }
  const count = buf.readUInt32BE(box.body + fixed - 4);
  if (payload(box) !== fixed + count * entrySize) {
    problems.push(`${box.type} 寫著有 ${count} 筆，和它的長度（內容 ${payload(box)} 個位元組）對不起來`);
    return null;
  }
  return { count, first: box.body + fixed };
}

/**
 * version/flags 之後的時間欄位：version 1 是 64 位元。回傳 { creation, modification, timescale, duration, next }（next 是後面欄位的位置）。
 * 呼叫前要先用 versioned() 確認長度。
 */
function readTimes(buf, box, { hasTrackId = false } = {}) {
  const version = buf[box.body];
  let pos = box.body + 4;
  const read = () => {
    if (version === 1) { const v = Number(buf.readBigUInt64BE(pos)); pos += 8; return v; }
    const v = buf.readUInt32BE(pos); pos += 4; return v;
  };
  const creation = read();
  const modification = read();
  let timescale = null;
  let trackId = null;
  let reserved = 0;
  if (hasTrackId) { trackId = buf.readUInt32BE(pos); reserved = buf.readUInt32BE(pos + 4); pos += 8; } else { timescale = buf.readUInt32BE(pos); pos += 4; }
  const duration = read();
  return { version, creation, modification, timescale, trackId, reserved, duration, next: pos };
}

function readMatrix(buf, pos) {
  const m = [];
  for (let i = 0; i < 9; i += 1) { m.push(buf.readInt32BE(pos + i * 4)); }
  return m;
}

/* ---------- H.264：SPS、PPS 與 slice 的開頭（只讀欄位，不解碼畫面） ---------- */

/** SPS／PPS／slice 讀不下去時丟出來，由呼叫的地方接住，寫成一條問題 */
class Unreadable extends Error {}

/** NAL 單元的內容去掉 emulation prevention（00 00 03 的那個 03）。配置的大小就是實際的位元組數。 */
function unescapeRbsp(buf, start, end) {
  const out = Buffer.alloc(Math.max(0, end - start));
  let length = 0;
  let zeros = 0;
  for (let p = start; p < end; p += 1) {
    const value = buf[p];
    if (zeros >= 2 && value === 3) { zeros = 0; continue; }
    out[length] = value;
    length += 1;
    zeros = value === 0 ? zeros + 1 : 0;
  }
  return out.subarray(0, length);
}

/** 逐位元讀：u(n) 是 n 個位元的整數，ue()／se() 是 Exp-Golomb 編碼的整數（H.264 規格 9.1）。讀超過結尾就丟出 Unreadable。 */
function bitReader(data) {
  let pos = 0;
  const size = data.length * 8;
  const bit = () => {
    if (pos >= size) { throw new Unreadable('讀到結尾還沒讀完'); }
    const value = (data[pos >> 3] >> (7 - (pos & 7))) & 1;
    pos += 1;
    return value;
  };
  const u = (n) => { let value = 0; for (let i = 0; i < n; i += 1) { value = value * 2 + bit(); } return value; };
  const ue = () => {
    let zeros = 0;
    while (bit() === 0) { zeros += 1; if (zeros > 32) { throw new Unreadable('數字太大'); } }
    return 2 ** zeros - 1 + u(zeros);
  };
  const se = () => { const k = ue(); return k % 2 ? (k + 1) / 2 : -(k / 2); };
  return { u, ue, se, position: () => pos };
}

/**
 * SPS／PPS 的結尾：內容之後是一個 1（停止位元），再用 0 補到整數個位元組，然後就結束。回傳停止位元在第幾個位元。
 * 最後一個位元組是 0 表示後面多了東西（規格不允許），讀不懂。
 */
function stopBit(data) {
  if (!data.length || data[data.length - 1] === 0) { throw new Unreadable('結尾沒有停止位元，或後面多了位元組'); }
  const last = data[data.length - 1];
  let low = 0;
  while (!((last >> low) & 1)) { low += 1; }
  return (data.length - 1) * 8 + (7 - low);
}

function skipScalingList(bits, size) {
  let last = 8;
  let next = 8;
  for (let i = 0; i < size; i += 1) {
    if (next !== 0) {
      const delta = bits.se();
      if (delta < -128 || delta > 127) { throw new Unreadable('scaling list 的數值超出範圍'); }
      next = (last + delta + 256) % 256;
    }
    last = next === 0 ? last : next;
  }
}
function skipHrd(bits) {
  const count = bits.ue() + 1;                       // cpb_cnt_minus1
  if (count > 32) { throw new Unreadable('HRD 的筆數超出範圍'); }
  bits.u(8);                                         // bit_rate_scale、cpb_size_scale
  for (let i = 0; i < count; i += 1) { bits.ue(); bits.ue(); bits.u(1); }
  bits.u(20);                                        // 四個長度欄位，各 5 個位元
}

/**
 * 讀 SPS（序列的設定）。[start, end) 是整個 NAL 單元，含第一個位元組。
 * 回傳 { profile, constraints, level, id, chroma, lumaDepth, chromaDepth, frameMbsOnly, codedWidth, codedHeight, crop, squarePixels, sizeInMbs }；
 * crop 是四邊裁掉的像素數。讀不懂就丟出 Unreadable。
 */
function parseSps(buf, start, end) {
  if (end - start < 5) { throw new Unreadable('太短'); }
  if ((buf[start] & 0x80) || (buf[start] & 0x1f) !== 7) { throw new Unreadable('開頭不是 SPS 的 NAL 標頭'); }
  const data = unescapeRbsp(buf, start + 1, end);
  const stop = stopBit(data);
  const bits = bitReader(data);
  const sps = { profile: bits.u(8), constraints: bits.u(8), level: bits.u(8), id: bits.ue(), chroma: 1, separatePlanes: 0, lumaDepth: 8, chromaDepth: 8 };
  if (sps.id > 31) { throw new Unreadable('SPS 的編號超出範圍'); }
  if (PROFILES_WITH_CHROMA.includes(sps.profile)) {
    sps.chroma = bits.ue();                          // chroma_format_idc
    if (sps.chroma > 3) { throw new Unreadable('chroma_format_idc 超出範圍'); }
    if (sps.chroma === 3) { sps.separatePlanes = bits.u(1); }
    sps.lumaDepth = 8 + bits.ue();
    sps.chromaDepth = 8 + bits.ue();
    bits.u(1);                                       // qpprime_y_zero_transform_bypass_flag
    if (bits.u(1)) {                                 // seq_scaling_matrix_present_flag
      for (let i = 0; i < (sps.chroma !== 3 ? 8 : 12); i += 1) { if (bits.u(1)) { skipScalingList(bits, i < 6 ? 16 : 64); } }
    }
  }
  if (bits.ue() > 12) { throw new Unreadable('log2_max_frame_num 超出範圍'); }
  const pocType = bits.ue();                         // pic_order_cnt_type
  if (pocType === 0) {
    if (bits.ue() > 12) { throw new Unreadable('log2_max_pic_order_cnt_lsb 超出範圍'); }
  } else if (pocType === 1) {
    bits.u(1); bits.se(); bits.se();
    const cycle = bits.ue();
    if (cycle > 255) { throw new Unreadable('num_ref_frames_in_pic_order_cnt_cycle 超出範圍'); }
    for (let i = 0; i < cycle; i += 1) { bits.se(); }
  } else if (pocType !== 2) {
    throw new Unreadable(`pic_order_cnt_type 是 ${pocType}`);
  }
  bits.ue();                                         // max_num_ref_frames
  bits.u(1);                                         // gaps_in_frame_num_value_allowed_flag
  const widthInMbs = bits.ue() + 1;
  const heightInMapUnits = bits.ue() + 1;
  if (widthInMbs > 1024 || heightInMapUnits > 1024) { throw new Unreadable('畫面大小不合理'); }
  sps.frameMbsOnly = bits.u(1);
  if (!sps.frameMbsOnly) { bits.u(1); }              // mb_adaptive_frame_field_flag
  bits.u(1);                                         // direct_8x8_inference_flag
  const offsets = { left: 0, right: 0, top: 0, bottom: 0 };
  if (bits.u(1)) {                                   // frame_cropping_flag
    offsets.left = bits.ue(); offsets.right = bits.ue(); offsets.top = bits.ue(); offsets.bottom = bits.ue();
  }
  sps.squarePixels = true;
  if (bits.u(1)) {                                   // vui_parameters_present_flag
    if (bits.u(1)) {                                 // 像素的長寬比：0 是沒有指定，1 是 1:1，255 是自己寫兩個數字
      const idc = bits.u(8);
      if (idc === 255) { const w = bits.u(16); const h = bits.u(16); sps.squarePixels = w === h && w > 0; } else { sps.squarePixels = idc <= 1; }
    }
    if (bits.u(1)) { bits.u(1); }                    // overscan
    if (bits.u(1)) { bits.u(4); if (bits.u(1)) { bits.u(24); } }   // 視訊格式、full range、色彩的三個數字
    if (bits.u(1)) { bits.ue(); bits.ue(); }         // 色度取樣的位置
    if (bits.u(1)) { bits.u(32); bits.u(32); bits.u(1); }          // 時間資訊
    const nalHrd = bits.u(1);
    if (nalHrd) { skipHrd(bits); }
    const vclHrd = bits.u(1);
    if (vclHrd) { skipHrd(bits); }
    if (nalHrd || vclHrd) { bits.u(1); }
    bits.u(1);                                       // pic_struct_present_flag
    if (bits.u(1)) { bits.u(1); for (let i = 0; i < 6; i += 1) { bits.ue(); } }   // bitstream_restriction
  }
  if (bits.position() !== stop) { throw new Unreadable('內容之後還有多出來的位元'); }
  // 畫面以 16×16 的 macroblock 為單位；裁切的單位在 4:2:0 是 2 px
  const frameHeightFactor = 2 - sps.frameMbsOnly;
  const plain = sps.chroma === 0 || sps.separatePlanes === 1;
  const unitX = plain || sps.chroma === 3 ? 1 : 2;
  const unitY = (plain || sps.chroma !== 1 ? 1 : 2) * frameHeightFactor;
  sps.codedWidth = widthInMbs * 16;
  sps.codedHeight = heightInMapUnits * 16 * frameHeightFactor;
  sps.sizeInMbs = widthInMbs * heightInMapUnits * frameHeightFactor;
  sps.crop = { left: offsets.left * unitX, right: offsets.right * unitX, top: offsets.top * unitY, bottom: offsets.bottom * unitY };
  return sps;
}

/** 讀 PPS（畫面的設定），一樣要剛好讀到結尾。回傳 { id, spsId, redundant }。讀不懂就丟出 Unreadable。 */
function parsePps(buf, start, end, chroma) {
  if (end - start < 2) { throw new Unreadable('太短'); }
  if ((buf[start] & 0x80) || (buf[start] & 0x1f) !== 8) { throw new Unreadable('開頭不是 PPS 的 NAL 標頭'); }
  const data = unescapeRbsp(buf, start + 1, end);
  const stop = stopBit(data);
  const bits = bitReader(data);
  const pps = { id: bits.ue(), spsId: bits.ue() };
  if (pps.id > 255 || pps.spsId > 31) { throw new Unreadable('編號超出範圍'); }
  bits.u(2);                                         // entropy_coding_mode_flag、bottom_field_pic_order_in_frame_present_flag
  if (bits.ue() !== 0) { throw new Unreadable('用了 slice group（FMO），這裡不支援'); }
  if (bits.ue() > 31 || bits.ue() > 31) { throw new Unreadable('num_ref_idx 超出範圍'); }
  bits.u(3);                                         // weighted_pred_flag、weighted_bipred_idc
  bits.se(); bits.se(); bits.se();                   // pic_init_qp、pic_init_qs、chroma_qp_index_offset
  bits.u(2);                                         // deblocking_filter_control_present_flag、constrained_intra_pred_flag
  pps.redundant = bits.u(1);                         // redundant_pic_cnt_present_flag
  if (bits.position() < stop) {                      // 後面還有內容：8×8 transform 與第二個色度 QP 位移
    const transform8x8 = bits.u(1);
    if (bits.u(1)) {                                 // pic_scaling_matrix_present_flag
      for (let i = 0; i < 6 + (chroma !== 3 ? 2 : 6) * transform8x8; i += 1) { if (bits.u(1)) { skipScalingList(bits, i < 6 ? 16 : 64); } }
    }
    bits.se();
  }
  if (bits.position() !== stop) { throw new Unreadable('內容之後還有多出來的位元'); }
  return pps;
}

/** slice 開頭的三個欄位：first_mb_in_slice（從畫面的第幾個 macroblock 開始）、slice_type、用哪一組 PPS。讀不懂回傳 null。 */
function sliceStart(buf, start, end) {
  try {
    const bits = bitReader(unescapeRbsp(buf, start, Math.min(end, start + 24)));
    return { firstMb: bits.ue(), type: bits.ue(), pps: bits.ue() };
  } catch (error) {
    if (error instanceof Unreadable) { return null; }
    throw error;
  }
}

/** SEI 這個 NAL 裡每一則訊息的種類。SEI 本身就不允許，這裡只是為了把問題說清楚；讀不懂的部分略過。 */
function seiPayloadTypes(buf, start, end) {
  const data = unescapeRbsp(buf, start, end);
  let stop = data.length;
  while (stop > 0 && data[stop - 1] === 0) { stop -= 1; }
  if (stop > 0 && data[stop - 1] === 0x80) { stop -= 1; }   // 結尾的停止位元
  const types = [];
  let p = 0;
  while (p < stop) {
    // 每一則是「種類、長度、內容」；種類與長度用 0xFF 連加
    let type = 0;
    while (p < stop && data[p] === 0xff) { type += 255; p += 1; }
    if (p >= stop) { break; }
    type += data[p]; p += 1;
    let size = 0;
    while (p < stop && data[p] === 0xff) { size += 255; p += 1; }
    if (p >= stop) { break; }
    size += data[p]; p += 1;
    types.push(type);
    p += size;
  }
  return types;
}

/**
 * avcC（解碼設定）：從頭讀到尾。剛好一組 SPS 與 PPS；保留的位元照規格都是 1；最後不能有多出來的位元組。
 * 回傳 { lengthSize, sps, pps }（讀不懂的是 null）；整個讀不下去回傳 null。info 會填上 profile 與 level。
 */
function readAvcC(buf, avcC, problems, info) {
  const end = avcC.end;
  let p = avcC.body;
  if (payload(avcC) < 7) { problems.push('avcC 太短，讀不完整'); return null; }
  if (buf[p] !== 1) { problems.push(`avcC 的版本是 ${buf[p]}，看不懂`); return null; }
  const head = { profile: buf[p + 1], constraints: buf[p + 2], level: buf[p + 3] };
  info.profile = head.profile;
  info.level = head.level / 10;
  if (!PROFILES.includes(head.profile)) { problems.push(`H.264 的 profile 是 ${head.profile}，規格要求 Baseline（66）、Main（77）或 High（100）`); }
  if (head.level > MAX_LEVEL_IDC) { problems.push(`H.264 的 level 是 ${info.level}，上限是 ${MAX_LEVEL_IDC / 10}`); }
  if ((buf[p + 4] & 0xfc) !== 0xfc || (buf[p + 5] & 0xe0) !== 0xe0) { problems.push('avcC 的保留位元不是 1'); }
  const lengthSize = (buf[p + 4] & 3) + 1;
  if (lengthSize !== NAL_LENGTH_SIZE) { problems.push(`NAL 單元的長度欄位是 ${lengthSize} 個位元組，這裡只接受 ${NAL_LENGTH_SIZE} 個`); }
  const spsCount = buf[p + 5] & 0x1f;
  p += 6;
  const result = { lengthSize, sps: null, pps: null };
  if (spsCount !== 1) { problems.push(`avcC 裡有 ${spsCount} 組 SPS，應該剛好一組`); return result; }
  if (p + 2 > end) { problems.push('avcC 讀不完整（SPS 的長度）'); return result; }
  const spsEnd = p + 2 + buf.readUInt16BE(p);
  if (spsEnd > end) { problems.push('avcC 裡 SPS 的長度超出方塊'); return result; }
  const spsStart = p + 2;
  p = spsEnd;
  if (p + 1 > end) { problems.push('avcC 讀不完整（PPS 的數量）'); return result; }
  const ppsCount = buf[p];
  p += 1;
  if (ppsCount !== 1) { problems.push(`avcC 裡有 ${ppsCount} 組 PPS，應該剛好一組`); return result; }
  if (p + 2 > end) { problems.push('avcC 讀不完整（PPS 的長度）'); return result; }
  const ppsEnd = p + 2 + buf.readUInt16BE(p);
  if (ppsEnd > end) { problems.push('avcC 裡 PPS 的長度超出方塊'); return result; }
  const ppsStart = p + 2;
  p = ppsEnd;

  try {
    result.sps = parseSps(buf, spsStart, spsEnd);
  } catch (error) {
    if (!(error instanceof Unreadable)) { throw error; }
    problems.push(`SPS 讀不懂（${error.message}）：沒辦法確認畫面的大小與裁切`);
  }
  const sps = result.sps;
  if (sps) {
    if (sps.profile !== head.profile || sps.constraints !== head.constraints || sps.level !== head.level) { problems.push('avcC 開頭寫的 profile／level 和 SPS 裡的不同'); }
    if (sps.constraints & 3) { problems.push('SPS 的保留位元不是 0'); }
    if (sps.chroma !== 1) { problems.push('色度取樣不是 4:2:0（請用 yuv420p）'); }
    if (sps.lumaDepth !== 8 || sps.chromaDepth !== 8) { problems.push(`位元深度是 ${sps.lumaDepth} bit，規格要求 8 bit`); }
    if (!sps.frameMbsOnly) { problems.push('畫面是交錯的（SPS 的 frame_mbs_only_flag 是 0）：請輸出成逐行掃描'); }
    if (!sps.squarePixels) { problems.push('像素不是正方形（SPS 裡寫的長寬比不是 1:1）'); }
    try {
      result.pps = parsePps(buf, ppsStart, ppsEnd, sps.chroma);
    } catch (error) {
      if (!(error instanceof Unreadable)) { throw error; }
      problems.push(`PPS 讀不懂（${error.message}）`);
    }
    if (result.pps && result.pps.spsId !== sps.id) { problems.push('PPS 指到的不是 avcC 裡的那一組 SPS'); }
    if (result.pps && result.pps.redundant) { problems.push('PPS 允許重複的畫面（redundant picture）：每一格只能有一張畫面'); }
  }

  // High profile 的 avcC 最後有色度取樣與位元深度（保留的位元都是 1），以及「SPS 延伸」的數量（要是 0）
  if (head.profile === 100) {
    if (p + 4 > end) {
      problems.push('avcC 讀不完整（High profile 最後的色度取樣與位元深度）');
      return result;
    }
    if ((buf[p] & 0xfc) !== 0xfc || (buf[p + 1] & 0xf8) !== 0xf8 || (buf[p + 2] & 0xf8) !== 0xf8) { problems.push('avcC 的保留位元不是 1'); }
    const chroma = buf[p] & 3;
    const lumaDepth = (buf[p + 1] & 7) + 8;
    const chromaDepth = (buf[p + 2] & 7) + 8;
    if (chroma !== 1) { problems.push('色度取樣不是 4:2:0（請用 yuv420p）'); }
    if (lumaDepth !== 8 || chromaDepth !== 8) { problems.push(`位元深度是 ${lumaDepth} bit，規格要求 8 bit`); }
    if (sps && (sps.chroma !== chroma || sps.lumaDepth !== lumaDepth || sps.chromaDepth !== chromaDepth)) { problems.push('avcC 最後寫的色度取樣／位元深度和 SPS 裡的不同'); }
    if (buf[p + 3] !== 0) { problems.push(`avcC 裡有 ${buf[p + 3]} 組 SPS 的延伸，應該沒有`); }
    p += 4;
  }
  if (p !== end) { problems.push(`avcC 的最後多出 ${end - p} 個位元組`); }
  return result;
}

/** 「第 1、61、121 格」這樣的說法；太多時只列前幾個 */
function frameList(list) {
  const unique = Array.from(new Set(list));
  return `第 ${unique.slice(0, 5).join('、')} 格${unique.length > 5 ? `等 ${unique.length} 格` : ''}`;
}

/**
 * 視訊資料：每一格（sample）是一串「4 個位元組的長度＋NAL 單元」。只允許畫面：種類 1 是一般的格，種類 5 是關鍵格（IDR）。
 * 每一格剛好一張畫面：第一個 slice 從畫面的開頭開始，同一格裡後面的 slice 依序往下。
 * sync 是 stss 列出的關鍵格（Set）；null 表示沒有 stss（每一格都是關鍵格）；undefined 表示 stss 讀不懂，不比對。
 * 整個讀得完回傳 true（各種問題已經寫進 problems）；NAL 的長度和每一格的大小對不起來時回傳 false。
 */
function scanSamples(buf, ranges, sync, sps, pps, problems, info) {
  const nalTypes = {};
  const sei = {};
  const bad = { forbidden: [], empty: [], order: [], header: [], kind: [], pps: [], key: [] };
  // 每一格加起來不會比整個檔案大（不然就是位置互相重疊）。先擋掉，下面才不會把同一段資料重複讀很多次
  let total = 0;
  for (const range of ranges) { total += range.end - range.start; }
  if (total > buf.length) { return false; }
  for (let i = 0; i < ranges.length; i += 1) {
    const range = ranges[i];
    if (range.start < 0 || range.start > range.end || range.end > buf.length) { return false; }
    let pos = range.start;
    let idr = 0;
    let plain = 0;
    let lastMb = -1;
    while (pos < range.end) {
      if (pos + NAL_LENGTH_SIZE > range.end) { return false; }
      const length = buf.readUInt32BE(pos);
      pos += NAL_LENGTH_SIZE;
      if (length < 1 || pos + length > range.end) { return false; }
      const type = buf[pos] & 0x1f;
      nalTypes[type] = (nalTypes[type] || 0) + 1;
      if (buf[pos] & 0x80) { bad.forbidden.push(i + 1); }
      if (type === 1 || type === 5) {
        if (type === 5) { idr += 1; } else { plain += 1; }
        const head = sliceStart(buf, pos + 1, pos + length);
        if (!head) {
          bad.header.push(i + 1);
        } else {
          if ((lastMb < 0 ? head.firstMb !== 0 : head.firstMb <= lastMb) || (sps && head.firstMb >= sps.sizeInMbs)) { bad.order.push(i + 1); }
          lastMb = head.firstMb;
          // slice_type：0／5 是 P，1／6 是 B，2／7 是 I，其餘是 SP／SI。IDR 只能是 I
          const kind = head.type % 5;
          if (head.type > 9 || (kind !== 0 && kind !== 2) || (type === 5 && kind !== 2)) { bad.kind.push(i + 1); }
          if (pps && head.pps !== pps.id) { bad.pps.push(i + 1); }
        }
      } else if (type === 6) {
        for (const payloadType of seiPayloadTypes(buf, pos + 1, pos + length)) { sei[payloadType] = (sei[payloadType] || 0) + 1; }
      }
      pos += length;
    }
    if (idr + plain === 0) { bad.empty.push(i + 1); }
    if (sync !== undefined) {
      const key = sync === null || sync.has(i + 1);
      if (key ? (idr === 0 || plain > 0) : idr > 0) { bad.key.push(i + 1); }
    }
    if (i === 0 && (idr === 0 || plain > 0)) { problems.push('第一格的畫面不是 IDR（關鍵格）：短片要從關鍵格開始'); }
  }

  info.nalTypes = nalTypes;
  if (Object.keys(sei).length) { info.seiTypes = sei; }
  const others = Object.keys(nalTypes).map(Number).filter((t) => t !== 1 && t !== 5).sort((a, b) => a - b);
  if (others.length) {
    problems.push(`視訊資料裡有畫面以外的 NAL 單元：${others.map((t) => `種類 ${t}${NAL_NAMES[t] ? `（${NAL_NAMES[t]}）` : ' '}共 ${nalTypes[t]} 個`).join('；')}。每一格只能有畫面（種類 1 與 5）`);
  }
  if (sei[4]) { problems.push('視訊資料裡有 ITU-T T.35 的 SEI（隱藏字幕通常放在這裡）'); }
  if (bad.forbidden.length) { problems.push(`視訊資料裡有 NAL 單元的第一個位元不是 0（${frameList(bad.forbidden)}）`); }
  if (bad.empty.length) { problems.push(`有的格裡沒有畫面（${frameList(bad.empty)}）：每一格至少要有一個 slice`); }
  if (bad.header.length) { problems.push(`有的 slice 開頭讀不懂（${frameList(bad.header)}）`); }
  if (bad.order.length) { problems.push(`有的格裡不是剛好一張畫面（${frameList(bad.order)}）：第一個 slice 要從畫面的開頭開始，同一格裡後面的依序往下`); }
  if (bad.kind.length) { problems.push(`有不允許的 slice 種類（${frameList(bad.kind)}）：只能是 I 與 P（規格要求不用 B-frame），關鍵格只能是 I`); }
  if (bad.pps.length) { problems.push(`有的 slice 用的不是 avcC 裡的那一組 PPS（${frameList(bad.pps)}）`); }
  if (bad.key.length) { problems.push(`stss 列的關鍵格和視訊資料裡的 IDR 對不起來（${frameList(bad.key)}）`); }
  return true;
}

/** inspectMp4 的本體。proof 記著兩項一定要做完的核對有沒有做完：mdat 的每個位元組都屬於某一格（covered）、每一格的 NAL 都看過（scanned）。 */
function inspect(buf, problems, notes, info, proof) {
  const top = readBoxes(buf, 0, buf.length, '', problems);
  if (!top.length || top[0].type !== 'ftyp') { problems.push('開頭不是 ftyp：不是 MP4'); return; }
  checkAllowed(top, '', problems);
  const consumed = top[top.length - 1].end;
  if (!problems.length && consumed !== buf.length) { problems.push(`檔尾在最後一個方塊之後還有 ${buf.length - consumed} 個位元組`); }

  // ftyp：容器的種類。只能有一個、在最前面、很小，種類照 FTYP 的清單
  only(top, 'ftyp', '最上層', problems);
  const ftyp = top[0];
  if (payload(ftyp) < 8 || (payload(ftyp) - 8) % 4 !== 0) {
    problems.push(`ftyp 的長度不對（內容 ${payload(ftyp)} 個位元組）：應該是 major、minor 各 4 個位元組，之後每個相容的種類 4 個位元組`);
  } else {
    const major = fourcc(buf, ftyp.body);
    const minor = buf.readUInt32BE(ftyp.body + 4);
    const compatible = [];
    for (let p = ftyp.body + 8; p < ftyp.end && compatible.length < 16; p += 4) { compatible.push(fourcc(buf, p)); }   // 最多看 16 個，夠列出來給人看
    info.brands = Array.from(new Set([major, ...compatible].map(printable)));
    if (major === 'qt  ' || compatible.includes('qt  ')) { problems.push('ftyp 寫的是 QuickTime（.mov 改副檔名）：請輸出成 MP4'); }
    if (payload(ftyp) > FTYP_MAX) { problems.push(`ftyp 太大（內容 ${payload(ftyp)} 個位元組，最多 ${FTYP_MAX} 個）：多出來的地方可以藏資料`); }
    const listed = FTYP.major.includes(major) && FTYP.minor.includes(minor)
      && compatible.every((brand) => FTYP.compatible.includes(brand)) && new Set(compatible).size === compatible.length;
    if (!listed) {
      problems.push(`ftyp 寫的種類不在允許的清單裡：major 是 ${printable(major)}、minor 是 ${minor}、相容的種類是 ${compatible.map(printable).join('／') || '（沒有）'}。`
        + `只接受 major ${FTYP.major.join('／')}、minor ${FTYP.minor.join('／')}、相容的種類 ${FTYP.compatible.join('／')}（各一次）；別種寫法先看過檔案再加進清單`);
    }
  }

  // 空位：內容要全部是 0
  for (const box of top.filter((b) => b.type === 'free' || b.type === 'skip')) {
    for (let p = box.body; p < box.end; p += 1) {
      if (buf[p] !== 0) { problems.push(`${box.type} 裡有不是 0 的資料（位置 ${p}）：空位裡不能藏東西`); break; }
    }
  }

  const moov = only(top, 'moov', '最上層', problems);
  const mdats = top.filter((b) => b.type === 'mdat');
  if (mdats.length !== 1) { problems.push(`最上層有 ${mdats.length} 個 mdat，應該只有一個`); }
  const mdat = mdats[0] || null;
  if (moov && mdat && moov.start > mdat.start) { problems.push('moov 在 mdat 後面：請輸出成 fast start（目錄放在前面），瀏覽器才能邊下載邊播放'); }
  if (!moov) { return; }

  const inMoov = readBoxes(buf, moov.body, moov.end, 'moov', problems);
  checkAllowed(inMoov, 'moov', problems);
  const mvhd = only(inMoov, 'mvhd', 'moov', problems);
  const traks = inMoov.filter((b) => b.type === 'trak');
  if (traks.length !== 1) { problems.push(`有 ${traks.length} 條軌，應該只有一條視訊軌（音軌、字幕軌、時間碼軌都不能有）`); }

  let movie = null;
  if (mvhd && versioned(buf, mvhd, 100, 112, problems)) {
    movie = readTimes(buf, mvhd);
    if (buf.readUIntBE(mvhd.body + 1, 3) !== 0) { problems.push('mvhd 的 flags 不是 0'); }
    if (movie.creation !== 0 || movie.modification !== 0) { problems.push('mvhd 的建立／修改時間不是 0'); }
    // duration 之後：rate(4) volume(2) reserved(10) matrix(36) pre_defined(24) next_track_ID(4)
    const rate = buf.readInt32BE(movie.next);
    const volume = buf.readInt16BE(movie.next + 4);
    if (rate !== 0x00010000) { problems.push('mvhd 的播放速度不是 1 倍'); }
    if (volume !== 0x0100 && volume !== 0) { problems.push(`mvhd 的音量欄位是 ${volume}，應該是預設值`); }
    if (!allZero(buf, movie.next + 6, movie.next + 16) || !allZero(buf, movie.next + 52, movie.next + 76)) { problems.push('mvhd 的保留欄位不是 0'); }
    const matrix = readMatrix(buf, movie.next + 16);
    if (matrix.some((v, i) => v !== IDENTITY[i])) { problems.push('mvhd 有旋轉或變形（matrix 不是單位矩陣）：請把畫面轉正之後再輸出'); }
    if (!movie.timescale) { problems.push('mvhd 的時間刻度是 0'); }
    // 最後 4 個位元組是「下一條軌的編號」：只有一條軌（編號 1）的檔案是 2。這個欄位不影響播放，所以只接受這個數值
    if (buf.readUInt32BE(movie.next + 76) !== 2) { problems.push(`mvhd 的 next_track_ID 是 ${buf.readUInt32BE(movie.next + 76)}，只有一條軌的檔案應該是 2`); }
    info.timescale = movie.timescale;
    info.duration = movie.timescale ? movie.duration / movie.timescale : null;
  }

  const trak = traks[0];
  if (!trak) { return; }
  const inTrak = readBoxes(buf, trak.body, trak.end, 'trak', problems);
  checkAllowed(inTrak, 'trak', problems);
  const tkhd = only(inTrak, 'tkhd', 'trak', problems);
  const mdia = only(inTrak, 'mdia', 'trak', problems);
  if (tkhd && versioned(buf, tkhd, 84, 96, problems)) {
    const track = readTimes(buf, tkhd, { hasTrackId: true });
    if (track.creation !== 0 || track.modification !== 0) { problems.push('tkhd 的建立／修改時間不是 0'); }
    const flags = buf.readUIntBE(tkhd.body + 1, 3);
    if (!(flags & 1)) { problems.push('這條軌被標成停用（tkhd 的 enabled 旗標是 0）'); }
    if (flags > 0xf) { problems.push('tkhd 的 flags 有沒定義的位元'); }
    if (track.trackId !== 1) { problems.push(`這條軌的編號（tkhd 的 track_ID）是 ${track.trackId}，只有一條軌的檔案應該是 1`); }
    // duration 之後：reserved(8) layer(2) alternate_group(2) volume(2) reserved(2) matrix(36) width(4) height(4)
    if (track.reserved !== 0 || !allZero(buf, track.next, track.next + 16)) { problems.push('tkhd 的保留欄位、layer、alternate_group 或音量不是 0'); }
    const matrix = readMatrix(buf, track.next + 16);
    if (matrix.some((v, i) => v !== IDENTITY[i])) { problems.push('tkhd 有旋轉或變形（matrix 不是單位矩陣）：請把畫面轉正之後再輸出'); }
    info.displayWidth = buf.readUInt32BE(track.next + 52) / 65536;
    info.displayHeight = buf.readUInt32BE(track.next + 56) / 65536;
    if (movie && movie.duration !== track.duration) { problems.push('tkhd 與 mvhd 寫的長度不同'); }
  }
  if (!mdia) { return; }

  const inMdia = readBoxes(buf, mdia.body, mdia.end, 'mdia', problems);
  checkAllowed(inMdia, 'mdia', problems);
  const mdhd = only(inMdia, 'mdhd', 'mdia', problems);
  const hdlr = only(inMdia, 'hdlr', 'mdia', problems);
  const minf = only(inMdia, 'minf', 'mdia', problems);
  let media = null;
  if (mdhd && versioned(buf, mdhd, 24, 36, problems)) {
    media = readTimes(buf, mdhd);
    if (buf.readUIntBE(mdhd.body + 1, 3) !== 0) { problems.push('mdhd 的 flags 不是 0'); }
    if (media.creation !== 0 || media.modification !== 0) { problems.push('mdhd 的建立／修改時間不是 0'); }
    // duration 之後：語言(2)（三個小寫字母，各 5 個位元）與保留欄位(2)。語言只接受 und（沒有指定）
    const language = buf.readUInt16BE(media.next);
    if (language !== 0x55c4) {
      const letters = printable(String.fromCharCode(((language >> 10) & 31) + 0x60, ((language >> 5) & 31) + 0x60, (language & 31) + 0x60));
      problems.push(`mdhd 的語言欄位是 ${letters}（0x${language.toString(16)}）：請清成 und（沒有指定）`);
    }
    if (buf.readUInt16BE(media.next + 2) !== 0) { problems.push('mdhd 的保留欄位不是 0'); }
    if (!media.timescale) { problems.push('mdhd 的時間刻度是 0'); }
    info.mediaTimescale = media.timescale;
    info.mediaDuration = media.timescale ? media.duration / media.timescale : null;
  }
  if (hdlr) {
    // version/flags(4) pre_defined(4) handler_type(4) reserved(12)，之後到方塊結尾是名稱
    if (payload(hdlr) < 24) {
      problems.push('hdlr 太短，讀不完整');
    } else {
      const kind = fourcc(buf, hdlr.body + 8);
      if (kind !== 'vide') { problems.push(`這條軌不是視訊（handler 是 ${printable(kind)}）`); }
      if (!allZero(buf, hdlr.body, hdlr.body + 8) || !allZero(buf, hdlr.body + 12, hdlr.body + 24)) { problems.push('hdlr 的保留欄位不是 0'); }
      // 名稱只是給人看的，平常寫的是輸出檔案的程式或裝置。這裡只接受「VideoHandler」，後面用 0 補滿（至少一個 0）
      const nameStart = hdlr.body + 24;
      const fixed = nameStart + HANDLER_NAME.length;
      info.handlerName = printable(buf.toString('latin1', nameStart, Math.min(hdlr.end, nameStart + 64)).replace(/\0+$/, '')).trim();
      const ok = hdlr.end > fixed && hdlr.end - nameStart <= HANDLER_NAME_MAX
        && buf.toString('latin1', nameStart, fixed) === HANDLER_NAME && allZero(buf, fixed, hdlr.end);
      if (!ok) {
        problems.push(`hdlr 的名稱是「${info.handlerName}」（欄位 ${hdlr.end - nameStart} 個位元組）：只接受「${HANDLER_NAME}」，後面用 0 補滿，最多 ${HANDLER_NAME_MAX} 個位元組。`
          + '別的名稱是輸出檔案的程式或裝置留下的，請先換掉');
      }
    }
  }
  if (!minf) { return; }

  const inMinf = readBoxes(buf, minf.body, minf.end, 'minf', problems);
  checkAllowed(inMinf, 'minf', problems);
  const vmhd = only(inMinf, 'vmhd', 'minf', problems);
  const dinf = only(inMinf, 'dinf', 'minf', problems);
  const stbl = only(inMinf, 'stbl', 'minf', problems);
  // vmhd：version 0、flags 1，其餘（graphicsmode、opcolor）是 0
  if (vmhd && exact(vmhd, 12, problems) && (buf.readUInt32BE(vmhd.body) !== 1 || !allZero(buf, vmhd.body + 4, vmhd.end))) { problems.push('vmhd 的內容不是預設值'); }
  if (dinf) {
    const inDinf = readBoxes(buf, dinf.body, dinf.end, 'dinf', problems);
    checkAllowed(inDinf, 'dinf', problems);
    const dref = only(inDinf, 'dref', 'dinf', problems);
    if (dref) {
      // 資料就在這個檔案裡：剛好一筆 url，旗標是 1（self-contained），沒有寫任何位址。整個方塊的內容是固定的 20 個位元組
      const selfContained = payload(dref) === 20 && buf.readUInt32BE(dref.body) === 0 && buf.readUInt32BE(dref.body + 4) === 1
        && buf.readUInt32BE(dref.body + 8) === 12 && fourcc(buf, dref.body + 12) === 'url ' && buf.readUInt32BE(dref.body + 16) === 1;
      if (!selfContained) { problems.push('dref 指向檔案以外的資料，或寫了位址：影像資料必須在同一個檔案裡'); }
    }
  }
  if (!stbl) { return; }

  const inStbl = readBoxes(buf, stbl.body, stbl.end, 'stbl', problems);
  checkAllowed(inStbl, 'stbl', problems);
  const stsd = only(inStbl, 'stsd', 'stbl', problems);
  const stts = only(inStbl, 'stts', 'stbl', problems);
  const stss = only(inStbl, 'stss', 'stbl', problems, { optional: true });
  const stsc = only(inStbl, 'stsc', 'stbl', problems);
  const stsz = only(inStbl, 'stsz', 'stbl', problems);
  const stco = only(inStbl, 'stco', 'stbl', problems, { optional: true });
  const co64 = only(inStbl, 'co64', 'stbl', problems, { optional: true });
  const sdtp = only(inStbl, 'sdtp', 'stbl', problems, { optional: true });
  if (!stco && !co64) { problems.push('stbl 裡沒有 stco／co64'); }
  if (stco && co64) { problems.push('stbl 裡同時有 stco 與 co64'); }

  // stsd：一筆 avc1
  let avc = null;   // avcC 讀出來的 { lengthSize, sps, pps }
  if (stsd) {
    if (payload(stsd) < 8) {
      problems.push('stsd 太短，讀不完整');
    } else {
      if (buf.readUInt32BE(stsd.body) !== 0) { problems.push('stsd 的 version／flags 不是 0'); }
      const count = buf.readUInt32BE(stsd.body + 4);
      const entries = readBoxes(buf, stsd.body + 8, stsd.end, 'stsd', problems);
      plainHeaders(entries, problems);
      if (count !== 1 || entries.length !== 1) { problems.push(`stsd 有 ${entries.length} 筆樣本說明（寫的筆數是 ${count}），應該只有一筆`); }
      const entry = entries[0];
      if (entry) {
        info.codec = printable(entry.type);
        if (entry.type !== 'avc1') {
          problems.push(`編碼是 ${printable(entry.type)}，規格要求 H.264（avc1）`);
        } else if (payload(entry) < 78) {
          problems.push('avc1 太短，讀不完整');
        } else {
          // 視訊樣本說明固定 78 個位元組的欄位，之後才是子方塊：
          // reserved(6) data_reference_index(2) pre_defined／reserved(16) width(2) height(2) 水平與垂直解析度(4+4) reserved(4)
          // frame_count(2) 編碼器名稱(32) depth(2) pre_defined(2)
          const base = entry.body;
          info.width = buf.readUInt16BE(base + 24);
          info.height = buf.readUInt16BE(base + 26);
          if (!info.width || !info.height) { problems.push('avc1 寫的寬或高是 0'); }
          const odd = [];
          if (!allZero(buf, base, base + 6) || !allZero(buf, base + 8, base + 24) || !allZero(buf, base + 36, base + 40)) { odd.push('保留欄位不是 0'); }
          if (buf.readUInt16BE(base + 6) !== 1) { odd.push('data_reference_index 不是 1'); }
          if (buf.readUInt32BE(base + 28) !== 0x00480000 || buf.readUInt32BE(base + 32) !== 0x00480000) { odd.push('解析度不是 72 dpi'); }
          if (buf.readUInt16BE(base + 40) !== 1) { odd.push('frame_count 不是 1'); }
          if (buf.readUInt16BE(base + 74) !== 0x0018) { odd.push(`depth 是 ${buf.readUInt16BE(base + 74)}`); }
          if (buf.readUInt16BE(base + 76) !== 0xffff) { odd.push('最後的 pre_defined 不是 0xffff'); }
          if (odd.length) { problems.push(`avc1 的固定欄位不是預設值：${odd.join('、')}`); }
          // 編碼器名稱：32 個位元組（第一個是長度）。平常寫的是編碼的程式，這裡要求整個欄位是 0
          info.compressorName = printable(buf.toString('latin1', base + 43, base + 74).replace(/\0+$/, ''));
          if (!allZero(buf, base + 42, base + 74)) { problems.push(`avc1 的編碼器名稱欄位不是空的（${info.compressorName || '不是文字'}）：請清成 0`); }

          const children = readBoxes(buf, base + 78, entry.end, 'avc1', problems);
          plainHeaders(children, problems);
          for (const child of children) {
            if (!ALLOWED_IN_AVC1.includes(child.type)) { problems.push(`avc1 裡有不允許的方塊 ${child.type}${WHY[child.type] ? `：${WHY[child.type]}` : ''}`); }
          }
          const avcC = only(children, 'avcC', 'avc1', problems);
          const pasp = only(children, 'pasp', 'avc1', problems, { optional: true });
          const colr = only(children, 'colr', 'avc1', problems, { optional: true });
          const btrt = only(children, 'btrt', 'avc1', problems, { optional: true });
          if (avcC) { avc = readAvcC(buf, avcC, problems, info); }
          // pasp：像素的長寬比，兩個數字要一樣
          if (pasp && exact(pasp, 8, problems) && (buf.readUInt32BE(pasp.body) !== buf.readUInt32BE(pasp.body + 4) || buf.readUInt32BE(pasp.body) === 0)) { problems.push('像素不是正方形（pasp 不是 1:1）'); }
          // colr：只接受 nclx（三個色彩的編號加一個 full range 旗標）。另一種寫法是整份 ICC 色彩描述檔，裡面可以有文字、日期與裝置
          if (colr && exact(colr, 11, problems)) {
            if (fourcc(buf, colr.body) !== 'nclx') {
              problems.push(`colr 的種類是 ${printable(fourcc(buf, colr.body))}，只接受 nclx`);
            } else if (buf.readUInt16BE(colr.body + 4) > 255 || buf.readUInt16BE(colr.body + 6) > 255 || buf.readUInt16BE(colr.body + 8) > 255 || (buf[colr.body + 10] & 0x7f)) {
              problems.push('colr 的內容不是色彩的編號');
            }
          }
          // btrt：三個數字（緩衝區大小、最高與平均位元率），長度固定
          if (btrt) { exact(btrt, 12, problems); }
        }
      }
    }
  }

  // stts：每一格的時間長度都相同
  let frames = null;
  let delta = null;      // 一格的時間長度（單位是 mdhd 的時間刻度）
  let ticks = null;      // 所有格加起來的時間長度
  const sttsTable = stts ? table(buf, stts, 8, 8, problems) : null;
  if (sttsTable) {
    let total = 0;
    let sum = 0;
    let zero = false;
    const deltas = new Set();
    for (let i = 0; i < sttsTable.count; i += 1) {
      const n = buf.readUInt32BE(sttsTable.first + i * 8);
      const each = buf.readUInt32BE(sttsTable.first + i * 8 + 4);
      total += n;
      sum += n * each;
      if (n === 0 || each === 0) { zero = true; }
      // 最後一格的長度有些工具會寫得不一樣，只有一格時不算
      if (!(i === sttsTable.count - 1 && n === 1 && sttsTable.count > 1)) { deltas.add(each); }
    }
    frames = total;
    ticks = sum;
    if (zero) { problems.push('stts 裡有 0 格的項目，或長度是 0 的格（長度是 0 的格不會顯示）'); }
    if (deltas.size > 1) { problems.push('每一格的時間長度不一樣（請輸出成固定的影格率）'); }
    delta = deltas.size ? deltas.values().next().value : null;
    if (media && media.timescale && delta) { info.fps = Math.round((media.timescale / delta) * 1000) / 1000; }
  }

  // stsz：每一格的大小。sample_size 不是 0 表示每一格一樣大（後面就沒有表）
  let sizes = null;
  if (stsz) {
    if (payload(stsz) < 12) {
      problems.push('stsz 太短，讀不完整');
    } else if (buf.readUInt32BE(stsz.body) !== 0) {
      problems.push('stsz 的 version／flags 不是 0');
    } else {
      const uniform = buf.readUInt32BE(stsz.body + 4);
      const count = buf.readUInt32BE(stsz.body + 8);
      info.frames = count;
      if (frames != null && frames !== count) { problems.push(`stts 說有 ${frames} 格，stsz 說有 ${count} 格`); }
      if (payload(stsz) !== 12 + (uniform ? 0 : count * 4)) {
        problems.push(`stsz 寫著有 ${count} 格，和它的長度（內容 ${payload(stsz)} 個位元組）對不起來`);
      } else if (count === 0) {
        problems.push('這條軌沒有任何一格（stsz 的格數是 0）');
      } else if (count > buf.length / Math.max(uniform, NAL_LENGTH_SIZE + 1)) {
        // 每一格至少要有一個 NAL（4 個位元組的長度加 1 個位元組）。先擋掉，下面才不會照一個不可能的格數配置記憶體
        problems.push(`stsz 寫著有 ${count} 格${uniform ? `、每一格 ${uniform} 個位元組` : ''}，比整個檔案放得下的還多`);
      } else {
        sizes = [];
        for (let i = 0; i < count; i += 1) { sizes.push(uniform || buf.readUInt32BE(stsz.body + 12 + i * 4)); }
      }
    }
  }

  // stss：關鍵格的清單（從 1 開始數）。第一格要是關鍵格。沒有 stss 表示每一格都是關鍵格
  let sync;              // Set：關鍵格；null：每一格都是；undefined：讀不懂
  if (stss) {
    const stssTable = table(buf, stss, 8, 4, problems);
    if (stssTable) {
      const list = [];
      let ordered = true;
      for (let i = 0; i < stssTable.count; i += 1) {
        const n = buf.readUInt32BE(stssTable.first + i * 4);
        if (n < 1 || (list.length && n <= list[list.length - 1]) || (info.frames != null && n > info.frames)) { ordered = false; }
        list.push(n);
      }
      info.keyframes = stssTable.count;
      if (list[0] !== 1) { problems.push('第一格不是關鍵格：短片要從關鍵格開始'); }
      if (!ordered) { problems.push('stss（關鍵格的清單）沒有由小到大，或指到不存在的格'); } else { sync = new Set(list); }
    }
  } else {
    info.keyframes = info.frames || null;
    sync = null;
  }

  // sdtp：每一格一個位元組，寫它會不會參考別的格。關鍵格是 0x20（不參考別的格），其他是 0x10 或 0x20
  if (sdtp && sizes && exact(sdtp, 4 + sizes.length, problems)) {
    let ok = buf.readUInt32BE(sdtp.body) === 0;
    for (let i = 0; i < sizes.length && ok; i += 1) {
      const value = buf[sdtp.body + 4 + i];
      const key = sync === null || (sync !== undefined && sync.has(i + 1));
      if (key ? value !== 0x20 : (value !== 0x10 && value !== 0x20)) { ok = false; }
    }
    if (!ok) { problems.push('sdtp 的內容不對：每一格只能是 0x10（會參考別的格）或 0x20（不會），關鍵格要是 0x20'); }
  }

  // 每一格在檔案裡的位置：stsc（每個 chunk 幾格）＋ stco/co64（chunk 的位置）＋ stsz（每格大小）
  const stscTable = stsc ? table(buf, stsc, 8, 12, problems) : null;
  const chunkBox = stco && co64 ? null : (stco || co64);
  const chunkTable = chunkBox ? table(buf, chunkBox, 8, chunkBox.type === 'co64' ? 8 : 4, problems) : null;
  let runs = null;
  if (stscTable && chunkTable) {
    runs = [];
    let valid = stscTable.count > 0 && chunkTable.count > 0;
    for (let i = 0; i < stscTable.count && valid; i += 1) {
      const run = { first: buf.readUInt32BE(stscTable.first + i * 12), perChunk: buf.readUInt32BE(stscTable.first + i * 12 + 4), description: buf.readUInt32BE(stscTable.first + i * 12 + 8) };
      if (run.description !== 1) { problems.push('stsc 指到第一筆以外的樣本說明'); valid = false; break; }
      // chunk 的編號從 1 開始、越來越大，不超過 chunk 的數量；每個 chunk 至少一格
      if (run.perChunk < 1 || run.first > chunkTable.count || (i === 0 ? run.first !== 1 : run.first <= runs[i - 1].first)) { valid = false; break; }
      runs.push(run);
    }
    if (!valid) {
      if (!problems.some((p) => /stsc 指到/.test(p))) { problems.push('stsc 或 chunk 的表內容不對（空的、chunk 的編號沒有從 1 開始遞增，或有 0 格的 chunk）'); }
      runs = null;
    }
  }
  let ranges = null;     // [{ start, end }]，照格的順序；算不出來就維持 null
  if (sizes && runs) {
    const wide = chunkBox.type === 'co64';
    const list = [];
    let sample = 0;
    let runIndex = 0;
    let over = false;
    for (let chunk = 0; chunk < chunkTable.count && !over; chunk += 1) {
      while (runIndex + 1 < runs.length && runs[runIndex + 1].first <= chunk + 1) { runIndex += 1; }
      let pos = wide ? Number(buf.readBigUInt64BE(chunkTable.first + chunk * 8)) : buf.readUInt32BE(chunkTable.first + chunk * 4);
      for (let i = 0; i < runs[runIndex].perChunk; i += 1) {
        if (sample >= sizes.length) { over = true; break; }
        list.push({ start: pos, end: pos + sizes[sample] });
        pos += sizes[sample];
        sample += 1;
      }
    }
    if (over) {
      problems.push(`chunk 的表涵蓋的格數比 stsz 的 ${sizes.length} 格多：多出來的位置可以指到任何地方`);
    } else if (sample !== sizes.length) {
      problems.push(`chunk 的表只涵蓋 ${sample} 格，stsz 有 ${sizes.length} 格`);
    } else {
      ranges = list;
    }
  }

  // mdat 裡的每一個位元組都屬於這條視訊軌的某一格：沒有被「只從目錄拿掉」的聲音或其他資料留在裡面。
  // 這一項和下面的視訊資料檢查不能跳過：算不出每一格的位置（例如一格都沒有）就是問題
  if (!ranges) {
    problems.push('算不出每一格在檔案裡的位置，沒辦法確認 mdat 裡只有這條視訊軌的畫面');
  } else if (mdat) {
    const sorted = ranges.slice().sort((a, b) => a.start - b.start);
    let cursor = mdat.body;
    let covered = true;
    for (const range of sorted) {
      if (range.start < mdat.body || range.end > mdat.end) { problems.push('有畫面的資料落在 mdat 外面'); covered = false; break; }
      if (range.start !== cursor) { covered = false; break; }
      cursor = range.end;
    }
    if (covered && cursor !== mdat.end) { covered = false; }
    if (!covered) {
      const used = sorted.reduce((sum, r) => sum + (r.end - r.start), 0);
      problems.push(`mdat 有 ${mdat.end - mdat.body} 個位元組，視訊軌的畫面只用到 ${used} 個：裡面還有不屬於這條軌的資料（例如沒有真的拿掉的聲音）`);
    }
    proof.covered = covered;
  }

  // 視訊資料裡的 NAL 單元：每一格只有畫面，剛好一張
  if (ranges && info.codec === 'avc1' && avc && avc.lengthSize === NAL_LENGTH_SIZE) {
    if (scanSamples(buf, ranges, sync, avc.sps, avc.pps, problems, info)) {
      proof.scanned = true;
    } else {
      problems.push('視訊資料讀不懂（NAL 單元的長度和每一格的大小對不起來）');
    }
  }

  // 畫面的大小：avc1 寫的、tkhd 寫的（顯示）、SPS 寫的（編碼的大小扣掉裁切）三個要相同
  if (info.width != null && info.displayWidth != null && (info.width !== info.displayWidth || info.height !== info.displayHeight)) {
    problems.push(`顯示尺寸（${info.displayWidth}×${info.displayHeight}）和編碼尺寸（${info.width}×${info.height}）不同`);
  }
  if (avc && avc.sps && info.width != null) {
    const { codedWidth, codedHeight, crop } = avc.sps;
    const across = crop.left + crop.right;
    const down = crop.top + crop.bottom;
    info.codedWidth = codedWidth;
    info.codedHeight = codedHeight;
    info.crop = crop;
    if (across >= 16 || down >= 16) {
      problems.push(`SPS 的裁切太大（左 ${crop.left}、右 ${crop.right}、上 ${crop.top}、下 ${crop.bottom} px）：編碼的畫面是 ${codedWidth}×${codedHeight}，裁掉的部分不會顯示，但還在檔案裡。`
        + '裁切只能是對齊用的（每個方向不到 16 px）；請重新編碼成只有要公開的範圍');
    } else if (codedWidth - across !== info.width || codedHeight - down !== info.height) {
      problems.push(`SPS 寫的畫面大小（${codedWidth}×${codedHeight}，扣掉裁切是 ${codedWidth - across}×${codedHeight - down}）和 avc1 寫的 ${info.width}×${info.height} 不同`);
    } else if (across || down) {
      const strips = [across ? `橫向 ${across} px` : null, down ? `直向 ${down} px` : null].filter(Boolean).join('、');
      notes.push(`編碼的畫面是 ${codedWidth}×${codedHeight}，顯示的是 ${info.width}×${info.height}：多出來的${strips} 是對齊用的（H.264 的畫面以 16 px 為單位），不會顯示，這支檢查也看不到裡面的內容`);
    }
  }

  // 長度：mvhd／tkhd 寫的（單位是 mvhd 的時間刻度）、mdhd 寫的、每一格加起來的，三個要一致（差距不到半格）。
  // 寫得比實際短的話，播放器只播到那裡，後面的格在逐格檢查時也看不到
  if (media && media.timescale && ticks != null && delta) {
    if (Math.abs(ticks - media.duration) * 2 >= delta) { problems.push(`mdhd 寫的長度（${media.duration}）和每一格加起來的（${ticks}）不同`); }
    if (movie && movie.timescale && Math.abs(movie.duration / movie.timescale - ticks / media.timescale) * 2 >= delta / media.timescale) {
      problems.push(`mvhd 寫的長度（${Math.round((movie.duration / movie.timescale) * 1000) / 1000} 秒）和每一格加起來的（${Math.round((ticks / media.timescale) * 1000) / 1000} 秒）不同`);
    }
  }
}

/**
 * 檢查一支 MP4。回傳 { problems, notes, info }：
 * problems 是不能公開的原因（空陣列＝可以），notes 是給人看的補充（不算問題），info 是這支短片的基本資料。
 * 不管內容是什麼都不會丟出例外。
 */
function inspectMp4(buf) {
  const problems = [];
  const notes = [];
  if (!Buffer.isBuffer(buf)) { return { problems: ['不是 MP4（沒有收到檔案的內容）'], notes, info: { bytes: 0 } }; }
  const info = { bytes: buf.length };
  if (buf.length < 16) { return { problems: ['不是 MP4（檔案太小）'], notes, info }; }
  const proof = { covered: false, scanned: false };
  try {
    inspect(buf, problems, notes, info, proof);
  } catch (error) {
    problems.push(`檢查到一半出錯（${error && error.message ? error.message : error}）：檔案的結構讀不懂，當成不能公開`);
  }
  // 保險：沒有列出任何問題的檔案，一定是「mdat 的每個位元組都屬於某一格」與「每一格的 NAL 都看過」兩項都做完的檔案
  if (!problems.length && !(proof.covered && proof.scanned)) { problems.push('沒有做完 mdat 與視訊資料的核對（檢查程式本身的問題，請回報）'); }
  // 同一句只列一次（例如色度取樣在 SPS 與 avcC 的結尾各寫一次，兩邊都不對時會是同一句）
  return { problems: Array.from(new Set(problems)), notes, info };
}

module.exports = { inspectMp4, readBoxes };

if (require.main === module) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('用法：node scripts/mp4-check.js <短片.mp4> [更多檔案…]');
    process.exit(2);
  }
  let bad = 0;
  for (const file of files) {
    let result;
    try {
      result = inspectMp4(fs.readFileSync(file));
    } catch (error) {
      result = { problems: [`讀不到這個檔案（${error && error.code ? error.code : '錯誤'}）`], notes: [], info: {} };
    }
    const { problems, notes, info } = result;
    const summary = [
      info.codec ? `${info.codec}${info.profile ? `（profile ${info.profile}，level ${info.level}）` : ''}` : null,
      info.width ? `${info.width}×${info.height}` : null,
      info.duration != null ? `${Math.round(info.duration * 1000) / 1000} 秒` : null,
      info.frames ? `${info.frames} 格` : null,
      info.fps ? `${info.fps} fps` : null,
      info.bytes != null ? `${info.bytes} 位元組` : null,
    ].filter(Boolean).join('，');
    console.log(summary ? `${file}\n  ${summary}` : file);
    for (const note of notes) { console.log(`  補充：${note}`); }
    if (problems.length) {
      bad += 1;
      for (const problem of problems) { console.log(`  ✗ ${problem}`); }
    } else {
      console.log('  ✓ 結構符合規格：一條 H.264 視訊軌，沒有音軌與中繼資料');
    }
  }
  process.exit(bad ? 1 : 0);
}
