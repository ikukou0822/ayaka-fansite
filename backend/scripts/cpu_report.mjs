#!/usr/bin/env node
// 正式環境的 CPU 用量整理：把 wrangler tail 的輸出依「操作」分組，列出每一種操作用了多少 CPU 時間。
//
//   npx wrangler tail ayaka-room --format json | node scripts/cpu_report.mjs --expect visitor
//   npx wrangler tail ayaka-room-admin --format json | node scripts/cpu_report.mjs --expect admin
//   （開著它，同時在瀏覽器裡把登入、開頁面、看照片、送出回覆、上傳照片各做幾次，再按 Ctrl+C。）
//
//   --expect visitor｜admin   驗收時請加：要求那個 Worker 的每一種主要操作（MAIN_OPERATIONS）都至少有一筆有效的量測，
//                             有哪一種還沒量到，結果就是「無法判定」。不加的話，報告只涵蓋「這一次剛好量到的請求」
//   --limit <毫秒>            上限，預設 10（免費方案）
//   --records <檔名>          另外把「去識別的逐筆紀錄」寫成檔案（一行一筆 JSON）：第幾筆、操作名稱、CPU 毫秒、
//                             經過的毫秒（只供對照，見下面的注意）、結束狀態、回應的狀態碼、時間。
//                             沒有網址、參數、編號、標頭、記錄內容。
//                             檔案已經存在時不會覆蓋（直接結束，不開始量）。請放在 repo 以外，例如家目錄。
//   之後可以把這個檔案當成輸入重算：node scripts/cpu_report.mjs <檔名> --expect visitor
//
// 為什麼要看：Workers 免費方案每一次請求的 CPU 時間上限是 10 ms，超過的請求會直接失敗。
// 本機測不出正式環境的數字，所以正式照片匯入之前要在正式環境量一次（見 ACCEPTANCE.md）。
//
// 注意：
// - 這個腳本只印「方法＋路徑（編號換成 :id）」與統計數字，不印網址參數、標頭或記錄內容。
//   請直接用管線接過來，不要把 wrangler tail 的原始輸出存成檔案放進 repo。
// - wrangler tail 會把網址裡的照片編號顯示成 REDACTED。/photo/REDACTED/thumb 與 /photo/REDACTED/full
//   算成照片的兩種操作（和 32 個字的編號同一列）；其他帶 REDACTED 的路徑不會被當成照片。
// - 每一筆請求的 CPU 時間讀的是 cpuTime 欄位（毫秒），只接受有限、不是負數的數值。
//   沒有這個欄位、或值不是這樣的數字（null、字串、負數、無限大…）的那一筆，算「缺少有效的 CPU 數值」。
//   不會拿 wallTime（從開始到結束經過的時間，包含等待資料庫與網路）來代替：那不是 CPU 時間。
//   統計與判定完全不看 wallTime。唯一讀它的地方是 --records 的逐筆紀錄：照抄一欄，讓人對照
//   「這一筆用了多少 CPU、前後經過多久」（差距是沒有在用 CPU 的時間，例如等資料庫與網路；那不算 CPU 時間）。
// - 只要有任何一筆收到的請求缺少有效的 CPU 數值，整份報告就是「無法判定」，不是通過：
//   缺的那一筆可能剛好超過上限，其他筆的數字不能替它擔保。這時請重新量一次，或改看 Cloudflare 後台該 Worker
//   的 Metrics 分頁裡的 CPU Time。
// - 有請求達到或超過上限、或被平台以「超過 CPU 上限」中止時，結果一律是沒通過（不管有沒有缺資料）。
// - 結果只代表量測當下那幾次請求。「開專區頁面」要在已經登入的狀態下量（沒登入時同一個網址只是登入表單，
//   這個腳本從紀錄裡分不出來）。
//
// 結束代碼：0 = 每一筆都有數值而且都在上限以內（加了 --expect 時：而且每一種主要操作都量到了）；
//           1 = 有請求達到或超過上限，或被平台以「超過 CPU 上限」中止；
//           2 = 無法判定（沒有收到請求、有請求缺少有效的 CPU 數值，或加了 --expect 而有主要操作還沒量到）；
//           64 = 參數不對。

