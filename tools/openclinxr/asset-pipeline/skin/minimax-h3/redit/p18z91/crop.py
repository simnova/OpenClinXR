"""Item 18z91: 1:1 crops of both canthi, shipped (top) over face-locked (bottom).
  python3 redit/p18z91/crop.py   (from the station dir) -> redit/p18z91/r/ab-<box>.png"""
from pathlib import Path

from PIL import Image

R = Path(__file__).resolve().parent / "r"
BOXES = {"inner-r": (900, 480, 1400, 780), "inner-l": (1640, 480, 2140, 780),
         "outer-r": (480, 480, 980, 780), "outer-l": (2040, 480, 2540, 780)}
ship, lock = Image.open(R / "partner-ship.png"), Image.open(R / "partner-lock.png")
for name, box in BOXES.items():
    a, b = ship.crop(box), lock.crop(box)
    out = Image.new("RGB", (a.width, a.height * 2 + 4), "white")
    out.paste(a, (0, 0))
    out.paste(b, (0, a.height + 4))
    out.save(R / f"ab-{name}.png")
