// 視訊回憶頁的短片（photos/calls/*.mp4）：node --test
// calls-data.js 的 clip 欄位（只有視訊截圖可以有、每一通最多一支、檔名是照片的檔名換成 .mp4）、
// 檔案的結構（scripts/mp4-check.js：一條 H.264 視訊軌，沒有音軌、字幕與任何中繼資料，mdat 裡沒有別的資料）、
// 尺寸／長度／大小和資料相同、SHA-256 和記下的相同、資料夾裡沒有資料沒提到的影片、
// 短片的文字說明只描述畫面、只有視訊回憶頁會播放影片。瀏覽器裡的行為（按了才下載、播完回到照片…）由 scripts/qa-calls.js 檢查。
//
// 目前的短片都只有視訊軌，這裡只接受沒有音軌的檔案。之後要放有聲音的短片時，這裡的規則要一起改：
// 有聲音就需要字幕或逐字內容，和這一頁「不寫她說了什麼」的約定怎麼並存，由網站主人決定。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { inspectMp4 } = require('../scripts/mp4-check.js');

const ROOT = path.join(__dirname, '..');
global.window = global.window || {};
require(path.join(ROOT, 'data.js'));
require(path.join(ROOT, 'calls-data.js'));
const DATA = global.window.SITE_DATA;
const CALLS = global.window.CALLS_DATA;
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const code = (file) => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');   // 去掉註解

const DIR = path.join(ROOT, 'photos', 'calls');
const CLIP_RE = /^photos\/calls\/ayaka_\d{4}(?:_c\d)?_\d{2}\.mp4$/;
const CLIP_KEYS = ['alt_ja', 'alt_zh', 'bytes', 'duration', 'height', 'src', 'width'];
const UI_KEYS = ['callsClipPlay', 'callsClipPause', 'callsClipReplay', 'callsClipRetry', 'callsClipMeta', 'callsClipLoading', 'callsClipError', 'callsClipPlaying', 'callsClipPaused', 'callsClipEnded', 'callsClipCaptionDate'];
const MAX_BYTES = 2621440;   // 2.5 MB
const MIN_SECONDS = 3;
const MAX_SECONDS = 10;
const FPS = 30;

/** 這一頁所有的短片：[{ clip, photo, group }] */
function allClips() {
  const out = [];
  for (const group of CALLS.groups) {
    for (const photo of group.photos) {
      if (photo.clip) { out.push({ clip: photo.clip, photo, group }); }
    }
  }
  return out;
}

test('短片的資料：只有視訊截圖可以有短片，每一通最多一支；檔名是照片的檔名換成 .mp4；欄位齊全，沒有多的欄位', () => {
  for (const group of CALLS.groups) {
    assert.ok(!group.official || !('clip' in group.official), `${group.id}：官方合照裁切的那一張不放短片`);
    assert.ok(group.photos.filter((p) => p.clip).length <= 1, `${group.id}：每一通最多一支短片`);
  }
  for (const item of DATA.callPhotos.items) { assert.ok(!('clip' in item), '2026-10-08 那一組（data.js 的 callPhotos）沒有短片'); }
  const clips = allClips();
  assert.equal(new Set(clips.map((c) => c.clip.src)).size, clips.length, '同一支短片不可以出現兩次');
  for (const { clip, photo } of clips) {
    assert.match(clip.src, CLIP_RE, `${clip.src}：檔名要是 ayaka_月日[_c第幾通]_編號，副檔名是 .mp4`);
    assert.equal(clip.src, photo.src.replace(/\.jpg$/, '.mp4'), `${clip.src}：短片的檔名是對應那張照片的檔名換成 .mp4`);
    assert.deepEqual(Object.keys(clip).sort(), CLIP_KEYS, `${clip.src}：clip 的欄位是 src、width、height、duration、bytes、alt_ja、alt_zh（要加別的欄位，先改這個測試）`);
    for (const key of ['width', 'height', 'bytes']) { assert.ok(Number.isInteger(clip[key]) && clip[key] > 0, `${clip.src}：${key} 要是正整數`); }
    assert.ok(typeof clip.duration === 'number' && Math.abs(clip.duration * 10 - Math.round(clip.duration * 10)) < 1e-9, `${clip.src}：duration 是秒數，寫到小數一位`);
    assert.ok(fs.existsSync(path.join(ROOT, clip.src)), `找不到 ${clip.src}`);
  }
});