import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 從一段文字裡取出所有的 JSON 物件（一行一個、或排版成多行的都可以）；夾在中間的其他文字會被略過 */
export function parseEvents(text) {
  const events = [];
  let depth = 0, start = -1, inString = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) { escaped = false; } else if (ch === '\\') { escaped = true; } else if (ch === '"') { inString = false; }
      continue;
    }
    if (ch === '"' && depth > 0) { inString = true; continue; }
    if (ch === '{') { if (depth === 0) { start = i; } depth += 1; continue; }
    if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        try { events.push(JSON.parse(text.slice(start, i + 1))); } catch (err) { /* 不是完整的 JSON，略過 */ }
        start = -1;
      }
    }
  }
  return events;
}

/** 讀不出路徑的請求歸在這個名稱底下（照樣算一筆收到的請求，不會被默默略過） */
export const UNREADABLE_URL = '（網址讀不出來）';
/** 不是 HTTP 請求、卻被平台以「超過 CPU 上限」中止的事件歸在這裡（不可以因為認不出是哪個操作就不算） */
export const OTHER_EVENT = '（不是 HTTP 請求的事件）';

/** --records 寫出來的逐筆紀錄的版本。紀錄可以再當成輸入讀回來重算 */
export const RECORD_VERSION = 1;
/** 讀回來的紀錄裡，操作名稱不是合理的文字時歸在這裡（照樣算一筆） */
export const UNREADABLE_RECORD = '（紀錄裡的操作名稱讀不出來）';
const isRecord = (event) => !!event && typeof event === 'object' && event.record === RECORD_VERSION;

/**
 * 之前用 --records 存下來的紀錄：操作名稱已經整理過，照用。
 * 只接受這支腳本自己寫得出來的樣子：「方法 路徑」（方法只有大寫英文字母；路徑經過網址的編碼，所以只會有可以印出來的
 * 英數、符號與空白），或是上面那幾個固定的名稱。其他的（不是文字、空的、夾了換行或別種文字——例如檔案被人改過）
 * 照樣算一筆，歸在「讀不出來」。
 */
function recordOperation(name) {
  if (typeof name !== 'string') { return UNREADABLE_RECORD; }
  if (name === OTHER_EVENT || name === UNREADABLE_RECORD) { return name; }
  const unreadableUrl = ` ${UNREADABLE_URL}`;
  if (name.endsWith(unreadableUrl) && /^[A-Z]{1,10}$/.test(name.slice(0, -unreadableUrl.length))) { return name; }
  return /^[A-Z]{1,10} [\x20-\x7e]*$/.test(name) ? name : UNREADABLE_RECORD;
}

/** 結束狀態只接受英文字母；其他的（沒有這個欄位、夾了別的字）一律記成 unknown */
export function outcomeOf(event) {
  return event && typeof event.outcome === 'string' && /^[A-Za-z]{1,40}$/.test(event.outcome) ? event.outcome : 'unknown';
}

/** 驗收時每一種都要量到的操作（ACCEPTANCE.md 的 B-4）。用 --expect visitor／admin 指定要核對哪一組 */
export const MAIN_OPERATIONS = {
  visitor: ['POST /login', 'GET /', 'GET /photo/:id/thumb', 'GET /photo/:id/full', 'POST /reply'],
  admin: ['GET /', 'POST /photos', 'POST /access/generate'],
};

/**
 * wrangler tail 的輸出會把網址路徑裡的照片編號換成字面上的 REDACTED（2026-12-10 第一次對正式環境的輸出執行時確認）。
 * 只有這兩種「已經在正式環境的輸出裡看過」的路徑會被當成照片的操作：/photo/REDACTED/thumb、/photo/REDACTED/full。
 * 要整個路徑一模一樣才算；其他帶著 REDACTED 的路徑照原樣列成另一種操作，不會算進照片的操作裡。
 */
