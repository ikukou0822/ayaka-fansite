# 第二階段工作清單

> **2026-11-14 補充**：這份文件寫的是公開的靜態網站。之後網站主人另外要求新增需要密碼的私密區（密碼登入、私人合照、訪客回覆），那是分開部署的後端，不受這份文件裡「純靜態、沒有後端、沒有表單」的限制；說明在 [backend/README.md](backend/README.md)。

BRIEF.md 的網站完成並 push 之後，依序完成以下每一項。每完成一項就 commit 並 push 到 `main`（push 前先 `git pull --rebase origin main`）。中途不用停下來詢問；遇到需要網站主人決定的事，先採用最保守的做法，並記在 README 最後的「待確認事項」。

另外有兩個獨立的審查 session 同時在檢查這個網站，報告放在其他分支（不會改動 `main`）：

- 安全稽核：`origin/review-security` 分支的 `security-audit.md`（編號 S-01…）
- 質感審查：`origin/review-design` 分支的 `design-review.md`（編號 D-01…）

每完成下面任何一項之後，先執行 `git fetch origin review-security review-design`，用 `git show origin/review-security:security-audit.md` 與 `git show origin/review-design:design-review.md` 讀取報告，修正其中優先度為「高」、狀態為「未處理」的項目，再進行下一項。commit 訊息註明處理了哪些編號（例如 `fix S-03, D-05`）。審查報告的建議如果和事實、版權或安全原則衝突，以這份清單和 BRIEF.md 為準。

## 1. 質感與內容完整度（最優先）

網站主人希望內容更完整、更有質感。用設計師的眼光重新檢視整個網站，邊截圖邊修改，直到每一區都經得起細看：

- 視覺：建立清楚的字級系統與留白節奏；白色系底色＋一個低彩度的主色，搭配取自「虹（彩虹）」意象的細緻點綴（漸層細線、光暈等），但不要使用任何官方 logo 或官方視覺；照片的呈現（比例、圓角、陰影、說明文字）要一致；動畫只保留一個開場的主要演出，其餘克制；深色模式要另外調色，不要只是反轉
- 首頁主視覺：照片、名字（AYAKA／彩花／あやか）、應援標語的排版要有層次，不要做成一般的模板樣式
- 內容補齊（只用確定的事實，不確定的寫「待補」，不要自己編）：
  - 年表加上兩個可以從網站主人照片確認的節點：2026-07-01 NiziU 精選輯《Portfolio》發行（活動現場海報上的資訊）、2026-08-23 網站主人參加活動並拍下相簿裡的照片
  - 相簿每張照片顯示日期與 `photos.json` 裡的說明
  - 應援留言區準備 3～5 段日中對照的範例留言（語氣溫柔、不誇張），可以輪播或並列，網站主人之後會換成自己的話
  - 新增「關於這個網站」：說明這是一位 WithU 做的非官方應援網站、照片由網站主人拍攝、請勿轉載
  - 頁尾顯示最後更新日期
- 日文文案請用自然的日文；中文用台灣慣用的繁體中文

## 2. 安全強化

- 所有 JavaScript 與 CSS 放在獨立檔案；HTML 裡不要有 inline `<script>`、`<style>`、`style="…"` 或 `onclick` 之類的屬性
- 每個 HTML 加上嚴格的 Content-Security-Policy meta：`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; upgrade-insecure-requests`。真的需要時才最小幅度放寬，並在 SECURITY.md 寫明原因
- 不載入任何第三方資源：不用 CDN、Google Fonts、分析或追蹤工具。字型改用系統字型堆疊；如果一定要特殊字型，自架 OFL 授權字型的子集，並附上授權檔
- 加上 `<meta name="referrer" content="no-referrer">`；所有外部連結加 `rel="noopener noreferrer"`
- 防止網站被別人用 iframe 嵌入：GitHub Pages 不能設定 X-Frame-Options，改用 JS 偵測（`window.top !== window.self`）時把頁面導回最上層
- 寫進畫面的資料一律用 `textContent`／`createElement`，不要用 `innerHTML` 插入資料
- 新增 `SECURITY.md`：說明網站是純靜態、沒有後端、沒有表單、不收集任何資料，以及上面每一項防護的用途
- 在 README 加「帳號安全建議」：GitHub 開啟兩步驟驗證、Pages 設定勾選 Enforce HTTPS、`main` 分支開啟保護（禁止 force push 與刪除）

## 3. 品質檢查