test('目前的內容：三支短片（12/17 一支，12/15 的兩通各一支）', () => {
  // 新增或拿掉短片時，這裡要一起改（用來擋「不小心少了一支」或「多放了一支沒有說明的」）
  const shape = allClips().map(({ clip, group }) => [group.id, path.basename(clip.src)]);
  assert.deepEqual(shape, [['2026-12-17', 'ayaka_1217_15.mp4'], ['2026-12-15-2', 'ayaka_1215_c2_07.mp4'], ['2026-12-15-1', 'ayaka_1215_c1_07.mp4']]);
});

test('短片的檔案：一條 H.264 視訊軌，沒有音軌、字幕與任何中繼資料；尺寸、長度、大小和資料相同；3 到 10 秒、2.5 MB 以下、每秒 30 格', () => {
  for (const { clip, photo } of allClips()) {
    const buf = fs.readFileSync(path.join(ROOT, clip.src));
    const { problems, info } = inspectMp4(buf);
    assert.deepEqual(problems, [], `${clip.src} 不符合短片的規格（先跑 node scripts/mp4-check.js 看原因）`);
    assert.equal(info.codec, 'avc1');
    assert.deepEqual({ width: info.width, height: info.height }, { width: clip.width, height: clip.height }, `${clip.src} 的尺寸和資料不符`);
    assert.ok(Math.abs(info.duration - clip.duration) < 0.05, `${clip.src} 的長度是 ${info.duration} 秒，資料寫的是 ${clip.duration}`);
    assert.equal(buf.length, clip.bytes, `${clip.src} 的檔案大小和資料不符`);
    assert.ok(buf.length <= MAX_BYTES, `${clip.src} 超過 2.5 MB`);
    assert.ok(clip.duration >= MIN_SECONDS && clip.duration <= MAX_SECONDS, `${clip.src} 的長度要在 ${MIN_SECONDS} 到 ${MAX_SECONDS} 秒之間`);
    assert.equal(info.fps, FPS, `${clip.src} 要是每秒 ${FPS} 格`);
    assert.equal(info.frames, Math.round(clip.duration * FPS), `${clip.src} 的格數和長度對不起來`);
    // 放大檢視裡影片剛好蓋在照片上：兩者要同比例（差距 1% 以內）；短片也不比照片大（沒有放大）
    const photoRatio = photo.width / photo.height;
    assert.ok(Math.abs(clip.width / clip.height - photoRatio) <= photoRatio * 0.01, `${clip.src} 和對應的照片比例不同（${clip.width}×${clip.height} 對 ${photo.width}×${photo.height}）`);
    assert.ok(clip.width <= photo.width && clip.height <= photo.height, `${clip.src} 比對應的照片大：短片不放大`);
  }
});

test('短片匯入之後沒有再被改過：SHA-256 和記下的相同（test/calls-clip-sha256.json）；photos/calls/ 裡的 .mp4 就是資料提到的那幾支', () => {
  const record = JSON.parse(read('test/calls-clip-sha256.json'));
  const inData = allClips().map((c) => path.basename(c.clip.src)).sort();
  const inFolder = fs.readdirSync(DIR).filter((f) => /\.(mp4|m4v|mov|webm|vtt|srt|m4a|mp3|aac|wav)$/i.test(f)).sort();
  assert.deepEqual(inFolder, inData, 'photos/calls/ 裡的影片檔和 calls-data.js 提到的要一一對應（也不能有字幕或聲音檔）');
  assert.deepEqual(Object.keys(record).sort(), inData, 'test/calls-clip-sha256.json 和資料裡的短片要一一對應');
  for (const name of inData) {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(DIR, name))).digest('hex');
    assert.equal(hash, record[name], `${name} 和交付時的檔案不同`);
  }
});