const REDACTED_PHOTO = /^\/photo\/REDACTED\/(thumb|full)$/;

/**
 * 把一筆事件整理成「操作」的名稱：方法＋路徑，路徑裡的編號換成 :id，不含網址參數。
 * 不是 HTTP 請求的事件（排程、佇列…）回傳 null；是請求但網址讀不出來的，歸在 UNREADABLE_URL。
 *
 * 名稱裡的「:id」只會來自兩個地方：32 個十六進位字的編號，或上面那兩種被遮成 REDACTED 的照片路徑。
 * 路徑裡原本就寫著的冒號先換成 %3A，所以有人直接要 /photo/:id/thumb 這種網址時，不會被當成照片的操作。
 */
export function operationOf(event) {
  if (isRecord(event)) { return recordOperation(event.operation); }
  const request = event && event.event && event.event.request;
  if (!request || typeof request !== 'object') { return null; }
  const method = String(request.method || 'GET').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 10) || 'GET';
  let pathname;
  try { pathname = new URL(request.url).pathname; } catch (err) { return `${method} ${UNREADABLE_URL}`; }
  const redacted = REDACTED_PHOTO.exec(pathname);
  if (redacted) { return `${method} /photo/:id/${redacted[1]}`; }
  return `${method} ${pathname.replace(/:/g, '%3A').replace(/[a-f0-9]{32}/g, ':id')}`;
}

