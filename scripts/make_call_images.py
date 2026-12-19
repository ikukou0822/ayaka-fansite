#!/usr/bin/env python3
"""為 photos/calls/ 裡的視訊截圖產生網頁用的 WebP（縮圖與同尺寸），.jpg 完全不動。

用法（在 repo 根目錄執行）：
    python3 scripts/make_call_images.py                          # 處理 photos/calls/ 裡所有 *.jpg
    python3 scripts/make_call_images.py --match 'ayaka_1217_*.jpg' # 只處理符合樣式的檔案
    python3 scripts/make_call_images.py --out DIR                # 把結果輸出到別的資料夾（測試用）

每張 photos/calls/xxx.jpg 會產生：
    xxx-480.webp   寬 480px   （.jpg 比 480px 寬才產生）
    xxx-800.webp   寬 800px   （.jpg 比 800px 寬才產生）
    xxx-1024.webp  寬 1024px  （.jpg 比 1024px 寬才產生）
    xxx-full.webp  和 .jpg 同樣的尺寸（放大檢視用）

和 scripts/make_images.py 不同的地方：
    - **絕不放大**：比 .jpg 寬的尺寸不產生檔案（不是用小圖充數），所以每個檔名裡的數字就是它真正的寬度。
      calls.js 與 test/calls.test.js 用同一條規則決定哪些檔案應該存在。
    - **只讀 .jpg**：這支腳本不會寫入、覆蓋或重新壓縮任何 .jpg（.jpg 由 scripts/import_call_stills.py 寫入）。

需要 Pillow：pip install Pillow
"""
import argparse
import pathlib
import sys

try:
    from PIL import Image, ImageOps
except ImportError:  # pragma: no cover
    sys.exit("需要 Pillow 套件：pip install Pillow")

ROOT = pathlib.Path(__file__).resolve().parent.parent
CALLS = ROOT / "photos" / "calls"
SIZES = (480, 800, 1024)      # 和 calls.js 的 WIDTHS、test/calls.test.js 的 WIDTHS 相同
WEBP_QUALITY = 82             # 和 scripts/make_images.py 相同


def show(path: pathlib.Path) -> str:
    try:
        return str(path.relative_to(ROOT))
    except ValueError:
        return str(path)


def make_webp(src: pathlib.Path, out_dir: pathlib.Path) -> None:
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        stem = src.stem
        for width in SIZES:
            target = out_dir / f"{stem}-{width}.webp"
            if width >= im.width:          # 不放大：這個尺寸不產生
                if target.exists():
                    print(f"  ！{show(target)} 比 .jpg（寬 {im.width}px）還寬，不應該存在，請刪掉")
                continue
            height = round(im.height * width / im.width)
            im.resize((width, height), Image.LANCZOS).save(target, "WEBP", quality=WEBP_QUALITY, method=6)
            print(f"  {show(target)}  {width}x{height}")
        full = out_dir / f"{stem}-full.webp"
        im.save(full, "WEBP", quality=WEBP_QUALITY, method=6)
        print(f"  {show(full)}  {im.width}x{im.height}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=pathlib.Path, default=CALLS, help="輸出資料夾（預設 photos/calls/）")
    parser.add_argument("--match", default="*.jpg", help="只處理符合這個樣式的檔案（預設 *.jpg）")
    args = parser.parse_args()
    out_dir = args.out.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    sources = sorted(CALLS.glob(args.match))
    if not sources:
        sys.exit(f"photos/calls/ 裡找不到符合 {args.match} 的 jpg 檔")
    print("產生 WebP（.jpg 不動）：")
    for src in sources:
        make_webp(src, out_dir)
    print(f"完成：{len(sources)} 張。")


if __name__ == "__main__":
    main()
