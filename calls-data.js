/* =====================================================================
   calls-data.js — 「ビデオ通話の思い出／視訊回憶」（calls.html）的照片資料。
   這一頁的照片都列在這裡；頁面標題、說明、小標的寫法等介面文字在 data.js 的 ui（galleryCall*、calls*）。
   2026-10-08 那一組（首頁相簿也在用的 9 張）不在這個檔案：calls.js 會從 data.js 的 callPhotos 讀出來，接在最後面。

   規則：
   - groups 的順序就是網頁上的順序：新的在上面；同一天有兩通以上時，後面那一通在上面。
   - 每一組（一通視訊）：
       id        這一組的代號（英數與連字號、不重複；用來組出頁面上的 id）
       date      日期（YYYY-MM-DD）。小標會寫成「2026.12.15」
       round     同一天的第幾通（1、2…）；那一天只有一通就寫 null，小標只有日期
       pose      小標括號裡的小字（{ ja, zh }），只用來分辨同一天的幾通；不需要就寫 null
       official  （可以是 null）不是視訊截圖的照片：從官方合照裁出的 AYAKA。放在這一組的第一格，照片下面有註記
                 （ui.callsOfficialNote），不算進截圖的張數
       photos    視訊截圖，**照通話裡的時間先後排**（不是照檔名的編號）
   - 每張照片：src、width、height（要和檔案實際的尺寸相同）、alt_ja、alt_zh。
   - alt_ja／alt_zh 是替代文字：給螢幕閱讀器與圖片載不出來的時候用，頁面上不會顯示成圖說。
     ★ 只描述看得到的畫面（表情、手勢）。不寫她說了什麼，也不加引號、不寫成她的話；
       看不出來的事（在想什麼、通話進行到哪裡）也不寫。
   - 檔案在 photos/calls/：xxx.jpg（收到的檔案只拿掉 Content Credentials 那一段，沒有重新壓縮、放大或再修改；
     scripts/import_call_stills.py）與 scripts/make_call_images.py 產生的 xxx-480.webp、xxx-800.webp、xxx-1024.webp
     （只有比 JPEG 窄的尺寸才有）、xxx-full.webp。
     ★ 這些照片交到網站之前就裁切過，一部分還去掉了通話介面的光暈或陰影（README「視訊回憶頁」）：
       任何文字都不要把它們寫成「未加工」「無修圖」或「原圖」。
     新增一批照片的步驟見 README 的「視訊回憶頁」。
   - 短片（無聲）：照片可以多一個選填的 clip 欄位，表示「這張照片有一支對應的短片」。每一通最多一支。
       clip: { src, width, height, duration（秒）, bytes（檔案大小）, alt_ja, alt_zh }
     檔案是照片的檔名換成 .mp4（photos/calls/xxx.mp4），只留到編號；width、height、duration、bytes 要和檔案實際的相同。
     alt_ja／alt_zh 是短片的文字說明，給螢幕閱讀器用，頁面上不顯示：★ 一樣只描述看得到的動作，不寫她說了什麼。
     短片要符合的規格（一條 H.264 視訊軌、沒有音軌與中繼資料、3 到 10 秒、2.5 MB 以下）寫在 README「視訊回憶頁」的「之後怎麼加一支短片」；
     放進來之前先跑 node scripts/mp4-check.js photos/calls/xxx.mp4，並把 SHA-256 記進 test/calls-clip-sha256.json。
     ★ 短片是從螢幕錄影裁出來、去掉聲音、重新編碼過的：一樣不要寫成「未加工」「無修圖」或「原始影片」。
   - 改完請執行 node --test（會檢查檔案存在、尺寸相符、WebP 沒有放大、順序與張數，以及短片的結構）。
   ===================================================================== */