- 用 headless Chrome（例如 `npm i puppeteer`，或其他可用的方法）在 375px、768px、1280px 三種寬度截圖檢查，修正跑版、文字被截斷、出現橫向捲動等問題
- 確認日文／中文切換時，每段文字都有對應翻譯，沒有漏掉的字串
- 生日倒數用日本時間測試邊界：6/19 23:59:59、6/20 00:00:00、6/21 00:00:00。把計算邏輯抽成可測試的函式，用 node 寫測試
- 無障礙：每張圖片都有 alt、文字對比足夠、只用鍵盤也能操作（包含相簿放大檢視的焦點管理）、尊重 `prefers-reduced-motion`
- 確認所有路徑都是相對路徑，放在 `https://ikukou0822.github.io/ayaka-fansite/` 這個子路徑下也能正常顯示

## 4. 載入速度與分享

- 為每張照片產生 WebP 版本（保留 JPEG 當備用），用 `<picture>`／`srcset` 依螢幕大小載入適當尺寸
- 新增 Open Graph／Twitter Card meta；分享圖從 `photos/ayaka-07.jpg` 裁一張 1200×630 的 `photos/og.jpg`，`og:image` 用絕對網址 `https://ikukou0822.github.io/ayaka-fansite/photos/og.jpg`
- 新增原創 favicon（例如花朵加彩虹的簡單圖形，不要用任何官方 logo），以及 `manifest.webmanifest`
- 新增同風格的 `404.html`

## 5. 文件

- 更新 README：怎麼改文字、換照片、加年表項目、改應援留言；GitHub Pages 的開啟步驟；安全說明摘要
- 在 README 最後列出這一階段做了哪些改動，以及「待確認事項」

## 6. 最後檢查

- 全部完成後，再跑一次第 3 項的所有檢查，並重新截圖確認第 1 項的質感，確認沒有新問題再 push

## 7. 修正循環（持續到台灣時間 10:45，也就是 UTC 02:45）

- 每 10 分鐘 `git fetch origin review-security review-design`，處理兩份報告中所有狀態為「未處理」的項目（高 → 中 → 低），每批修正都 commit 並 push 到 `main`
- 暫時沒有未處理項目時，自行繼續提升質感、內容完整度與安全性，並重跑第 3 項的檢查
- 到了 10:45 就停止新的修改，確認 `main` 是可以正常瀏覽的狀態，並在 README 最後更新改動清單與「待確認事項」

## 8. 小遊戲專區與照片配對（2026-12-07，分支 `feat-games-b`）

網站主人 2026-12-08 的需求第三～八節（雜誌介紹是同一份需求的另一部分，這一輪沒有做，「作品與訪談」與年表沒有更動）。這一版是設計方向 B：比首頁活潑、可愛一點。

- [x] `games.html`：獨立頁面，頁首頁尾和信頁相同，有回首頁的連結；每款遊戲一個 section，沒有空的佔位
- [x] 照片配對：6 組 12 張（照片 01、04、05、06、08、09），每局重新洗牌；牌與照片同為 4:5，不裁切
- [x] 邏輯（`game-memory-core.js`）與畫面（`game-memory.js`）分開；洗牌用 Fisher–Yates，亂數可以注入
- [x] 原創的花朵牌背、開花的進度列；深色模式另外調色
- [x] 已配對組數與回合數；翻開、配對成功／不同、全部完成各播報一次（`aria-live="polite"`）
- [x] 每張牌是 `<button>`；方向鍵／Tab 移動、Enter／Space 翻牌；已配對的牌仍然可以聚焦、讀得到
- [x] 錯配停留 1000ms 後翻回；等待期間的輸入、快速連點、重複點同一張都不影響狀態；重新開始會清掉計時器
- [x] 減少動態效果：不做翻轉動畫，停留時間不變
- [x] 遊戲中切換語言只換文字，不重置
- [x] 照片載入失敗：一行說明＋「重新載入」，只重新載入失敗的照片
- [x] 首頁入口：相簿裡活動照片下面的一行（不進導覽列、不是卡片）；首頁不載入遊戲的檔案
- [x] CSP 與首頁完全相同；沒有行內程式／樣式；不用 innerHTML；沒有對外請求；不儲存遊玩紀錄
- [x] `styles.css` 的私密區共用規則沒有更動（`build_static.py --check` 通過）；`backend/`、信、照片沒有更動
- [x] 測試：`node --test` 81 項（新增 30 項）；`scripts/qa-games.js`（新增）；`scripts/qa.js` 維持原本的結果
- [x] 文件：README「小遊戲」、DESIGN.md「小遊戲頁」、SECURITY.md 補上 `games.html`
- [ ] 沒有 commit、沒有 push、沒有發布：變更留在工作目錄，等評審比較 A、B 兩版之後再決定

## 8. 雜誌介紹（2026-12-08，分支 `feat-mag-a`）

