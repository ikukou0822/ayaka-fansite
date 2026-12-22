/* =====================================================================
   nav.js — 頁首的選單鈕（index.html、games.html、calls.html 共用）。
   1100px 以上導覽排成一列，這個檔案什麼都不用做；較窄時八個項目收在「メニュー／選單」鈕裡，
   這裡只負責展開與收合：
   - 按鈕是 <button aria-expanded aria-controls>；展開的清單就是原本的導覽清單（同一份 HTML，不另外複製）
   - 不是 modal：不鎖捲動、不搶焦點、不困住 Tab
   - 收起的時機：再按一次按鈕、Esc、點選單外面、選了一個項目、鍵盤焦點離開選單、視窗變寬到桌機版面
   - 用 Esc 或按鈕收起時，焦點留在（回到）按鈕
   文字由各頁自己的程式填入（app.js、games.js、calls.js）；首頁「目前所在區塊」的標示在 app.js。樣式在 styles.css 的「導覽與選單」。
   沒有 JavaScript 時這個檔案不會執行：nojs.css 會把整個導覽（清單與按鈕）收掉，理由寫在 nojs.css 的開頭。
   ===================================================================== */
(function () {
  'use strict';

  var doc = document;
  var DESKTOP = '(min-width: 1100px)';   // 和 styles.css「導覽與選單」的斷點相同

  function setup() {
    var toggle = doc.getElementById('site-menu-toggle');
    var list = doc.getElementById('site-menu');
    var nav = toggle ? toggle.parentNode : null;
    if (!toggle || !list || !nav) { return; }

    function isOpen() { return toggle.getAttribute('aria-expanded') === 'true'; }
    function setOpen(open, focusToggle) {
      if (open === isOpen()) { return; }
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (!open && focusToggle) { toggle.focus(); }
    }

    toggle.addEventListener('click', function () { setOpen(!isOpen(), true); });

    // Esc：在頁面任何地方按都會收起；燈箱開著的時候選單一定是收起的，不會搶走燈箱的 Esc
    doc.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && isOpen()) { e.preventDefault(); setOpen(false, true); }
    });

    // 點選單外面
    doc.addEventListener('click', function (e) {
      if (isOpen() && !nav.contains(e.target)) { setOpen(false, false); }
    });

    // 選了一個項目：等瀏覽器處理完這次點選（捲到該區塊、把焦點移過去，或換頁）之後再收起
    list.addEventListener('click', function (e) {
      var node = e.target;
      while (node && node !== list && node.tagName !== 'A') { node = node.parentNode; }
      if (node && node.tagName === 'A') { window.setTimeout(function () { setOpen(false, false); }, 0); }
    });

    // 鍵盤焦點離開選單（Tab 走過最後一項、Shift+Tab 回到語言鈕）：收起，焦點才不會跑到選單底下看不見的地方
    nav.addEventListener('focusout', function (e) {
      if (isOpen() && e.relatedTarget && !nav.contains(e.relatedTarget)) { setOpen(false, false); }
    });

    // 視窗變寬（或旋轉）到桌機版面：收起，之後再變窄時不會是展開的
    if (typeof window.matchMedia === 'function') {
      var wide = window.matchMedia(DESKTOP);
      var onChange = function () { if (wide.matches) { setOpen(false, false); } };
      if (typeof wide.addEventListener === 'function') { wide.addEventListener('change', onChange); }
      else if (typeof wide.addListener === 'function') { wide.addListener(onChange); }   // 舊版 Safari
    }
  }

  if (doc.readyState === 'loading') { doc.addEventListener('DOMContentLoaded', setup); } else { setup(); }
}());