test('短片的文字說明只描述看得到的動作：日文與中文都有，沒有引號，也不寫成誰說的話', () => {
  for (const { clip, photo } of allClips()) {
    for (const text of [clip.alt_ja, clip.alt_zh]) {
      assert.ok(typeof text === 'string' && text.trim(), `${clip.src} 缺少 alt_ja / alt_zh`);
      assert.doesNotMatch(text, /[「」『』“”"'‘’:：]/, `${clip.src}：說明不用引號或冒號（不寫成誰說的話）`);
      assert.doesNotMatch(text, /と言|って言|と話|說「|說：|表示/, `${clip.src}：只描述看得到的動作，不寫她說了什麼`);
      assert.ok(text.length <= 24, `${clip.src}：說明請保持簡短（${text}）`);
    }
    assert.notEqual(clip.alt_ja, photo.alt_ja, `${clip.src}：短片的說明寫的是動作，不是照搬照片的替代文字`);
    assert.notEqual(clip.alt_zh, photo.alt_zh);
  }
});

test('短片的介面文字：日文與中文都有；長度那一句有 {seconds}，而且寫明沒有聲音', () => {
  for (const key of UI_KEYS) {
    const pair = DATA.ui[key];
    assert.ok(pair && typeof pair.ja === 'string' && pair.ja.trim() && typeof pair.zh === 'string' && pair.zh.trim(), `ui.${key} 缺少日文或中文`);
  }
  for (const lang of ['ja', 'zh']) { assert.ok(DATA.ui.callsClipMeta[lang].includes('{seconds}'), `ui.callsClipMeta.${lang} 缺少 {seconds}`); }
  assert.match(DATA.ui.callsClipMeta.ja, /音声なし/);
  assert.match(DATA.ui.callsClipMeta.zh, /無聲/);
  // 和網站其他地方的寫法一致：重新載入用同一句（小遊戲照片載入失敗時也是這一句）；中文不用日文的中黑點
  assert.deepEqual(DATA.ui.callsClipRetry, DATA.ui.memoryImageRetry, '「重新載入」的說法全站相同');
  for (const key of UI_KEYS) { assert.doesNotMatch(DATA.ui[key].zh, /・/, `ui.${key} 的中文不用「・」`); }
  // 短片顯示在畫面上時，日期那一行不寫「截圖」：日文和照片的標籤同一句，中文換一句
  assert.equal(DATA.ui.callsClipCaptionDate.ja, DATA.ui.callPhotoCaptionDate.ja);
  assert.ok(DATA.ui.callsClipCaptionDate.zh.includes('{date}') && !/截圖|照片/.test(DATA.ui.callsClipCaptionDate.zh), '中文的那一句不寫成截圖或照片');
  const src = code('calls.js');
  for (const key of UI_KEYS) { assert.ok(src.includes(`'${key}'`), `calls.js 沒有用到 ui.${key}`); }
});

test('calls.js 與 calls.html：按下播放才建立 <video>；沒有自動播放、循環與內建的控制列；離開時拿掉來源', () => {
  const html = read('calls.html').replace(/<!--[\s\S]*?-->/g, '');   // 去掉註解
  assert.doesNotMatch(html, /<video|<audio|<track|<source[^>]*type="video/i, 'calls.html 裡不寫死 <video>：按下播放時才由 calls.js 建立');
  assert.match(html, /<span class="calls-clip" id="lightbox-clip" hidden>/, '播放鈕那一列預設是收起來的');
  assert.match(html, /<button type="button" class="calls-clip__btn" id="lightbox-clip-btn" aria-describedby="lightbox-clip-meta lightbox-clip-desc"><\/button>/);
  // 短片的狀態有自己的宣告區，和照片的宣告區（第幾張）分開，寫法相同
  assert.match(html, /<p class="visually-hidden" id="lightbox-status" aria-live="polite" aria-atomic="true"><\/p>\s*<p class="visually-hidden" id="lightbox-clip-live" aria-live="polite" aria-atomic="true"><\/p>/);
  const src = code('calls.js');
  assert.equal((src.match(/createElement\('video'\)/g) || []).length, 1, '只有一個地方會建立 <video>');
  assert.doesNotMatch(src, /autoplay|\bloop\b|'controls'|\.controls\b|new Audio|<video/i, '沒有自動播放、循環、內建控制列');
  assert.doesNotMatch(src, /\.volume\b|\.muted = false|removeAttribute\('muted'\)/, '不會把聲音打開');
  assert.match(src, /video\.muted = true;/);
  assert.match(src, /video\.setAttribute\('playsinline', ''\);/);
  assert.match(src, /video\.removeAttribute\('src'\);\s*try \{ video\.load\(\); \}/, '離開時拿掉來源並 load()，讓瀏覽器停止下載');
  // 取出某一個函式的內容（到下一個同一層的 function 為止），下面幾條只在那個函式裡面比對
  const body = (name) => {
    const start = src.indexOf(`  function ${name}(`);
    assert.ok(start >= 0, `calls.js 沒有 ${name}()`);
    const end = src.indexOf('\n  function ', start + 1);
    return src.slice(start, end < 0 ? src.length : end);
  };
  assert.match(body('showPhoto'), /releaseClip\(\);[\s\S]*state\.photoGroup = groupIndex;/, '換照片時先把短片停掉');
  assert.match(body('releaseClip'), /keepFocusInside\(video\);[\s\S]*video\.removeAttribute\('src'\);[\s\S]*removeChild\(video\);[\s\S]*announceClip\(''\);/, '拿掉影片之前先顧好焦點，最後清空短片的宣告區');
  assert.match(src, /var clipLive = qs\('#lightbox-clip-live'\);/, '短片的狀態寫進自己的宣告區');
  assert.doesNotMatch(body('setClipPhase') + body('startClip') + body('announceClip') + body('releaseClip'), /lightbox-status/, '短片的狀態不寫進照片的宣告區（那裡是第幾張）');
  assert.match(body('announceClip'), /clipLive\.textContent !== text/, '宣告的文字沒有變的時候不重寫');
  assert.match(body('startClip'), /announceClip\('callsClipLoading'\);/, '載入中也要宣告（影片沒有聲音，不宣告的話分不出是在載入還是當掉）');
  assert.match(src, /video\.addEventListener\('waiting', function \(\) \{[\s\S]{0,260}announceClip\('callsClipLoading'\);/, '播到一半停下來等資料時也宣告載入中');
  assert.match(body('setClipPhase'), /phase === 'paused' && clipState\.video\.readyState >= 2 && !clipState\.video\.seeking && clipState\.video\.width > 0/, '暫停時也要等跳轉完成、而且量得到大小才顯示影片');
  assert.match(body('startClip'), /var frozen = clipState\.phase === 'paused' && clipState\.video\.readyState >= 2 && clipState\.video\.width > 0;/, '還在等照片（寬度是 0）的短片，再按播放時要回到載入中、繼續等照片');
  // 影片不會拿到焦點：點它不移動焦點；還不知道要多大之前不佔面積
  assert.match(src, /video\.addEventListener\('mousedown', function \(e\) \{ e\.preventDefault\(\); \}\);/, '點影片不會讓它拿到焦點');
  assert.match(src, /video\.setAttribute\('width', '0'\);\s*video\.setAttribute\('height', '0'\);/, '還不知道大小之前，影片不佔任何面積');
  assert.match(src, /if \(!video\.paused && !video\.ended && !video\.seeking && video\.readyState >= 2\) \{ setClipPhase\(clipState, 'playing'\); \}/, '跳轉途中不顯示影片');
  // 連按兩下（或連點兩下）打開時，第二下不會把剛打開的放大檢視關掉：記下打開的時間，0.4 秒內點暗色區域不算
  assert.match(body('openLightbox'), /state\.openedAt = nowMs\(\);/);
  assert.match(body('openLightbox'), /state\.openedPoint = e && e\.detail > 0 \? \{ x: e\.clientX, y: e\.clientY \} : null;/, '用滑鼠或觸控打開時記下位置');
  assert.match(body('isOpeningRepeat'), /state\.openedPoint = null;\s*if \(!point \|\| !e \|\| !\(e\.detail > 0\)\) \{ return false; \}[\s\S]*return \(e\.detail > 1 \|\| \(!!t && t - state\.openedAt < 400\)\) && Math\.abs\(e\.clientX - point\.x\) <= 20 && Math\.abs\(e\.clientY - point\.y\) <= 20;/, '只看打開後的第一次點按，而且要在打開的位置附近；鍵盤按出來的不算');
  assert.match(body('toggleClip'), /^  function toggleClip\(e\) \{\s*if \(isOpeningRepeat\(e\)\) \{ return; \}/, '點影片或播放鈕也一樣');
  assert.match(src, /lightbox\.addEventListener\('click', function \(e\) \{\s*if \(isOpeningRepeat\(e\)\) \{ return; \}/, '點暗色區域關閉也一樣');
  // 量不到影片要多大、照片又還沒到的時候先不開始播；照片有結果（載入或失敗）才播
  assert.match(body('startClip'), /if \(clipState\.video\.getAttribute\('width'\) === '0' && lbImg && !lbImg\.complete\) \{ clipState\.waiting = true; return; \}\s*beginPlayback\(clipState\);/);
  assert.match(body('onStillSettled'), /classList\.toggle\('still-failed', lbImg\.complete && !\(lbImg\.naturalWidth > 0\)\); \}\s*sizeClipVideo\(\);[\s\S]*clipState\.waiting && clipState\.phase === 'loading'[\s\S]*beginPlayback\(clipState, true\);/);
  assert.match(body('showPhoto'), /classList\.toggle\('still-failed', sameStill && lbImg\.complete && !\(lbImg\.naturalWidth > 0\)\);/, '換照片時把「照片載不到」的記號拿掉；同一張再打開時照目前的狀態補上');
  // calls.css 有兩條規則的效果只有在 WebKit 與 Firefox 才看得出來，Chromium 的瀏覽器檢查測不到，這裡確認它們還在
  const clipCss = fs.readFileSync(path.join(ROOT, 'calls.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(clipCss, /@media \(max-height: 479px\) \{[^@]*\.calls-page \.lightbox\.has-clip\.still-failed \.lightbox__stage \{ min-width: min\(30vw, 112px\); \}/, '照片確定載不到時，矮視窗裡照片那一區保留一塊量得到的寬度');
  assert.match(clipCss, /@media \(max-height: 399\.98px\) and \(max-width: 479\.98px\) \{[^@]*\.calls-page \.lightbox\.has-clip \.calls-clip__btn:focus-visible \{ outline-offset: -5px; \}/, '最矮的橫排版面，播放鈕的焦點框畫在按鈕裡面');
  assert.match(body('beginPlayback'), /if \(afterWait && err && err\.name === 'NotAllowedError'\) \{ setClipPhase\(clipState, 'paused'\); return; \}/, '等照片之後由程式開始播、被瀏覽器要求先點按而擋下來的時候，不當成載入失敗');
  assert.match(body('onStillSettled'), /beginPlayback\(clipState, true\);/, '只有等照片的那條路這樣處理');
  assert.match(body('onStillSettled'), /revealClipButton\(\);\n  \}/, '照片有結果之後，把被推到畫面外的播放鈕帶回來');
  assert.match(body('revealClipButton'), /doc\.activeElement !== clipBtn \|\|[^\n]*\) \{ return; \}[\s\S]*doc\.elementFromPoint\(x, y\);[\s\S]*clipBtn\.contains\(hit\);[\s\S]*if \(seen\) \{ return; \}\s*lightbox\.focus\(\{ preventScroll: true \}\);\s*clipBtn\.focus\(\);/, '只在焦點在播放鈕上、而且它被遮住或在畫面外（點不到）時，把焦點移開再移回來（不自己捲動頁面）');
  assert.doesNotMatch(body('revealClipButton'), /lightbox__nav|lbNav/, '不拿底部按鈕列的位置來判斷（寬畫面的版面裡那一列疊在整個畫面上）');
  assert.match(body('startClip'), /\n    beginPlayback\(clipState\);\n/, '直接按播放的那條路不帶這個記號');
  assert.match(body('pauseClip'), /if \(clipState\.waiting\) \{ clipState\.waiting = false; setClipPhase\(clipState, 'paused'\); return; \}\s*clipState\.video\.pause\(\);/, '還在等照片時暫停，回到可以按播放的狀態');
  assert.match(body('toggleClip'), /pauseClip\(clipState\);/);
  assert.match(src, /if \(doc\.hidden && clipState && \(clipState\.phase === 'loading' \|\| clipState\.phase === 'playing'\)\) \{ pauseClip\(clipState\); \}/, '切到背景時也走同一條暫停的路（還在等照片的短片不會在背景開始播）');
  // 日期那一行：短片顯示在畫面上時換一句
  assert.match(body('renderCaption'), /classList\.contains\('is-shown'\)[\s\S]*ui\('callsClipCaptionDate'\)[\s\S]*photoCaption\(group, item\)/);
  assert.match(src, /if \(e\.repeat && e\.key === 'Enter' && e\.target === clipBtn\) \{ e\.preventDefault\(\); return; \}/, '按住 Enter 時重複的那幾下不算');
  assert.doesNotMatch(src, /createObjectURL|MediaSource|srcObject|captureStream|\.requestFullscreen|requestPictureInPicture/, '影片只從同站的檔案播放，不做別的事');
  // 關閉放大檢視時把短片停掉；但 close 事件晚到、放大檢視已經重新打開時什麼都不做（不然會清掉新的影片與捲動鎖定）
  assert.match(src, /function onLightboxClosed\(\) \{\s*if \(lightbox && \(lightbox\.open \|\| state\.fallbackOpen\)\) \{ return; \}\s*releaseClip\(\);/, '關閉放大檢視時把短片停掉（已經重新打開時不處理）');
  // 影片的大小用 width／height 屬性設定，不用行內樣式（calls.test.js 另有一條擋 .style）。
  // 平常就是照片量到的大小；照片還沒載入或載入失敗、量不到大小時，改用照片資料的比例在照片那一區裡算，
  // 而且不超過照片本身的寬度；照片載入之後再量一次。實際的行為由 scripts/qa-calls.js 檢查（照片慢到、照片載入失敗）
  assert.match(src, /var box = lbImg\.getBoundingClientRect\(\);\s*var width = box\.width;\s*var height = box\.height;/, '先量照片目前的大小');
  assert.match(src, /if \(!\(lbImg\.complete && lbImg\.naturalWidth > 0 && width > 0 && height > 0\) && lbStage && photo\.width && photo\.height\) \{/, '照片還沒好的時候才用後備的算法');
  assert.match(src, /var ratio = photo\.width \/ photo\.height;\s*width = area\.width >= 1 && area\.height >= 1 \? Math\.min\(area\.width, area\.height \* ratio, photo\.width\) : 0;\s*height = width \/ ratio;/, '後備的大小：照照片的比例放進照片那一區，不超過照片的寬度；那一區還沒有大小時不猜');
  assert.match(src, /if \(width > 0 && height > 0\) \{\s*clipState\.video\.setAttribute\('width', String\(Math\.ceil\(width\)\)\);\s*clipState\.video\.setAttribute\('height', String\(Math\.ceil\(height\)\)\);\s*\}/, '寬與高都用屬性設定');
  assert.match(src, /lbImg\.addEventListener\('load', onStillSettled\); lbImg\.addEventListener\('error', onStillSettled\);/, '照片載入（或載不到）之後重新對齊');
});

test('只有視訊回憶頁會播放影片：其他頁面的 CSP 沒有 media-src，其他頁面、程式與樣式也沒有 <video> 或 .mp4', () => {
  const csp = (html) => (html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/) || [])[1] || '';
  assert.match(csp(read('calls.html')), /(^|; )media-src 'self'(;|$)/, 'calls.html 只允許播放同站的影片');
  assert.doesNotMatch(csp(read('calls.html')), /media-src [^;]*(\*|data:|blob:|https?:)/, 'media-src 只有 \'self\'');
  const others = fs.readdirSync(ROOT).filter((f) => /\.(html|js|css)$/.test(f) && !['calls.html', 'calls.js', 'calls.css', 'calls-data.js'].includes(f));
  assert.ok(others.includes('index.html') && others.includes('app.js') && others.includes('styles.css'));
  for (const file of others) {
    const text = read(file);
    assert.doesNotMatch(text, /media-src/, `${file}：沒有短片的頁面，CSP 不該有 media-src`);
    assert.doesNotMatch(text, /<video|createElement\('video'\)|\.mp4\b/i, `${file} 不該有影片`);
  }
});

test('整個 repo 裡的影片、聲音與字幕檔只有資料裡的這幾支短片', () => {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.git', '.claude', 'qa-output'].includes(entry.name)) { continue; }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); }
      else if (/\.(mp4|mov|m4v|webm|mkv|avi|mp3|m4a|aac|wav|ogg|opus|flac|vtt|srt)$/i.test(entry.name)) { found.push(path.relative(ROOT, full).split(path.sep).join('/')); }
    }
  };
  walk(ROOT);
  assert.deepEqual(found.sort(), allClips().map(({ clip }) => clip.src).sort());
});

/* ---------- 這項檢查本身有效：用程式組出各種不該公開的 MP4，確認都會被認出來 ---------- */
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const box = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]); };
const full = (type, version, flags, ...parts) => box(type, Buffer.from([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...parts);
const IDENTITY = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];
const ROTATED = [0, 0x00010000, 0, -0x00010000 >>> 0, 0, 0, 0, 0, 0x40000000];

/** 組一支最小的 MP4（畫面資料是假的）。options 用來做出各種「不該公開」的情況。 */
function build(options = {}) {
  const o = { times: 0, leftover: 0, moovFirst: true, frames: 3, extraInMoov: [], extraInTrak: [], extraInStbl: [], extraTop: [], audioTrack: false, matrix: IDENTITY, codec: 'avc1', sei: null, ...options };
  const samples = Array.from({ length: o.frames }, (_, i) => {
    // 假的畫面：第一個位元組是 NAL 的種類（0x65 是關鍵格 IDR，0x41 是一般的格），接著 slice 開頭的三個欄位是真的
    //（從畫面的開頭開始、種類是 I 或 P、用第 0 組 PPS），再後面是填充的位元組
    const nals = [Buffer.concat([Buffer.from(i === 0 ? [0x65, 0x88, 0x80] : [0x41, 0x9a]), Buffer.alloc(20 + i, 0xab)])];
    if (o.sei && i === 0) { nals.unshift(Buffer.concat([Buffer.from([0x06, o.sei, 4]), Buffer.from('abcd'), Buffer.from([0x80])])); }
    return Buffer.concat(nals.map((nal) => Buffer.concat([u32(nal.length), nal])));
  });
  const matrix = Buffer.concat(o.matrix.map(u32));
  // 真的 SPS 與 PPS（檢查會把它們從頭讀到尾）：High profile、level 3.1、720×960（45×60 個 macroblock）、4:2:0、8 bit、沒有裁切
  const sps = Buffer.from([0x67, 0x64, 0x00, 0x1f, 0xac, 0xb4, 0x05, 0xa0, 0xf3, 0x20]);
  const pps = Buffer.from([0x68, 0xee, 0x3c, 0x80]);
  const avcC = box('avcC', Buffer.from([1, 100, 0, 31, 0xff, 0xe1]), u16(sps.length), sps, Buffer.from([1]), u16(pps.length), pps, Buffer.from([0xfd, 0xf8, 0xf8, 0]));
  const entry = box(o.codec, Buffer.alloc(6), u16(1), Buffer.alloc(16), u16(720), u16(960), u32(0x00480000), u32(0x00480000), u32(0), u16(1), Buffer.alloc(32), u16(0x18), u16(0xffff), avcC);
  const trak = (offset, handler) => {
    const stbl = box('stbl', full('stsd', 0, 0, u32(1), entry), full('stts', 0, 0, u32(1), u32(o.frames), u32(1000)), full('stss', 0, 0, u32(1), u32(1)),
      full('stsc', 0, 0, u32(1), u32(1), u32(o.frames), u32(1)), full('stsz', 0, 0, u32(0), u32(o.frames), ...samples.map((s) => u32(s.length))), full('stco', 0, 0, u32(1), u32(offset)), ...o.extraInStbl);
    const minf = box('minf', full('vmhd', 0, 1, Buffer.alloc(8)), box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))), stbl);
    const mdhd = full('mdhd', 0, 0, u32(o.times), u32(o.times), u32(30000), u32(o.frames * 1000), u16(0x55c4), u16(0));
    const hdlr = full('hdlr', 0, 0, u32(0), Buffer.from(handler), Buffer.alloc(12), Buffer.from('VideoHandler\0'));
    const tkhd = full('tkhd', 0, 3, u32(o.times), u32(o.times), u32(1), u32(0), u32(o.frames * 100), Buffer.alloc(8), u16(0), u16(0), u16(0), u16(0), matrix, u32(720 * 65536), u32(960 * 65536));
    return box('trak', tkhd, box('mdia', mdhd, hdlr, minf), ...o.extraInTrak);
  };
  const moov = (offset) => {
    const mvhd = full('mvhd', 0, 0, u32(o.times), u32(o.times), u32(3000), u32(o.frames * 100), u32(0x00010000), u16(0x0100), Buffer.alloc(10), Buffer.concat(IDENTITY.map(u32)), Buffer.alloc(24), u32(2));
    return box('moov', mvhd, trak(offset, 'vide'), ...(o.audioTrack ? [trak(offset, 'soun')] : []), ...o.extraInMoov);
  };
  const ftyp = box('ftyp', Buffer.from('mp42'), u32(1), Buffer.from('isommp41mp42'));   // 和三支短片相同的寫法（檢查只接受清單裡的種類）
  const mdat = box('mdat', ...samples, Buffer.alloc(o.leftover, 0x11));
  if (o.moovFirst) { return Buffer.concat([ftyp, moov(ftyp.length + moov(0).length + 8), mdat, ...o.extraTop]); }
  return Buffer.concat([ftyp, mdat, moov(ftyp.length + 8), ...o.extraTop]);
}

test('這項檢查本身有效：帶音軌、留著聲音資料、中繼資料、時間欄位、旋轉、edit list、檔尾資料的 MP4 都會被認出來', () => {
  const problems = (options) => inspectMp4(build(options)).problems;
  const has = (list, pattern, label) => assert.ok(list.some((p) => pattern.test(p)), `${label} 沒有被認出來（得到：${list.join('｜') || '沒有問題'}）`);
  assert.deepEqual(problems(), [], '乾淨的檔案不該有問題');
  has(problems({ audioTrack: true }), /有 2 條軌/, '第二條軌（聲音）');
  has(problems({ leftover: 64 }), /mdat 有 \d+ 個位元組，視訊軌的畫面只用到 \d+ 個/, '只從目錄拿掉、資料還留在 mdat 裡的聲音');
  has(problems({ extraInMoov: [box('udta', box('\u00a9xyz', Buffer.from('+35.0+139.0/')))] }), /moov 裡有不允許的方塊 udta/, 'udta（地點、裝置、日期）');
  has(problems({ extraInMoov: [full('meta', 0, 0, Buffer.alloc(8))] }), /moov 裡有不允許的方塊 meta/, 'meta');
  has(problems({ extraTop: [box('uuid', Buffer.alloc(24, 1))] }), /最上層 裡有不允許的方塊 uuid/, 'uuid（XMP）');
  has(problems({ extraTop: [box('free', Buffer.from('hidden text'))] }), /free 裡有不是 0 的資料/, '藏在空位裡的資料');
  assert.deepEqual(problems({ extraTop: [box('free', Buffer.alloc(16))] }), [], '內容全部是 0 的空位可以留著');
  assert.equal(problems({ times: 3900000000 }).filter((p) => /建立／修改時間不是 0/.test(p)).length, 3, 'mvhd、tkhd、mdhd 的時間');
  has(problems({ moovFirst: false }), /moov 在 mdat 後面/, '目錄在後面（不是 fast start）');
  has(problems({ extraInTrak: [box('edts', full('elst', 0, 0, u32(1), u32(300), u32(1000), u32(0x00010000)))] }), /trak 裡有不允許的方塊 edts/, 'edit list');
  has(problems({ extraInStbl: [full('ctts', 0, 0, u32(1), u32(3), u32(1000))] }), /stbl 裡有不允許的方塊 ctts/, 'B-frame 的時間位移');
  has(problems({ matrix: ROTATED }), /tkhd 有旋轉或變形/, '旋轉');
  has(problems({ codec: 'hvc1' }), /編碼是 hvc1/, '不是 H.264');
  has(problems({ sei: 4 }), /ITU-T T\.35/, '隱藏字幕');
  has(problems({ sei: 5 }), /畫面以外的 NAL 單元：種類 6（SEI/, '編碼器留在視訊資料裡的訊息（SEI）');
  has(problems({ frames: 0, leftover: 64 }), /這條軌沒有任何一格/, '一格都沒有的軌（不能因此跳過 mdat 的核對）');
  has(problems({ extraTop: [box('ftyp', Buffer.from('+35.0+139.0/'))] }), /最上層 裡有 2 個 ftyp/, '假裝成 ftyp 的檔尾資料');
  has(problems({ extraInStbl: [full('stco', 0, 0, u32(0), Buffer.from('hidden text!'))] }), /stbl 裡有 2 個 stco/, '藏在第二個 stco 裡的資料');
  // 更多的情況（SPS 的裁切、兩個文字欄位、每個方塊的長度與內容、壞掉或被截斷的檔案…）在 test/mp4-check.test.js
  has(inspectMp4(Buffer.concat([build(), Buffer.from('extra')])).problems, /不是完整的方塊|檔尾/, '檔尾多出來的資料');
  has(inspectMp4(Buffer.from('this is not a movie file at all, just text')).problems, /不是 MP4/, '不是 MP4 的檔案');

  // 用真的短片再確認一次：改掉一個時間欄位、在檔尾加資料，都要被認出來（資料裡一支短片都沒有時，這一段不做）
  const first = allClips()[0];
  if (!first) { return; }
  const real = fs.readFileSync(path.join(ROOT, first.clip.src));
  assert.deepEqual(inspectMp4(real).problems, []);
  const mvhd = real.indexOf(Buffer.from('mvhd'));
  assert.ok(mvhd > 0);
  const touched = Buffer.from(real);
  touched.writeUInt32BE(3900000000, mvhd + 8);   // mvhd 的建立時間
  has(inspectMp4(touched).problems, /mvhd 的建立／修改時間不是 0/, '真的短片被改過時間欄位');
  has(inspectMp4(Buffer.concat([real, Buffer.from('tail')])).problems, /不是完整的方塊|檔尾/, '真的短片檔尾加了資料');
});