網站主人的需求：在「作品與訪談」區新增「雑誌／雜誌介紹」小節，年表保留簡短的雜誌紀錄。這一輪只做雜誌（小遊戲、導覽列、最新消息、相簿與主視覺另外進行）。

做了什麼：

- `data.js`：新增 `magazines`（17 筆：個人封面 2、與其他成員 1、NiziU 團體 14），資料只用助理 2026-12-08 核對過的清單，沒有增加任何一筆或任何事實；`sources` 新增 18 筆，`nailex`、`niziu-nailex` 補上刊登日期；`ui` 在 `interviewsLead` 後面新增雜誌用的介面文字；區塊標題與說明改成「作品・雑誌・インタビュー／作品、雜誌與訪談」
- 年表：新增 2021-12-08（NYLON JAPAN 個人封面）、2023-08-24（smart 五人封面）；2026-04-23 NAILEX 那一筆文字不變，只加上 `magazine` 連結
- `index.html`（只動 `#works`）、`app.js`（`renderMagazines` 等，放在作品／訪談的繪製函式後面）、`styles.css`（`.mag-*`，接在 `.entry` 的規則後面；沒有動私密區共用的規則，沒有新增變數）
- 版面：照分類排成三段的目錄；前兩段每一筆完整呈現，團體 14 筆是預設收合的一覧。不放任何封面、內頁或官方圖片
- 測試：`node --test` 新增 6 項；`scripts/qa.js` 新增雜誌小節的檢查
- 文件：README（怎麼新增一筆雜誌、查證規則）、DESIGN.md（雜誌介紹的設計約定）

還沒做／留給網站主人決定的：見 README 的「待確認事項」。這個分支沒有 commit、沒有 push。

### 候選（尚未確認，不放上頁面）

下面這些沒有放上頁面；原因照查證紀錄原樣抄錄。之後找到出版社、雜誌官方、NiziU 官方或 Sony Music 官方的頁面可以確認時，再照 README「怎麼新增一筆雜誌」加入。

- DAZED KOREA 2025年4月號（NiziU 內頁特輯）：官方文章的網址現在是 404，無法用第一手頁面確認。
- 앳스타일（@star1）2024年5月號、2025年7月號（NiziU 內頁）：只有通路頁與新聞，沒有第一手來源。
- 2020 年夏天出道前的特輯（JJ 7/21、anan 7/29、ViVi 8/21、with 8/28）：Sony Music 媒體頁有列，但是以節目或製作人為主題的報導，看不出成員是否實際登場。
- スポーツ報知 2021-11-12：報紙，不是雜誌。
- 其他成員的個人或小組封面（mini、cyan、NAILON、NAILEX 10月号、NYLON JAPAN KUROMI ISSUE 等）：AYAKA 沒有登場，不列。

## 9. 導覽、選單與最新消息（2026-12-08，分支 `feat-int`）

網站主人的需求：導覽八項（加「ゲーム／小遊戲」、「作品」改名「作品・雑誌／作品與雜誌」）、窄畫面改成選單按鈕、首頁與遊戲頁同一條導覽；首頁新增「最新情報／最新消息」。
小遊戲的牌與版面、相簿裡的遊戲入口、雜誌介紹由另一位同時進行，這一輪沒有碰。

- [x] 導覽八項、固定順序；`index.html` 與 `games.html` 同一份標記（遊戲頁用 `index.html#…`，「ゲーム」是 `aria-current="page"`）
- [x] 1100px 以上一列（縮間距、不縮字）；1099px 以下「メニュー／選單」按鈕＋頁首下方的兩欄清單（`nav.js`）
- [x] 選單：Esc／再按一次／點外面／選了項目／焦點離開／視窗變寬都會收起；不是 modal、不鎖捲動；淡入 0.12 秒，減少動態時關閉
- [x] 首頁原有的行為保留：目前區塊的標示、點項目後捲動並把焦點移到區塊、跳到主要內容的連結、語言切換
- [x] 沒有 JavaScript 時導覽直接顯示（`nojs.css`）
- [x] 最新消息：`#news`（主視覺之後、個人資料之前）、`data.js` 的 `news`（三則，出處都是 `sony-media`）、`site.newsCount`
- [x] `styles.css` 的私密區共用規則沒有更動（`build_static.py --check` 通過）；`backend/`、信、照片沒有更動
- [x] 測試：`test/nav.test.js`、`test/news.test.js`、`scripts/qa-nav.js`（由 `qa.js`、`qa-games.js` 呼叫）
- [x] 文件：README（怎麼新增一則最新消息、導覽的文字、改動清單）、DESIGN.md（導覽與選單、最新消息）
- [ ] 沒有 commit、沒有 push：變更留在工作目錄，等和另一個分支合併
