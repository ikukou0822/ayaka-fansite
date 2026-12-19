#!/usr/bin/env python3
"""把一批視訊截圖放進 photos/calls/：去掉檔案裡的 Content Credentials（C2PA），公開用的檔名只留到編號。

用法（在 repo 根目錄執行）：
    python3 scripts/import_call_stills.py 來源資料夾 --dry-run     # 只列出會怎麼處理，不寫任何檔案
    python3 scripts/import_call_stills.py 來源資料夾
    python3 scripts/import_call_stills.py 來源資料夾 --photo ayaka_0123_photo_xxx.jpg=01 --photo ayaka_0123_photo_yyy.jpg=02

這支腳本對每個檔案做兩件事：

1. **去掉 C2PA 那一段，其他一個位元組都不動。**
   從 Claude 拿到的圖片都帶有一段 Content Credentials（JPEG 的 APP11 區段，內容是「這個檔案由 Claude 提供」的簽章）。
   發布前要去掉（SECURITY.md：公開的照片不帶中繼資料）。這裡是無損的處理：不解碼、不重新壓縮，
   只是把那一個區段從檔案裡拿掉，量化表、霍夫曼表與壓縮後的影像資料都照原樣抄寫，所以畫面每一個像素都和來源檔相同。
   寫出去之前會實際解碼兩邊的畫面比對一次（需要 Pillow），不相同就停下來。
2. **檔名改成公開用的寫法**（公開的網址看得到檔名，所以編號後面的英文說明一律拿掉）：
       ayaka_0123_c1_05_xxx.jpg         → photos/calls/ayaka_0123_c1_05.jpg     （同一天有好幾通時，c1、c2…是第幾通）
       ayaka_0123_12_xxx.jpg            → photos/calls/ayaka_0123_12.jpg
       ayaka_0123_photo_xxx.jpg         → photos/calls/ayaka_0123_photo_NN.jpg  （不是視訊截圖的照片：編號用 --photo 檔名=NN 指定）

這支腳本**不做**的事：放大、裁切、調色、修圖、重新壓縮。來源檔只讀取，不會被改動。

來源檔裡除了 JFIF 檔頭與 C2PA 之外還有別的中繼資料（Exif、GPS、XMP、ICC、IPTC、註解、內嵌縮圖、檔尾多出來的資料…）時，
腳本會停下來並說出是哪一種，不會自己決定：有些拿掉會改變顏色或方向，要先問網站主人怎麼處理。

來源資料夾裡其他的檔案（manifest.json、README.md…）不會被複製：裡面可能有影片檔名與私人的說明，不放進公開的 repo。
帶著 C2PA 的來源檔也不放進 repo（由網站主人自己保存）。
已經存在而且內容相同的檔案會略過；已經存在但內容不同時會停下來，不覆蓋。
處理完會把每個公開檔案的 SHA-256 記進 test/calls-jpeg-sha256.json，`node --test` 用它確認這些檔案之後沒有被改過。
接著執行 scripts/make_call_images.py 產生網頁用的 WebP。
"""
import argparse
import hashlib
import io
import json
import pathlib
import re
import struct
import sys

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    sys.exit("需要 Pillow 套件（用來比對去掉 C2PA 前後的畫面）：pip install Pillow")

ROOT = pathlib.Path(__file__).resolve().parent.parent
DEST = ROOT / "photos" / "calls"
RECORD = ROOT / "test" / "calls-jpeg-sha256.json"

STILL = re.compile(r"^(ayaka_\d{4}(?:_c\d)?_\d{2})(?:_[A-Za-z0-9_]+)?\.jpg$")
PHOTO = re.compile(r"^(ayaka_\d{4}_photo)_[A-Za-z0-9_]+\.jpg$")   # 先比對這一條：檔名第三段就是 photo 的才算

# 顯示影像需要的區段：照原樣留下（test/images.test.js 用同一份清單檢查公開的檔案）
SOI, EOI, SOS, APP0, APP11, COM = 0xD8, 0xD9, 0xDA, 0xE0, 0xEB, 0xFE
KEEP = {0xDB: "DQT", 0xC4: "DHT", 0xDD: "DRI", 0xC0: "SOF0", 0xC1: "SOF1", 0xC2: "SOF2"}
JFIF_LENGTH = 16   # 沒有內嵌縮圖的 JFIF 檔頭：長度欄位固定是 16