window.CALLS_DATA = {
  groups: [
    {
      id: '2026-12-17',
      date: '2026-12-17',
      round: null,
      pose: null,
      official: null,
      photos: [
        { src: 'photos/calls/ayaka_1217_01.jpg', width: 1125, height: 1500, alt_ja: '笑顔で手を振る', alt_zh: '笑著揮手' },
        { src: 'photos/calls/ayaka_1217_02.jpg', width: 1125, height: 1500, alt_ja: 'イヤホンに手を添えて笑う', alt_zh: '手扶著耳機笑' },
        { src: 'photos/calls/ayaka_1217_03.jpg', width: 1200, height: 1600, alt_ja: '静かなほほえみ', alt_zh: '靜靜的微笑' },
        { src: 'photos/calls/ayaka_1217_04.jpg', width: 1200, height: 1600, alt_ja: '口をすぼめた表情', alt_zh: '嘟嘴的表情' },
        { src: 'photos/calls/ayaka_1217_05.jpg', width: 1200, height: 1600, alt_ja: 'イヤホンに手を添える', alt_zh: '手扶著耳機' },
        { src: 'photos/calls/ayaka_1217_06.jpg', width: 1200, height: 1600, alt_ja: '人差し指を立てて横を見る', alt_zh: '豎起食指，看向旁邊' },
        { src: 'photos/calls/ayaka_1217_07.jpg', width: 1200, height: 1600, alt_ja: '歯を見せて笑う', alt_zh: '露齒笑' },
        { src: 'photos/calls/ayaka_1217_08.jpg', width: 1200, height: 1600, alt_ja: 'こぶしを握って笑う', alt_zh: '握拳笑著' },
        { src: 'photos/calls/ayaka_1217_09.jpg', width: 1200, height: 1600, alt_ja: '両手を合わせて笑う', alt_zh: '雙手合起，笑著' },
        { src: 'photos/calls/ayaka_1217_10.jpg', width: 1200, height: 1600, alt_ja: '首をかしげて笑う', alt_zh: '歪頭笑' },
        { src: 'photos/calls/ayaka_1217_11.jpg', width: 1200, height: 1600, alt_ja: '口をすぼめた表情', alt_zh: '嘟嘴的表情' },
        { src: 'photos/calls/ayaka_1217_12.jpg', width: 1200, height: 1600, alt_ja: '満面の笑顔', alt_zh: '燦爛的笑容' },
        { src: 'photos/calls/ayaka_1217_13.jpg', width: 1200, height: 1600, alt_ja: '親指を立てる', alt_zh: '比讚' },
        { src: 'photos/calls/ayaka_1217_14.jpg', width: 1200, height: 1600, alt_ja: '胸の前で両手を合わせる', alt_zh: '雙手在胸前合起' },
        { src: 'photos/calls/ayaka_1217_15.jpg', width: 1200, height: 1600, alt_ja: '両手でハートを作る', alt_zh: '雙手比愛心',
          clip: { src: 'photos/calls/ayaka_1217_15.mp4', width: 720, height: 960, duration: 5.3, bytes: 1097114, alt_ja: '両手でハートを作り、手を下ろして笑う', alt_zh: '雙手比愛心，放下手後笑開' } },
        { src: 'photos/calls/ayaka_1217_16.jpg', width: 1200, height: 1600, alt_ja: '目を細めて笑う', alt_zh: '笑得眼睛彎彎' },
        { src: 'photos/calls/ayaka_1217_17.jpg', width: 1200, height: 1600, alt_ja: '口を大きく開けて笑う', alt_zh: '張嘴大笑' },
        { src: 'photos/calls/ayaka_1217_18.jpg', width: 1200, height: 1600, alt_ja: '笑顔で手を振る', alt_zh: '笑著揮手' }
      ]
    },
    {
      id: '2026-12-15-2',
      date: '2026-12-15',
      round: 2,
      pose: { ja: '頬杖ポーズ', zh: '托腮' },
      official: { src: 'photos/calls/ayaka_1215_photo_02.jpg', width: 900, height: 1200, alt_ja: '両手で頬杖をつくポーズ', alt_zh: '雙手托腮的姿勢' },
      photos: [
        { src: 'photos/calls/ayaka_1215_c2_10.jpg', width: 974, height: 974, alt_ja: '片手でハートの半分を作って笑う', alt_zh: '單手比半顆愛心，開口笑' },
        { src: 'photos/calls/ayaka_1215_c2_01.jpg', width: 779, height: 974, alt_ja: '片手でハートの半分を作る', alt_zh: '單手比半顆愛心' },
        { src: 'photos/calls/ayaka_1215_c2_02.jpg', width: 779, height: 974, alt_ja: '両手で頬杖をついて笑う', alt_zh: '雙手托腮，露齒笑' },
        { src: 'photos/calls/ayaka_1215_c2_11.jpg', width: 779, height: 974, alt_ja: '両手で頬杖をついてほほえむ', alt_zh: '雙手托腮，微笑' },
        { src: 'photos/calls/ayaka_1215_c2_03.jpg', width: 825, height: 1100, alt_ja: '大きく笑う', alt_zh: '開懷大笑' },
        { src: 'photos/calls/ayaka_1215_c2_12.jpg', width: 825, height: 1100, alt_ja: '歯を見せて笑う', alt_zh: '露齒笑' },
        { src: 'photos/calls/ayaka_1215_c2_13.jpg', width: 825, height: 1100, alt_ja: '顔の横で両手を振る', alt_zh: '雙手在臉旁揮動' },
        { src: 'photos/calls/ayaka_1215_c2_04.jpg', width: 825, height: 1100, alt_ja: '静かなほほえみ', alt_zh: '靜靜的微笑' },
        { src: 'photos/calls/ayaka_1215_c2_14.jpg', width: 825, height: 1100, alt_ja: '首をかしげて笑う', alt_zh: '歪頭笑' },
        { src: 'photos/calls/ayaka_1215_c2_05.jpg', width: 825, height: 1100, alt_ja: '満面の笑顔', alt_zh: '燦爛的笑容' },
        { src: 'photos/calls/ayaka_1215_c2_06.jpg', width: 825, height: 1100, alt_ja: 'イヤホンに手を添える', alt_zh: '手扶著耳機' },
        { src: 'photos/calls/ayaka_1215_c2_07.jpg', width: 748, height: 736, alt_ja: '指でOKサインを作る', alt_zh: '比 OK 手勢',
          clip: { src: 'photos/calls/ayaka_1215_c2_07.mp4', width: 732, height: 720, duration: 3.6, bytes: 1009304, alt_ja: 'うなずいて、指でOKサインを作る', alt_zh: '點頭後比 OK 手勢' } },
        { src: 'photos/calls/ayaka_1215_c2_08.jpg', width: 755, height: 1006, alt_ja: 'やわらかい笑顔', alt_zh: '溫柔的笑容' },
        { src: 'photos/calls/ayaka_1215_c2_09.jpg', width: 755, height: 1006, alt_ja: 'ほほえみながら手を振る', alt_zh: '微笑著揮手' }
      ]
    },
    {
      id: '2026-12-15-1',
      date: '2026-12-15',
      round: 1,
      pose: { ja: 'ハートポーズ', zh: '比愛心' },
      official: { src: 'photos/calls/ayaka_1215_photo_01.jpg', width: 900, height: 1200, alt_ja: '両手でハートを作るポーズ', alt_zh: '雙手比愛心的姿勢' },
      photos: [
        { src: 'photos/calls/ayaka_1215_c1_01.jpg', width: 874, height: 974, alt_ja: '両手でハートを作る', alt_zh: '雙手比愛心' },
        { src: 'photos/calls/ayaka_1215_c1_12.jpg', width: 825, height: 1100, alt_ja: '歯を見せて笑う', alt_zh: '露齒笑' },
        { src: 'photos/calls/ayaka_1215_c1_02.jpg', width: 825, height: 1100, alt_ja: '顔の横で両手を振る', alt_zh: '雙手在臉旁揮動' },
        { src: 'photos/calls/ayaka_1215_c1_03.jpg', width: 825, height: 1100, alt_ja: '口元で両手を合わせる', alt_zh: '雙手合在嘴前' },
        { src: 'photos/calls/ayaka_1215_c1_04.jpg', width: 825, height: 1100, alt_ja: 'やわらかい笑顔', alt_zh: '溫柔的笑容' },
        { src: 'photos/calls/ayaka_1215_c1_13.jpg', width: 825, height: 1100, alt_ja: '笑顔', alt_zh: '笑容' },
        { src: 'photos/calls/ayaka_1215_c1_05.jpg', width: 825, height: 1100, alt_ja: '口をすぼめた表情', alt_zh: '嘟嘴的表情' },
        { src: 'photos/calls/ayaka_1215_c1_06.jpg', width: 825, height: 1100, alt_ja: '口を開けて驚いた表情', alt_zh: '張嘴驚訝的表情' },
        { src: 'photos/calls/ayaka_1215_c1_07.jpg', width: 825, height: 1100, alt_ja: '手で口元を覆う', alt_zh: '用手摀住嘴',
          clip: { src: 'photos/calls/ayaka_1215_c1_07.mp4', width: 720, height: 960, duration: 6.2, bytes: 1449597, alt_ja: '手で口元を覆い、手を下ろして笑う', alt_zh: '用手摀住嘴，放下手後笑開' } },
        { src: 'photos/calls/ayaka_1215_c1_08.jpg', width: 825, height: 1100, alt_ja: '目を細めて笑う', alt_zh: '笑得眼睛彎彎' },
        { src: 'photos/calls/ayaka_1215_c1_09.jpg', width: 825, height: 1100, alt_ja: '満面の笑顔', alt_zh: '燦爛的笑容' },
        { src: 'photos/calls/ayaka_1215_c1_10.jpg', width: 755, height: 1006, alt_ja: '目を丸くして口を開ける', alt_zh: '睜大眼睛、張著嘴' },
        { src: 'photos/calls/ayaka_1215_c1_11.jpg', width: 755, height: 1006, alt_ja: '笑顔で手を振る', alt_zh: '笑著揮手' }
      ]
    }
  ]
};