/** CPU 數值只接受有限、不是負數的數字。null、字串、布林、NaN、無限大、負數都不算 */
export function validCpu(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** 上限要是大於 0 的有限數字；不然每一個比較都會落空，結果會變成「通過」 */
export function validLimit(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * 依操作分組統計。
 * options.limitMs：上限（毫秒）；options.expect：一定要量到的操作名稱（陣列，例如 MAIN_OPERATIONS.visitor）
 * 回傳 { rows, verdict, total, measured, missing, uncovered }：
 * - rows：[{ operation, count（收到的請求數）, measured（有有效 CPU 數值的筆數）, missing（缺的筆數）,
 *           min, median, max（只用有效的數值算；一筆都沒有就是 null）, outcomes, over, expected, status }]
 *   status：'fail'（達到或超過上限，或有 exceededCpu）→ 'unknown'（有缺值；或是一定要量到的操作卻一筆有效的都沒有）→ 'pass'
 * - uncovered：一定要量到、卻一筆有效量測都沒有的操作
 * - verdict：有任何一列 fail → 'fail'；否則沒有收到請求、有任何一筆缺值、或有還沒量到的操作 → 'unknown'；否則 'pass'
 */
export function summarize(events, { limitMs = 10, expect = [] } = {}) {
  if (!validLimit(limitMs)) { throw new RangeError('limitMs must be a finite number greater than 0'); }
  const groups = new Map();
  const groupOf = (operation) => {
    if (!groups.has(operation)) { groups.set(operation, { operation, count: 0, cpu: [], outcomes: {} }); }
    return groups.get(operation);
  };
  for (const event of events) {
    const outcome = outcomeOf(event);
    let operation = operationOf(event);
    if (!operation) {
      // 不是 HTTP 請求的事件不列入；但被平台以「超過 CPU 上限」中止的，不管是什麼事件都要算
      if (outcome !== 'exceededCpu') { continue; }
      operation = OTHER_EVENT;
    }
    const group = groupOf(operation);
    group.count += 1;
    group.outcomes[outcome] = (group.outcomes[outcome] || 0) + 1;
    if (validCpu(event.cpuTime)) { group.cpu.push(event.cpuTime); }
  }
  for (const operation of expect) { groupOf(operation); }       // 還沒量到的操作也列出來（0 筆）
  const rows = [...groups.values()].sort((a, b) => a.operation.localeCompare(b.operation)).map((group) => {
    const sorted = [...group.cpu].sort((a, b) => a - b);
    const max = sorted.length ? sorted[sorted.length - 1] : null;
    const missing = group.count - sorted.length;
    const over = (max !== null && max >= limitMs) || !!group.outcomes.exceededCpu;
    const expected = expect.includes(group.operation);
    return {
      operation: group.operation, count: group.count, measured: sorted.length, missing,
      min: sorted.length ? sorted[0] : null, median: sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null, max,
      outcomes: group.outcomes, over, expected,
      status: over ? 'fail' : (missing > 0 || (expected && sorted.length === 0) ? 'unknown' : 'pass'),
    };
  });
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  const measured = rows.reduce((sum, row) => sum + row.measured, 0);
  const missing = total - measured;
  const uncovered = rows.filter((row) => row.expected && row.measured === 0).map((row) => row.operation);
  const verdict = rows.some((row) => row.status === 'fail') ? 'fail' : (total === 0 || missing > 0 || uncovered.length > 0 ? 'unknown' : 'pass');
  return { rows, verdict, total, measured, missing, uncovered };
}

/**
 * 去識別的逐筆紀錄：每一筆列入統計的請求一筆，照收到的順序。
 * 欄位：record（版本）、seq（第幾筆）、operation（和報告上同一個名稱：方法＋路徑，編號已經換成 :id）、
 * cpuTime（CPU 毫秒）、wallTime（從開始到結束經過的毫秒，包含等待資料庫與網路；只供對照，統計與判定不看它）、
 * outcome（結束狀態）、status（回應的狀態碼）、eventTimestamp（時間，毫秒）。數值不合格或沒有的欄位寫成 null。
 * 不含：網址、網址參數、照片或回覆的編號、標頭與 cookie、記錄內容、Worker 的名稱。
 * 列入與不列入的規則和 summarize 一樣，所以拿這些紀錄再算一次，結果和原本的相同。
 */
export function toRecords(events) {
  const records = [];
  for (const event of events) {
    const outcome = outcomeOf(event);
    let operation = operationOf(event);
    if (!operation) {
      if (outcome !== 'exceededCpu') { continue; }
      operation = OTHER_EVENT;
    }
    const response = event && event.event && event.event.response;
    const status = isRecord(event) ? event.status : (response && response.status);
    records.push({
      record: RECORD_VERSION, seq: records.length + 1, operation,
      cpuTime: validCpu(event.cpuTime) ? event.cpuTime : null,
      wallTime: validCpu(event.wallTime) ? event.wallTime : null,
      outcome,
      status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
      eventTimestamp: validCpu(event.eventTimestamp) ? event.eventTimestamp : null,
    });
  }
  return records;
}

/** 印在畫面上的檔案位置：家目錄的部分寫成 ~（輸出常常會被整段貼給別人看，不需要帶著電腦的使用者名稱） */
export function displayPath(file, home = os.homedir()) {
  const full = path.resolve(file);
  if (home && home !== path.sep && (full === home || full.startsWith(home + path.sep))) { return `~${full.slice(home.length)}`; }
  return file;
}

/** 文字在終端機上佔幾格（中日文與全形符號算兩格），排版對齊用 */
function displayWidth(text) {
  let width = 0;
  for (const ch of String(text)) { width += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1; }
  return width;
}

export function formatReport({ rows, verdict, total, measured, missing, uncovered = [] }, limitMs = 10, { expectLabel = '' } = {}) {
  const lines = [];
  const pad = (value, width) => String(value) + ' '.repeat(Math.max(0, width - displayWidth(value)));
  const ms = (value) => (value === null ? '—' : String(value));
  const width = Math.max(10, ...rows.map((row) => displayWidth(row.operation)));
  const mark = { pass: '✔', fail: '✖ 達到或超過上限', unknown: '？ 無法判定' };
  lines.push(`${pad('操作', width)}  ${pad('有效／總數', 10)}  ${pad('CPU 毫秒（最小／中位／最大）', 28)}  判定`);
  for (const row of rows) {
    const outcomes = Object.entries(row.outcomes).map(([name, n]) => `${name}×${n}`).join(' ');
    const notes = [];
    if (row.count === 0) { notes.push('還沒量到（這是一定要量的操作）'); }
    else if (row.missing > 0) { notes.push(row.measured === 0 ? `${row.count} 筆都沒有有效的 CPU 數值` : `${row.missing} 筆沒有有效的 CPU 數值`); }
    if (outcomes) { notes.push(outcomes); }
    const verdictText = row.status === 'fail' && row.outcomes.exceededCpu ? '✖ 被平台以「超過 CPU 上限」中止' : mark[row.status];
    lines.push(`${pad(row.operation, width)}  ${pad(`${row.measured}／${row.count}`, 10)}  ${pad(`${ms(row.min)}／${ms(row.median)}／${ms(row.max)}`, 28)}  ${verdictText}　${notes.join('　')}`);
  }
  lines.push('');
  const lacking = rows.filter((row) => row.missing > 0).map((row) => `${row.operation}（${row.measured}／${row.count}）`).join('、');
  const notMeasured = uncovered.join('、');
  if (verdict === 'fail') {
    lines.push(`✖ 有操作的 CPU 時間達到或超過 ${limitMs} ms，或被平台以「超過 CPU 上限」中止。免費方案不夠用：需要減少那個操作的運算，或改用付費方案。`);
    if (missing > 0) { lines.push(`  另外有 ${missing} 筆請求沒有有效的 CPU 數值：${lacking}。`); }
    if (uncovered.length) { lines.push(`  另外，一定要量的操作裡還沒有有效量測的：${notMeasured}。`); }
  } else if (verdict === 'unknown') {
    if (total === 0) {
      lines.push('？ 無法判定：沒有收到任何請求的紀錄。');
    } else if (missing > 0) {
      lines.push(`？ 無法判定：收到 ${total} 筆請求，其中 ${missing} 筆沒有有效的 CPU 數值（cpuTime 欄位不存在，或不是有限、非負的數字）：${lacking}。`);
      lines.push(measured > 0
        ? `  有數值的 ${measured} 筆都低於 ${limitMs} ms，但缺的那幾筆可能超過，不能當作通過。請重新量一次，或改看後台該 Worker 的 Metrics 分頁（CPU Time）。`
        : '  沒有任何一筆可以判斷。請改看後台該 Worker 的 Metrics 分頁（CPU Time）。');
      if (uncovered.length) { lines.push(`  另外，一定要量的操作裡還沒有有效量測的：${notMeasured}。`); }
    } else {
      lines.push(`？ 無法判定：量到的 ${measured} 筆都低於 ${limitMs} ms，但一定要量的操作裡還有沒量到的：${notMeasured}。請把這些操作各做一次再量。`);
    }
  } else if (expectLabel) {
    lines.push(`✔ 收到的 ${total} 筆請求都有 CPU 數值，而且都低於 ${limitMs} ms；${expectLabel}的每一種主要操作都至少量到一筆。（只代表這一次量到的請求。）`);
  } else {
    lines.push(`✔ 收到的 ${total} 筆請求都有 CPU 數值，而且都低於 ${limitMs} ms。（只代表這一次量到的請求，沒有核對是不是每一種主要操作都量過；驗收時請加 --expect visitor 或 --expect admin。）`);
  }
  const unusual = {};
  for (const row of rows) { for (const [name, n] of Object.entries(row.outcomes)) { if (name !== 'ok' && name !== 'exceededCpu') { unusual[name] = (unusual[name] || 0) + n; } } }
  if (Object.keys(unusual).length) {
    lines.push(`  注意：有請求的結束狀態不是 ok（${Object.entries(unusual).map(([name, n]) => `${name}×${n}`).join(' ')}）。那幾筆可能沒有跑完整個操作，CPU 數字只到中斷為止。`);
  }
  return lines.join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const usage = (message) => {
    console.error(`${message}\n用法：npx wrangler tail <Worker 名稱> --format json | node scripts/cpu_report.mjs [--expect visitor|admin] [--limit <毫秒>] [--records <檔名>]\n　　　node scripts/cpu_report.mjs <檔名> [--expect visitor|admin] [--limit <毫秒>] [--records <檔名>]`);
    process.exit(64);
  };
  const limitAt = args.indexOf('--limit');
  let limitMs = 10;
  if (limitAt >= 0) {
    const raw = args[limitAt + 1];
    limitMs = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
    if (!validLimit(limitMs)) { usage('--limit 要是大於 0 的數字（毫秒）。'); }
  }
  const expectAt = args.indexOf('--expect');
  let expect = [], expectLabel = '';
  if (expectAt >= 0) {
    const which = args[expectAt + 1];
    if (!Object.hasOwn(MAIN_OPERATIONS, which || '')) { usage('--expect 後面要寫 visitor（訪客端）或 admin（管理端）。'); }
    expect = MAIN_OPERATIONS[which];
    expectLabel = which === 'visitor' ? '訪客端' : '管理端';
  }
  // --records：逐筆紀錄要寫到哪裡。開始讀輸入之前就先檢查（量到一半才發現寫不進去，那一次就白量了）
  const recordsAt = args.indexOf('--records');
  let recordsFile = null;
  if (recordsAt >= 0) {
    recordsFile = args[recordsAt + 1];
    if (!recordsFile || recordsFile.startsWith('--')) { usage('--records 後面要寫檔名。'); }
    if (existsSync(recordsFile)) { usage(`--records 指定的檔案已經存在，不會覆蓋：${displayPath(recordsFile)}\n請換一個檔名（先前量到的紀錄要留著）。`); }
    const folder = path.dirname(path.resolve(recordsFile));
    if (!existsSync(folder) || !statSync(folder).isDirectory()) { usage(`--records 指定的資料夾不存在：${displayPath(folder)}`); }
  }
  const valueOf = new Set([limitAt, expectAt, recordsAt].filter((at) => at >= 0).map((at) => at + 1));     // 這些位置是參數的值，不是檔名
  const unknownFlag = args.find((value, i) => value.startsWith('--') && value !== '--limit' && value !== '--expect' && value !== '--records' && !valueOf.has(i));
  if (unknownFlag) { usage(`不認得的參數：${unknownFlag}`); }
  const file = args.find((value, i) => !value.startsWith('--') && !valueOf.has(i));
  let text = '';
  if (file) { text = readFileSync(file, 'utf8'); } else { for await (const chunk of process.stdin) { text += chunk; } }
  const events = parseEvents(text);
  const summary = summarize(events, { limitMs, expect });
  console.log(formatReport(summary, limitMs, { expectLabel }));
  if (recordsFile) {
    const records = toRecords(events);
    try {
      // wx：檔案已經存在就失敗，不覆蓋
      writeFileSync(recordsFile, records.map((record) => JSON.stringify(record)).join('\n') + (records.length ? '\n' : ''), { flag: 'wx', mode: 0o600 });
      console.log(`\n去識別的逐筆紀錄：${records.length} 筆，寫到 ${displayPath(recordsFile)}（沒有網址、參數、編號、標頭與記錄內容）。這個檔案不要放進 repo。`);
    } catch (err) {
      console.error(`\n逐筆紀錄沒有寫成功（${err && err.code ? err.code : '錯誤'}）：${displayPath(recordsFile)}。上面的報告不受影響，但這一次沒有留下逐筆紀錄。`);
    }
  }
  process.exit(summary.verdict === 'fail' ? 1 : (summary.verdict === 'unknown' ? 2 : 0));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // 按 Ctrl+C 結束 wrangler tail 時，這一邊也會收到中斷訊號：先不要結束，等輸入關閉後把報告印完
  process.on('SIGINT', () => {});
  main().catch((err) => { console.error(err && err.message ? err.message : err); process.exit(2); });
}
