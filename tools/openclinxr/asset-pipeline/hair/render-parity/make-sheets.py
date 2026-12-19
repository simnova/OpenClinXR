#!/usr/bin/env python3
"""Sheet maker: labelled native-resolution crops in one PNG (no resizing).

Each --item is 'label|path' or 'label|path|x,y,w,h' (native crop rectangle,
top-origin). Panels are laid out left-to-right in rows of --cols, each with
a 24px label bar; panel pixels are never resampled. Missing files and
out-of-frame crops fail closed.

Usage:
  make-sheets.py --out sheet.png --cols 3 \
    --item 'nurse front|cap/.../x.png|100,100,500,400' \
    --item 'nurse profile|cap/.../y.png'
"""
import argparse
import sys
from pathlib import Path

from PIL import Image, ImageDraw

BAR = 24
BG = (24, 24, 24)
FG = (235, 235, 235)


def parse_item(text):
    parts = text.split("|")
    if len(parts) not in (2, 3) or not parts[0] or not parts[1]:
        raise SystemExit(f"bad --item {text!r} (want label|path[|x,y,w,h])")
    label, path = parts[0].strip(), Path(parts[1].strip())
    crop = None
    if len(parts) == 3 and parts[2].strip():
        try:
            crop = tuple(int(v) for v in parts[2].split(","))
        except ValueError:
            raise SystemExit(f"bad crop in --item {text!r} (want x,y,w,h)") from None
        if len(crop) != 4 or crop[2] <= 0 or crop[3] <= 0:
            raise SystemExit(f"bad crop in --item {text!r} (want x,y,w,h with w,h > 0)")
    return label, path, crop


def panel(label, path, crop):
    if not path.is_file():
        raise SystemExit(f"MISSING image: {path}")
    img = Image.open(path).convert("RGB")
    if crop is not None:
        x, y, w, h = crop
        if x < 0 or y < 0 or x + w > img.width or y + h > img.height:
            raise SystemExit(f"crop {crop} outside {path} ({img.width}x{img.height})")
        img = img.crop((x, y, x + w, y + h))
    out = Image.new("RGB", (img.width, img.height + BAR), BG)
    out.paste(img, (0, BAR))
    ImageDraw.Draw(out).text((6, 5), label, fill=FG)
    return out


def make_sheet(items, out_path, cols):
    if not items:
        raise SystemExit("no --item given")
    if cols < 1:
        raise SystemExit("--cols must be >= 1")
    panels = [panel(label, path, crop) for label, path, crop in items]
    rows = [panels[i:i + cols] for i in range(0, len(panels), cols)]
    width = max(sum(p.width for p in row) for row in rows)
    height = sum(max(p.height for p in row) for row in rows)
    sheet = Image.new("RGB", (width, height), BG)
    y = 0
    for row in rows:
        x = 0
        for p in row:
            sheet.paste(p, (x, y))
            x += p.width
        y += max(p.height for p in row)
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path)
    print(f"WROTE {out_path} {sheet.size}")
    return sheet.size


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", required=True)
    ap.add_argument("--cols", type=int, default=1)
    ap.add_argument("--item", action="append", required=True,
                    help="'label|path[|x,y,w,h]' (repeatable)")
    args = ap.parse_args(argv)
    make_sheet([parse_item(t) for t in args.item], args.out, args.cols)
    return 0


if __name__ == "__main__":
    sys.exit(main())