class Unsupported(Exception):
    """檔案裡有這支腳本不會自己處理的東西"""


def split_jpeg(data: bytes):
    """把 JPEG 切成 [(種類, 開始, 結束)]：種類是 'keep'、'c2pa' 或其他中繼資料的名稱。
    最後一段 ('keep', SOS 的位置, 檔尾) 是掃描資料，照原樣留下。"""
    if data[:2] != bytes([0xFF, SOI]):
        raise Unsupported("不是 JPEG 檔")
    if data[-2:] != bytes([0xFF, EOI]):
        raise Unsupported("檔尾在影像結束之後還有多出來的資料（或檔案不完整）")
    parts = [("keep", 0, 2)]
    i = 2
    while True:
        if i + 4 > len(data) or data[i] != 0xFF:
            raise Unsupported(f"JPEG 的結構讀不懂（位置 {i}）")
        marker = data[i + 1]
        if marker == SOS:
            parts.append(("keep", i, len(data)))
            return parts
        length = struct.unpack(">H", data[i + 2:i + 4])[0]
        end = i + 2 + length
        if length < 2 or end > len(data):
            raise Unsupported(f"JPEG 的區段長度不對（位置 {i}）")
        body = data[i + 4:end]
        if marker == APP0 and body[:5] == b"JFIF\x00":
            if length != JFIF_LENGTH:
                raise Unsupported("JFIF 檔頭裡有內嵌縮圖")
            kind = "keep"
        elif marker in KEEP:
            kind = "keep"
        elif marker == APP11 and body[:2] == b"JP" and body[12:16] == b"jumb":
            # JUMBF：C2PA 的內容憑證放在這種盒子裡。第一個封包的說明盒（jumd）會標明種類是 c2pa
            sequence = struct.unpack(">I", body[4:8])[0]
            if sequence == 1 and not (body[20:24] == b"jumd" and body[24:28] == b"c2pa"):
                raise Unsupported("APP11 裡的資料不是 C2PA（不認得的 JUMBF 內容）")
            kind = "c2pa"
        elif marker == COM:
            kind = "註解（COM）"
        elif APP0 <= marker <= 0xEF:
            label = body[:32].split(b"\x00")[0].decode("latin1", "replace")
            names = {"Exif": "Exif（可能有拍攝地點、裝置、時間）", "ICC_PROFILE": "ICC 色彩描述檔", "Photoshop 3.0": "IPTC",
                     "MPF": "MPF", "Adobe": "Adobe 色彩標記", "JFXX": "JFXX（內嵌縮圖）"}
            kind = "XMP" if label.startswith("http://ns.adobe.com/") else names.get(label, f"APP{marker - APP0}（{label[:16] or '不明'}）")
        else:
            raise Unsupported(f"不認得的 JPEG 標記 0x{marker:02X}")
        parts.append((kind, i, end))
        i = end


def strip_c2pa(data: bytes):
    """回傳（去掉 C2PA 之後的檔案內容, 拿掉了幾個位元組）。有其他中繼資料時丟出 Unsupported。"""
    parts = split_jpeg(data)
    others = sorted({kind for kind, _, _ in parts if kind not in ("keep", "c2pa")})
    if others:
        raise Unsupported("帶有其他中繼資料：" + "、".join(others) + "。請先問網站主人要怎麼處理")
    clean = b"".join(data[start:end] for kind, start, end in parts if kind == "keep")
    removed = sum(end - start for kind, start, end in parts if kind == "c2pa")
    assert len(data) - len(clean) == removed
    return clean, removed


def same_pixels(a: bytes, b: bytes) -> bool:
    """實際把兩個檔案解碼，比對模式、尺寸與每一個像素"""
    with Image.open(io.BytesIO(a)) as ia, Image.open(io.BytesIO(b)) as ib:
        return ia.mode == ib.mode and ia.size == ib.size and ia.tobytes() == ib.tobytes()


def public_name(name: str, photo_numbers: dict) -> str:
    m = PHOTO.match(name)
    if m:
        number = photo_numbers.get(name)
        if number is None:
            sys.exit(f"{name}：不是視訊截圖的照片要用 --photo {name}=NN 指定編號")
        return f"{m.group(1)}_{number}.jpg"
    m = STILL.match(name)
    if m:
        return m.group(1) + ".jpg"
    sys.exit(f"{name}：看不懂這個檔名（要是 ayaka_月日[_c第幾通]_編號[_說明].jpg）")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=pathlib.Path, help="放來源檔的資料夾（只讀取，不會改動）")
    parser.add_argument("--photo", action="append", default=[], metavar="檔名=NN",
                        help="不是視訊截圖的照片（檔名第三段是 photo）公開用的兩位數編號，可以重複指定")
    parser.add_argument("--dry-run", action="store_true", help="只列出會怎麼處理，不寫任何檔案")
    args = parser.parse_args()

    photo_numbers = {}
    for item in args.photo:
        name, sep, number = item.partition("=")
        if not sep or not re.fullmatch(r"\d{2}", number):
            sys.exit(f"--photo 的寫法是 檔名=NN（兩位數）：{item}")
        photo_numbers[name] = number

    source = args.source.resolve()
    if not source.is_dir():
        sys.exit(f"找不到資料夾：{source}")
    files = sorted(p for p in source.iterdir() if p.is_file())
    stills = [p for p in files if p.suffix.lower() == ".jpg"]
    skipped = [p.name for p in files if p.suffix.lower() != ".jpg"]
    if not stills:
        sys.exit("來源資料夾裡沒有 .jpg 檔")
    unknown = sorted(set(photo_numbers) - {p.name for p in stills})
    if unknown:
        sys.exit("--photo 指定的檔案不在來源資料夾裡：" + "、".join(unknown))

    plan = [(p, public_name(p.name, photo_numbers)) for p in stills]
    targets = [target for _, target in plan]
    clashes = sorted({t for t in targets if targets.count(t) > 1})
    if clashes:
        sys.exit("有兩個來源檔會變成同一個公開檔名：" + "、".join(clashes))

    # 先把每一張都處理、驗證過，全部沒問題才開始寫檔
    ready = []
    for src, target in plan:
        data = src.read_bytes()
        try:
            clean, removed = strip_c2pa(data)
        except Unsupported as problem:
            sys.exit(f"{src.name}：{problem}。沒有寫入任何檔案。")
        if not same_pixels(data, clean):
            sys.exit(f"{src.name}：去掉 C2PA 之後解碼出來的畫面和來源檔不同（不應該發生）。沒有寫入任何檔案。")
        ready.append((src, target, clean, removed))

    record = json.loads(RECORD.read_text(encoding="utf-8")) if RECORD.exists() else {}
    written = same = 0
    for src, target, clean, removed in ready:
        dest = DEST / target
        digest = hashlib.sha256(clean).hexdigest()
        if dest.exists():
            if dest.read_bytes() != clean:
                sys.exit(f"{dest.relative_to(ROOT)} 已經存在，而且內容和這次要寫的不同；沒有覆蓋。")
            same += 1
            state = "已存在（相同）"
        else:
            if not args.dry_run:
                DEST.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(clean)
            written += 1
            state = "會寫入" if args.dry_run else "已寫入"
        record[target] = digest
        note = f"去掉 C2PA {removed:,} 位元組" if removed else "沒有 C2PA"
        print(f"  {src.name}  →  photos/calls/{target}  {note}，畫面相同  {state}")

    if not args.dry_run:
        RECORD.write_text(json.dumps(dict(sorted(record.items())), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    with_c2pa = sum(1 for _, _, _, removed in ready if removed)
    print(f"共 {len(ready)} 張（其中 {with_c2pa} 張帶有 C2PA，已去掉）：{'會' if args.dry_run else '已'}寫入 {written} 張，已存在 {same} 張。")
    if skipped:
        print("沒有複製（不放進公開的 repo）：" + "、".join(skipped))
    if not args.dry_run:
        print(f"公開檔案的 SHA-256 記在 {RECORD.relative_to(ROOT)}。接著執行：python3 scripts/make_call_images.py")


if __name__ == "__main__":
    main()
